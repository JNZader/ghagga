/**
 * Simple review agent.
 *
 * Runs a single LLM call with the full diff and context.
 * Best for small-to-medium PRs where parallel specialists
 * would be overkill.
 */

import type { GenerateTextFn } from '../providers/generate-fn.js';
import type {
  FindingSeverity,
  FindingSource,
  LensExploitability,
  LLMProvider,
  ProgressCallback,
  Reachability,
  ReviewFinding,
  ReviewLevel,
  ReviewResult,
  ReviewStatus,
  SecurityTrace,
} from '../types.js';
import { LENS_EXPLOITABILITY_VALUES, REACHABILITY_VALUES } from '../types.js';
import {
  buildGraphNeighborhoodSection,
  buildMemoryContext,
  buildReviewLevelInstruction,
  OUTPUT_STYLE_CALIBRATION,
  REVIEW_CALIBRATION,
  SIMPLE_REVIEW_SYSTEM,
  STATIC_ANALYSIS_UNTRUSTED_LABEL,
  UNTRUSTED_CONTENT_POLICY,
  wrapUntrusted,
  wrapUntrustedDiff,
} from './prompts.js';

// ─── Types ──────────────────────────────────────────────────────

export interface SimpleReviewInput {
  diff: string;
  provider: LLMProvider;
  model: string;
  apiKey: string;
  staticContext: string;
  memoryContext: string | null;
  stackHints: string;
  reviewLevel: ReviewLevel;
  onProgress?: ProgressCallback;

  /** Optional SOLID/boundary checklist context for structured review. */
  checklistContext?: string;

  /**
   * Formatted (unfenced) graph-neighborhood text (graph-context-retrieval).
   * ''/absent → no section; the prompt stays byte-identical to baseline.
   */
  graphNeighborhoodContext?: string;

  /**
   * Append the OUTPUT_STYLE_CALIBRATION appendix (review-output-compression).
   * Default undefined/true = ON; explicit false = prompts byte-identical
   * to the pre-change baseline (the empty string is dropped by
   * `.filter(Boolean)`).
   */
  compressOutput?: boolean;

  /**
   * Optional backend-agnostic generation function.
   * When provided, used instead of createModel + generateTextWithTimeout.
   * When omitted, one is created internally from provider/model/apiKey (backward compat).
   */
  generateFn?: GenerateTextFn;
}

// ─── Response Parsing ───────────────────────────────────────────

/** Valid severity values for type-safe parsing */
const VALID_SEVERITIES = new Set<FindingSeverity>(['critical', 'high', 'medium', 'low', 'info']);

/**
 * Parse the structured LLM response into a ReviewResult.
 *
 * Extracts STATUS, SUMMARY, and FINDINGS sections using regex
 * patterns that match the format defined in SIMPLE_REVIEW_SYSTEM.
 */
function parseReviewResponse(
  text: string,
  provider: LLMProvider,
  model: string,
  tokensUsed: number,
  executionTimeMs: number,
  memoryContext: string | null,
): ReviewResult {
  // Extract STATUS
  const statusMatch = /STATUS:\s*(PASSED|FAILED|NEEDS_HUMAN_REVIEW|SKIPPED|INCONCLUSIVE)/i.exec(
    text,
  );
  if (!statusMatch) {
    // The model ignored the STATUS menu — surface the fallback instead of
    // silently inventing NEEDS_HUMAN_REVIEW (demo investigation D5).
    // console.warn writes to stderr, so machine output on stdout is unaffected.
    console.warn(
      '[ghagga:simple] STATUS line missing or unrecognized — defaulting to NEEDS_HUMAN_REVIEW',
    );
  }
  const status: ReviewStatus =
    (statusMatch?.[1]?.toUpperCase() as ReviewStatus) ?? 'NEEDS_HUMAN_REVIEW';

  // Extract SUMMARY — fall back to raw text if structured format is not found
  const summaryMatch = /SUMMARY:\s*(.+?)(?:\n(?:FINDINGS:|$))/is.exec(text);
  let summary: string;
  if (summaryMatch?.[1]?.trim()) {
    summary = summaryMatch[1].trim();
  } else {
    // CLI providers (e.g., copilot) may return raw text without SUMMARY: markers.
    // Use the raw text (minus any FINDINGS block) as the summary instead of a generic error.
    const withoutFindings = text.replace(/FINDINGS:[\s\S]*$/i, '').trim();
    summary = withoutFindings || 'Review completed but summary could not be parsed.';
  }

  // Extract FINDINGS
  const findings = parseFindingsBlock(text);

  return {
    status,
    summary,
    findings,
    staticAnalysis: {
      semgrep: { status: 'skipped', findings: [], executionTimeMs: 0 },
      trivy: { status: 'skipped', findings: [], executionTimeMs: 0 },
      cpd: { status: 'skipped', findings: [], executionTimeMs: 0 },
    },
    memoryContext,
    metadata: {
      mode: 'simple',
      provider,
      model,
      tokensUsed,
      executionTimeMs,
      toolsRun: [],
      toolsSkipped: [],
    },
  };
}

