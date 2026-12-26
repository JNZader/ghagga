/**
 * Score the deterministic security pipeline against the FP evaluation corpus.
 */

import { SECURITY_FP_CORPUS } from './corpus.js';
import { openSecurityFindings, runDeterministicSecurityPipeline } from './pipeline.js';
import type { FpEvalCase, FpEvalCaseResult, FpEvalReport, FpEvalThresholds } from './types.js';

export const SECURITY_FP_EVAL_THRESHOLDS: FpEvalThresholds = {
  maxFalsePositiveRate: 0.05,
  minRecall: 0.95,
};

function rate(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return numerator / denominator;
}

/** Evaluate one corpus case against the deterministic pipeline. */
export function evaluateFpCase(evalCase: FpEvalCase): FpEvalCaseResult {
  const findings = runDeterministicSecurityPipeline(evalCase.diff);
  const openFindings = openSecurityFindings(findings);
  const predictedPositive = openFindings.length > 0;
  const passed =
    evalCase.label === 'safe' ? predictedPositive === false : predictedPositive === true;
  return {
    id: evalCase.id,
    label: evalCase.label,
    class: evalCase.class,
    predictedPositive,
    passed,
    openFindings,
  };
}

/** Run the full corpus and compute FPR and recall. */
export function runSecurityFpEval(
  corpus: readonly FpEvalCase[] = SECURITY_FP_CORPUS,
  thresholds: FpEvalThresholds = SECURITY_FP_EVAL_THRESHOLDS,
): FpEvalReport {
  const cases = corpus.map(evaluateFpCase);
  const safe = cases.filter((entry) => entry.label === 'safe');
  const vulnerable = cases.filter((entry) => entry.label === 'vulnerable');
  const falsePositives = safe.filter((entry) => entry.predictedPositive).length;
  const trueNegatives = safe.length - falsePositives;
  const truePositives = vulnerable.filter((entry) => entry.predictedPositive).length;
  const falseNegatives = vulnerable.length - truePositives;
  const falsePositiveRate = rate(falsePositives, safe.length);
  const recall = rate(truePositives, vulnerable.length);
  const passed =
    safe.length > 0 &&
    vulnerable.length > 0 &&
    falsePositiveRate <= thresholds.maxFalsePositiveRate &&
    recall >= thresholds.minRecall;

  return {
    cases,
    safeCount: safe.length,
    vulnerableCount: vulnerable.length,
    falsePositives,
    truePositives,
    falseNegatives,
    trueNegatives,
    falsePositiveRate,
    recall,
    thresholds,
    passed,
  };
}

/** Human-readable report for CI logs. */
export function formatFpEvalReport(report: FpEvalReport): string {
  const lines = [
    'Security false-positive evaluation',
    `Safe cases: ${report.safeCount} | Vulnerable cases: ${report.vulnerableCount}`,
    `False positives: ${report.falsePositives} | True positives: ${report.truePositives}`,
    `FPR: ${report.falsePositiveRate.toFixed(3)} (max ${report.thresholds.maxFalsePositiveRate})`,
    `Recall: ${report.recall.toFixed(3)} (min ${report.thresholds.minRecall})`,
    report.passed ? 'Result: PASSED' : 'Result: FAILED',
  ];

  const failed = report.cases.filter((entry) => !entry.passed);
  if (failed.length > 0) {
    lines.push('Failed cases:');
    for (const entry of failed) {
      const kind = entry.label === 'safe' ? 'false positive' : 'missed vulnerability';
      lines.push(`- ${entry.id} (${kind})`);
    }
  }

  return lines.join('\n');
}
