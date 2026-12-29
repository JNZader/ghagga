/**
 * Gather-context phase: steps 5 → 5.4 of the review pipeline.
 *
 *   5     static analysis ∥ memory search ∥ code-intel — ONE literal
 *         `Promise.all` trio: all three start before any resolves.
 *         Do NOT sequentialize (pinned by the parallelism golden).
 *   5.0   negative examples (degrades WITHOUT failedSteps — deliberate)
 *   5.0a  self-improve rules (degrades WITHOUT failedSteps — deliberate)
 *   5.1   progressive context (static + memory fidelity levels)
 *   5.1b  code intelligence context + metadata, then static-results emit
 *   5.4   checklist context
 *
 * Writes the gather-owned state fields (placeholder-initialized by the
 * orchestrator) unconditionally, before any downstream consumer runs.
 * The three `*Safe` degradation helpers live in `gather-safe.ts` —
 * moved byte-intact from pipeline.ts (incl. code-intel's emit-throw-only
 * catch, pinned by the golden suite).
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { buildCodeIntelSection } from '../agents/prompts.js';
import { buildChecklistContext, resolveChecklistConfig } from '../checklist/index.js';
import { buildCodeIntelContext } from '../code-intel/context.js';
import { detectUntestedHunks, formatUntestedHunksPrompt } from '../diff/untested-hunks.js';
import { buildNegativePatternPrompt } from '../memory/negative-patterns.js';
import { SqliteMemoryStorage } from '../memory/sqlite.js';
import { formatNegativeExamplesPrompt } from '../negative.js';
import { runProductionStaticScans } from '../production/scan.js';
import { runAisvsStaticScanIfApplicable } from '../security/aisvs-scan.js';
import { deriveRules, formatRulesForPrompt, loadFeedback } from '../self-improve/index.js';
import { formatStaticAnalysisContext } from '../tools/runner.js';
import { buildProgressiveContext } from '../utils/context-levels.js';
import { runDegradable } from './degrade.js';
import {
  gatherGraphContextSafe,
  queryCodeIntelSafe,
  runStaticAnalysisSafe,
  searchMemorySafe,
} from './gather-safe.js';
import type { PipelineStateBase } from './state.js';

/** Checkout directory for reading files named by the diff. Absent on the server. */
function localReviewCheckout(): string | undefined {
  const workspace = process.env.GITHUB_WORKSPACE;
  if (workspace && existsSync(workspace)) return workspace;
  const cwd = process.cwd();
  if (existsSync(join(cwd, '.git'))) return cwd;
  return undefined;
}

/**
 * Run the gather-context phase. Mutates the gather-owned fields on
 * `state` (static analysis, memory, code-intel, prompts, checklist).
 */