/**
 * Parse the FINDINGS block from the LLM response.
 *
 * Each finding follows this format:
 *   - SEVERITY: critical
 *     CATEGORY: security
 *     FILE: src/auth.ts
 *     LINE: 42
 *     MESSAGE: SQL injection vulnerability
 *     SUGGESTION: Use parameterized queries
 */
/** `file:line` where line is a positive integer. The file may contain colons (drive-less paths use the last colon). */
function parseTracePoint(raw: string | undefined): { file: string; line: number } | undefined {
  if (!raw) return undefined;
  const match = /^(.*):(\d+)$/.exec(raw.trim());
  if (!match?.[1] || !match[2]) return undefined;
  const line = Number(match[2]);
  if (!Number.isInteger(line) || line <= 0) return undefined;
  const file = match[1].trim();
  if (!file) return undefined;
  return { file, line };
}

function parseSecurityTrace(
  source: string | undefined,
  path: string | undefined,
  missingGuard: string | undefined,
  sink: string | undefined,
): SecurityTrace | undefined {
  const parsed = {
    source: parseTracePoint(source),
    path: parseTracePoint(path),
    missingGuard: parseTracePoint(missingGuard),
    sink: parseTracePoint(sink),
  };
  if (!parsed.source || !parsed.path || !parsed.missingGuard || !parsed.sink) return undefined;
  return {
    source: parsed.source,
    path: parsed.path,
    missingGuard: parsed.missingGuard,
    sink: parsed.sink,
  };
}

const FINDING_FIELD =
  /^(SEVERITY|CATEGORY|FILE|LINE|MESSAGE|SUGGESTION|TRIGGER|IMPACT|INVARIANT|TEST|REACHABILITY|EXPLOITABILITY|SOURCE|PATH|MISSING_GUARD|SINK):\s*(.*)$/i;

function parseFindingsBlock(text: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const blocks = text.split(/\n(?=\s*- SEVERITY:)/i);

  for (const block of blocks) {
    if (!/SEVERITY:/i.test(block)) continue;
    const fields = new Map<string, string>();
    let current: string | undefined;
    for (const rawLine of block.split('\n')) {
      const line = rawLine.replace(/^\s*-\s*/, '');
      const labeled = FINDING_FIELD.exec(line.trim());
      if (labeled?.[1]) {
        current = labeled[1].toUpperCase();
        fields.set(current, labeled[2]?.trim() ?? '');
        continue;
      }
      if (current && line.trim()) {
        fields.set(current, `${fields.get(current) ?? ''} ${line.trim()}`.trim());
      }
    }

    const rawSeverity = fields.get('SEVERITY')?.toLowerCase() as FindingSeverity | undefined;
    if (!rawSeverity || !fields.get('CATEGORY') || !fields.get('FILE')) continue;
    const severity: FindingSeverity = VALID_SEVERITIES.has(rawSeverity) ? rawSeverity : 'info';
    const lineStr = fields.get('LINE')?.trim();
    const line = !lineStr || lineStr === 'N/A' ? undefined : parseInt(lineStr, 10) || undefined;
    const rawReachability = fields.get('REACHABILITY')?.trim().toLowerCase();
    const rawLensExploitability = fields.get('EXPLOITABILITY')?.trim().toLowerCase();
    const reachability = (REACHABILITY_VALUES as readonly string[]).includes(rawReachability ?? '')
      ? (rawReachability as Reachability)
      : undefined;
    const lensExploitability = (LENS_EXPLOITABILITY_VALUES as readonly string[]).includes(
      rawLensExploitability ?? '',
    )
      ? (rawLensExploitability as LensExploitability)
      : undefined;
    const securityTrace = parseSecurityTrace(
      fields.get('SOURCE'),
      fields.get('PATH'),
      fields.get('MISSING_GUARD'),
      fields.get('SINK'),
    );
    const triggerCondition = fields.get('TRIGGER');
    const impact = fields.get('IMPACT');
    const invariant = fields.get('INVARIANT');
    const suggestedTest = fields.get('TEST');

    findings.push({
      severity,
      category: fields.get('CATEGORY')?.trim().toLowerCase() ?? '',
      file: fields.get('FILE')?.trim() ?? '',
      line,
      message: fields.get('MESSAGE')?.trim() ?? '',
      suggestion: fields.get('SUGGESTION')?.trim(),
      source: 'ai' as FindingSource,
      ...(triggerCondition ? { triggerCondition } : {}),
      ...(impact ? { impact } : {}),
      ...(invariant ? { invariant } : {}),
      ...(suggestedTest ? { suggestedTest } : {}),
      ...(reachability ? { reachability } : {}),
      ...(lensExploitability ? { lensExploitability } : {}),
      ...(securityTrace ? { securityTrace } : {}),
    });
  }

  return findings;
}

