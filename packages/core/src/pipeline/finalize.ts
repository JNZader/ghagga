/**
 * Finalize phase: steps 8 → 9 of the review pipeline.
 *
 *   7.9 sibling variant search for confirmed high/critical security findings
 *   8  persist review observations to memory (awaited for SQLite correctness)
 *   9  attach failed steps, set coverageComplete, downgrade PASSED → PARTIAL
 *
 * ⚠️ The downgrade is PASSED-only ON PURPOSE: a FAILED review stays
 * FAILED even when steps degraded (pinned by pipeline.test.ts —
 * "preserves FAILED status even when steps fail"). Do NOT "fix" this.
 * The first-class coverage signal for non-PASSED statuses is
 * `coverageComplete` (orthogonal to the verdict), set below for EVERY
 * result that reaches finalize. It accounts for BOTH degradation kinds:
 * tracked failures (`failedSteps`) AND warn-only degradations
 * (`reportFailure: false` sites — call-chain, negative-examples,
 * self-improve, semantic-diff), which never enter `failedSteps`, never trigger the
 * PARTIAL downgrade, and stay internal — but still mean incomplete
 * coverage. SKIPPED early-returns (flood-skip / all-files-filtered)
 * short-circuit in prepare and never reach this phase — they stay
 * `coverageComplete: undefined` (not applicable).
 */

import { persistNegativePatternsFromReview } from '../memory/negative-patterns.js';
import { persistReviewObservations } from '../memory/persist.js';
import {
  collectSecurityCoverage,
  shouldRenderSecurityCoverage,
} from '../security/security-coverage.js';
import { applySecuritySuggestionReReview } from '../security/suggestion-re-review.js';
import { appendSecurityVariants } from '../security/variant-search.js';
import { openFindingsStillFail, verifyBeforePublish } from '../security/verify-before-publish.js';
import { FINDING_LEDGER_STATUS } from '../types.js';
import { runDegradable } from './degrade.js';
import { appendSummaryNote, distIgnoreSummaryNote } from './dist-ignore-note.js';
import type { PipelineState } from './state.js';

/**
 * Run the finalize phase. Mutates `state.result` in-place.
 */
export async function finalize(state: PipelineState): Promise<void> {
  const { input, result } = state;

  // Mandatory refuter. A failure here must not block the review: the
  // helper swallows its own errors, and this guard is the second line.
  try {
    const verified = verifyBeforePublish(result.findings);
    const changed = verified.some(
      (finding, index) => finding.ledgerStatus !== result.findings[index]?.ledgerStatus,
    );
    if (changed) {
      result.findings = verified;
      if (result.status === 'FAILED' && !openFindingsStillFail(verified)) {
        const open = verified.filter(
          (finding) => finding.ledgerStatus !== FINDING_LEDGER_STATUS.refuted,
        );
        result.status = open.length > 0 ? 'NEEDS_HUMAN_REVIEW' : 'PASSED';
      }
    }
  } catch (error) {
    console.warn(
      '[ghagga] Security verification failed (non-fatal):',
      error instanceof Error ? error.message : String(error),
    );
  }

  // Sibling variant search runs AFTER evidence/refutation so only confirmed
  // high/critical security findings can seed the scan. Failures stay
  // non-fatal: the review still publishes the original findings.
  if (input.settings.enableSecurityVariantSearch !== false) {
    try {
      const withVariants = appendSecurityVariants({
        findings: result.findings,
        diff: state.filteredDiff || input.diff,
        maxVariants: input.settings.maxSecurityVariants,
        codeIntelResults: state.codeIntelResults,
      });
      if (withVariants.length > result.findings.length) {
        result.findings = withVariants;
        if (
          (result.status === 'PASSED' ||
            result.status === 'PARTIAL' ||
            result.status === 'NEEDS_HUMAN_REVIEW') &&
          openFindingsStillFail(withVariants)
        ) {
          result.status = 'FAILED';
        }
      }
    } catch (error) {
      console.warn(
        '[ghagga] Security variant search failed (non-fatal):',
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  // Re-review security suggestions before publish, including any variants
  // appended above. A broken fix is replaced with a human-review marker;
  // the original finding stays in the result.
  try {
    result.findings = applySecuritySuggestionReReview(result.findings);
  } catch (error) {
    console.warn(
      '[ghagga] Security suggestion re-review failed (non-fatal):',
      error instanceof Error ? error.message : String(error),
    );
  }

  // ── Step 8: Persist to memory (awaited for SQLite correctness) ──
  if (input.settings.enableMemory && input.memoryStorage && input.context) {
    // Hoisted consts: property narrowing does not survive inside closures.
    const memoryStorage = input.memoryStorage;
    const reviewContext = input.context;
    await runDegradable(
      state,
      { step: 'memory-persist', warnLabel: '[ghagga] Memory persist failed (non-fatal):' },
      async () => {
        await persistReviewObservations(
          memoryStorage,
          reviewContext.repoFullName,
          reviewContext.prNumber,
          result,
        );
        if (input.features?.negativeExamples !== false) {
          await persistNegativePatternsFromReview(
            memoryStorage,
            reviewContext.repoFullName,
            state.stacks,
            result,
          );
        }
      },
    );
  }

  // Security-class coverage over the 12-type taxonomy. Omit the field
  // when nothing applied so trivial reviews stay byte-identical.
  const securityCoverage = collectSecurityCoverage({
    filteredDiff: state.filteredDiff,
    truncatedDiff: state.truncatedDiff,
    stackHints: state.stackHints + state.codeIntelContext + state.callChainContext,
    mode: result.metadata.mode,
    aiEnabled: state.aiEnabled,
    aiReviewFailed: state.failedSteps.some((step) => step.step === 'ai-review'),
    lenses: input.settings.lenses,
    modelsUsed: result.metadata.modelsUsed,
    toolsRun: result.metadata.toolsRun,
    findings: result.findings,
  });
  if (shouldRenderSecurityCoverage(securityCoverage)) {
    result.securityCoverage = securityCoverage;
  }

  // ── Step 9: Attach failed steps and mark as PARTIAL ─────────
  // Coverage is orthogonal to the verdict: every result that reaches
  // finalize gets the signal, including FAILED / NEEDS_HUMAN_REVIEW.
  // Warn-only degradations count too — the boolean tells the WHOLE
  // truth even though the step names stay internal.
  const distNote = distIgnoreSummaryNote(input.diff, input.settings.ignorePatterns);
  if (distNote) {
    result.summary = appendSummaryNote(result.summary, distNote);
  }

  result.coverageComplete =
    state.failedSteps.length === 0 && state.warnOnlyDegradations.length === 0;
  if (state.failedSteps.length > 0) {
    result.failedSteps = state.failedSteps;
    // Only downgrade to PARTIAL if the review otherwise appeared successful
    if (result.status === 'PASSED') {
      result.status = 'PARTIAL';
    }
  }
}