export async function gatherContext(state: PipelineStateBase): Promise<void> {
  const { input, emit, aiEnabled, fileList, failedSteps } = state;

  // ── Step 5: Run static analysis (in parallel with memory) ──
  // If precomputed results are available (from GitHub Actions runner), use those directly.
  // Otherwise, run tools locally (CLI/Action modes).
  emit({
    step: 'static-analysis',
    message: input.precomputedStaticAnalysis
      ? 'Using precomputed static analysis from runner...'
      : 'Running static analysis & memory search...',
  });
  const [baseStaticResult, rawMemoryContext, codeIntelOutcome, graphContextOutcome] =
    await Promise.all([
      input.precomputedStaticAnalysis
        ? Promise.resolve(input.precomputedStaticAnalysis)
        : runStaticAnalysisSafe(fileList, input, failedSteps),
      aiEnabled ? searchMemorySafe(input, fileList, failedSteps) : Promise.resolve(null),
      queryCodeIntelSafe(input, fileList, emit, failedSteps),
      gatherGraphContextSafe(
        input,
        fileList,
        state.loadedGraph,
        state.loadedGraphMetadata,
        emit,
        failedSteps,
      ),
    ]);
  let staticResult = baseStaticResult;
  const aisvsResult = runAisvsStaticScanIfApplicable({
    diff: state.filteredDiff || input.diff,
    stackHints: state.stackHints,
  });
  if (aisvsResult) {
    staticResult = { ...staticResult, aisvs: aisvsResult };
    emit({
      step: 'static-analysis',
      message: `AISVS scan: ${aisvsResult.findings.length} finding(s)`,
    });
  }
  const productionScans = runProductionStaticScans({
    diff: state.filteredDiff || input.diff,
    repoDir: localReviewCheckout(),
  });
  // Attach a scanner only when it found something so reviews with no
  // production findings keep the previous static-analysis shape.
  const productionHits = Object.fromEntries(
    Object.entries(productionScans).filter(([, result]) => result.findings.length > 0),
  );
  if (Object.keys(productionHits).length > 0) {
    staticResult = { ...staticResult, ...productionHits };
    const productionCount = Object.values(productionHits).reduce(
      (sum, result) => sum + result.findings.length,
      0,
    );
    emit({
      step: 'static-analysis',
      message: `Production-quality scan: ${productionCount} finding(s)`,
    });
  }
  const codeIntelResults = codeIntelOutcome.results;
  state.staticResult = staticResult;
  state.rawMemoryContext = rawMemoryContext;
  state.codeIntelResults = codeIntelResults;
  // graph-context-retrieval: '' when skipped/degraded — downstream prompt
  // builders keep arrays identical via .filter(Boolean). Metadata set only
  // when the step was materially engaged (see gatherGraphContextSafe).
  state.graphNeighborhoodContext = graphContextOutcome.context;
  if (graphContextOutcome.metadata) {
    state.graphContextMetadata = graphContextOutcome.metadata;
  }

  // ── Step 5.0: Negative examples (optional) ────────────────────
  // Load dismissed findings for the files in this diff and prepend them
  // to the memory context so agents suppress known false positives.
  if (
    input.features?.negativeExamples !== false &&
    input.memoryStorage instanceof SqliteMemoryStorage
  ) {
    // reportFailure: false is DELIBERATE — negative-examples degrades with a warn
    // only and never lands in failedSteps (pinned by the golden degradation suite).
    // It IS recorded in warnOnlyDegradations → coverageComplete reflects it.
    await runDegradable(
      state,
      {
        step: 'negative-examples',
        warnLabel: '[ghagga] Negative examples load failed (degrading gracefully):',
        reportFailure: false,
      },
      () => {
        const allNegativeExamples = fileList.flatMap((filePath) =>
          (input.memoryStorage as SqliteMemoryStorage).getNegativeExamplesForFile(filePath),
        );
        // De-duplicate by findingHash
        const seen = new Set<string>();
        const uniqueExamples = allNegativeExamples.filter((e) => {
          if (seen.has(e.findingHash)) return false;
          seen.add(e.findingHash);
          return true;
        });
        state.negativeExamplesPrompt = formatNegativeExamplesPrompt(uniqueExamples);
        if (state.negativeExamplesPrompt) {
          emit({
            step: 'negative-examples',
            message: `Loaded ${uniqueExamples.length} dismissed finding(s) — injecting suppression context`,
          });
        }
      },
    );
  }

  // ── Step 5.0b: Stack-scoped negative security memory ────────
  // Load dismissed security patterns for the stacks detected on this PR
  // and keep the formatted block for checklist / refuter injection.
  if (
    input.settings.enableMemory &&
    input.memoryStorage &&
    input.context &&
    input.features?.negativeExamples !== false
  ) {
    const memoryStorage = input.memoryStorage;
    const reviewContext = input.context;
    await runDegradable(
      state,
      {
        step: 'negative-patterns',
        warnLabel: '[ghagga] Negative pattern load failed (degrading gracefully):',
        reportFailure: false,
      },
      async () => {
        state.negativePatternsPrompt = await buildNegativePatternPrompt(
          memoryStorage,
          reviewContext.repoFullName,
          state.stacks,
        );
        if (state.negativePatternsPrompt) {
          emit({
            step: 'negative-patterns',
            message: 'Loaded dismissed security pattern(s) for the detected stack',
          });
        }
      },
    );
  }

  // ── Step 5.0a: Self-improve rules (optional) ─────────────────
  if (input.settings.selfImprovePath) {
    const selfImprovePath = input.settings.selfImprovePath;
    // reportFailure: false is DELIBERATE — self-improve degrades with a warn only
    // and never lands in failedSteps (pinned by the golden degradation suite).
    // It IS recorded in warnOnlyDegradations → coverageComplete reflects it.
    await runDegradable(
      state,
      {
        step: 'self-improve',
        warnLabel: '[ghagga] Self-improve rules load failed (degrading gracefully):',
        reportFailure: false,
      },
      async () => {
        const feedback = await loadFeedback(selfImprovePath);
        if (feedback.length > 0) {
          const rules = deriveRules(feedback);
          state.selfImproveRulesPrompt = formatRulesForPrompt(rules);
          if (state.selfImproveRulesPrompt) {
            emit({
              step: 'self-improve',
              message: `Self-improve: loaded ${feedback.length} feedback record(s), derived ${rules.length} rule(s)`,
            });
          }
        }
      },
    );
  }

  // Build full (L2) context first, then choose fidelity level based on budget
  const fullStaticContext = formatStaticAnalysisContext(staticResult);

  // Prepend self-improve rules + negative examples to memory context
  const rawMemoryContextWithNegatives =
    [state.selfImproveRulesPrompt, state.negativeExamplesPrompt, rawMemoryContext]
      .filter(Boolean)
      .join('\n') || null;

  const progressiveContext = buildProgressiveContext({
    staticResult,
    memoryContext: rawMemoryContextWithNegatives,
    stackHints: state.stackHints,
    contextBudget: state.contextBudget,
    fullStaticContext,
  });

  state.staticContext = progressiveContext.staticContext;
  state.memoryContext = progressiveContext.memoryContext;

  // ── Step 5.1b: Build code intelligence context (optional) ───
  const codeIntelContext =
    codeIntelResults.length > 0
      ? buildCodeIntelSection(
          buildCodeIntelContext(codeIntelResults, input.settings.codeIntelMaxTokens),
        )
      : '';
  state.codeIntelContext = codeIntelContext;

  if (input.settings.enableCodeIntel) {
    state.codeIntelMetadata = {
      enabled: true,
      providerAvailable: !!input.codeIntelProvider,
      filesQueried: fileList.length,
      filesFailed: codeIntelOutcome.filesFailed,
      filesWithData: codeIntelResults.filter(
        (r) => r.callers.length > 0 || r.callees.length > 0 || r.imports.length > 0,
      ).length,
      queryDurationMs: codeIntelOutcome.durationMs,
    };
  }

  {
    const toolsSummary = Object.entries(staticResult)
      .map(([name, result]) => `  ${name}: ${result.status} (${result.findings.length} findings)`)
      .join('\n');
    const levelDetail = `  context levels: static=${progressiveContext.staticLevel}, memory=${progressiveContext.memoryLevel}`;
    const codeIntelDetail = codeIntelContext
      ? `\n  code-intel: ${codeIntelResults.length} file(s) with structural data`
      : '\n  code-intel: disabled or unavailable';
    emit({
      step: 'static-results',
      message: `Static analysis complete (context: static=${progressiveContext.staticLevel}, memory=${progressiveContext.memoryLevel})`,
      detail:
        toolsSummary +
        (rawMemoryContext ? '\n  memory: loaded' : '\n  memory: disabled') +
        codeIntelDetail +
        '\n' +
        levelDetail,
    });
  }

  // ── Step 5.4: Build checklist context (optional) ────────────
  const resolvedChecklist = resolveChecklistConfig(input.settings.checklist);
  state.resolvedChecklist = resolvedChecklist;
  if (resolvedChecklist) {
    state.checklistContext = buildChecklistContext(resolvedChecklist);
    if (state.checklistContext) {
      emit({
        step: 'checklist',
        message: `Checklist active: ${resolvedChecklist.dimensions.filter((d) => d.enabled).length} dimensions`,
      });
    }
  }

  // ── Step 5.5: Untested production hunks (deterministic) ─────
  // Scan the FILTERED diff (never the truncated prompt diff) so the
  // report stays honest when the prompt was cut. Inject into
  // checklistContext: every review voice already concatenates that
  // channel, including fan-out lenses, without a new runner param.
  state.untestedHunks = detectUntestedHunks(state.filteredDiff);
  const untestedSection = formatUntestedHunksPrompt(state.untestedHunks);
  if (untestedSection) {
    state.checklistContext = [state.checklistContext, untestedSection].filter(Boolean).join('\n\n');
    emit({
      step: 'untested-hunks',
      message: `Flagged ${state.untestedHunks.hunks.length} production hunk(s) with no corresponding test changes`,
    });
  }

  // Inject stack-scoped negative security memory into the same channel
  // every review voice already concatenates, including the workflow
  // security specialist and fan-out security lenses.
  if (state.negativePatternsPrompt) {
    state.checklistContext = [state.checklistContext, state.negativePatternsPrompt]
      .filter(Boolean)
      .join('\n\n');
  }
}