// ─── Main Function ──────────────────────────────────────────────

/**
 * Run a simple (single-pass) code review.
 *
 * Combines the system prompt with all context layers (static analysis,
 * memory, stack hints) and the diff into a single LLM call.
 *
 * @param input - Review input with diff, provider config, and context
 * @returns Parsed ReviewResult
 */
export async function runSimpleReview(input: SimpleReviewInput): Promise<ReviewResult> {
  const { diff, provider, model, staticContext, memoryContext, stackHints, reviewLevel } = input;
  const emit = input.onProgress ?? (() => {});

  // Resolve the generation function (required — must be injected by pipeline)
  const generateFn = input.generateFn;
  if (!generateFn) {
    throw new Error(
      'runSimpleReview requires generateFn to be provided in SimpleReviewInput. ' +
        'The pipeline must resolve the backend and pass a GenerateTextFn instance.',
    );
  }

  const startTime = Date.now();

  // Build the full system prompt with all context layers.
  // staticContext is attacker-influenceable tool/data output → fence as untrusted.
  // memoryContext is fenced inside buildMemoryContext().
  // graphNeighborhoodContext is fenced inside buildGraphNeighborhoodSection()
  // (graph-context-retrieval) — pinned AFTER the existing context sections.
  const system = [
    SIMPLE_REVIEW_SYSTEM,
    UNTRUSTED_CONTENT_POLICY,
    staticContext ? wrapUntrusted(STATIC_ANALYSIS_UNTRUSTED_LABEL, staticContext) : '',
    buildMemoryContext(memoryContext),
    stackHints,
    buildGraphNeighborhoodSection(input.graphNeighborhoodContext ?? ''),
    input.checklistContext ?? '',
    buildReviewLevelInstruction(reviewLevel),
    REVIEW_CALIBRATION,
    // review-output-compression: default ON; explicit false appends ''
    // which `.filter(Boolean)` drops — prompts stay byte-identical.
    input.compressOutput !== false ? OUTPUT_STYLE_CALIBRATION : '',
  ]
    .filter(Boolean)
    .join('\n');

  // Build the user prompt with the diff (wrapped in untrusted-content delimiters)
  const prompt = `Please review the following code changes:\n\n${wrapUntrustedDiff(diff)}`;

  emit({
    step: 'simple-call',
    message: `Calling ${provider}/${model} for single-pass review...`,
  });

  try {
    const result = await generateFn(system, prompt);

    const executionTimeMs = Date.now() - startTime;

    emit({
      step: 'simple-done',
      message: `Review complete — ${result.tokensUsed} tokens, ${(executionTimeMs / 1000).toFixed(1)}s`,
    });

    const reviewResult = parseReviewResponse(
      result.text,
      result.provider as LLMProvider,
      result.model,
      result.tokensUsed,
      executionTimeMs,
      memoryContext,
    );

    // review-output-compression T2.1: propagate the measured token split
    // — each side written only when the provider reported it (4R RES-001:
    // `?? 0` on a one-sided split wrote a MEASURED ZERO for the missing
    // side, silently zeroing the ~5x-priced output cost in the footer).
    // tokensUsed stays the authoritative total.
    if (result.inputTokens !== undefined) {
      reviewResult.metadata.inputTokensUsed = result.inputTokens;
    }
    if (result.outputTokens !== undefined) {
      reviewResult.metadata.outputTokensUsed = result.outputTokens;
    }

    return reviewResult;
  } catch (error) {
    // Direct chat providers: a failed call must fail the review (the Action
    // test treats a swallowed NEEDS_HUMAN_REVIEW as a false pass).
    if (provider === 'groq' || provider === 'openai-compatible') throw error;

    const executionTimeMs = Date.now() - startTime;

    // Timeout or other failure: fall back to empty AI result (static analysis still applies)
    emit({
      step: 'simple-done',
      message: `LLM failed — falling back to static-analysis-only results: ${error instanceof Error ? error.message : String(error)}`,
    });

    return parseReviewResponse(
      'STATUS: NEEDS_HUMAN_REVIEW\nSUMMARY: LLM call failed. Only static analysis results are available.\nFINDINGS:\n',
      provider,
      model,
      0,
      executionTimeMs,
      memoryContext,
    );
  }
}

// Re-export the parser for use in workflow and consensus modes
export { parseFindingsBlock, parseReviewResponse };
