/**
 * Score the built-in production scanners against the evaluation corpus.
 * No LLM, no network, no API keys.
 */

import { verifyBeforePublish } from '../../security/verify-before-publish.js';
import { FINDING_LEDGER_STATUS } from '../../types.js';
import { isProductionCategory } from '../categories.js';
import { runProductionStaticScans } from '../scan.js';
import { PRODUCTION_FP_CORPUS } from './corpus.js';
import type { ProductionFpCase, ProductionFpCaseResult, ProductionFpReport } from './types.js';

export const PRODUCTION_FP_EVAL_THRESHOLDS = {
  maxFalsePositiveRate: 0,
  minRecall: 1,
};

function openProductionFindings(diff: string) {
  const scans = runProductionStaticScans({ diff });
  const findings = Object.values(scans).flatMap((result) => result.findings);
  return verifyBeforePublish(findings).filter(
    (finding) =>
      finding.ledgerStatus !== FINDING_LEDGER_STATUS.refuted &&
      isProductionCategory(finding.category),
  );
}

export function evaluateProductionFpCase(evalCase: ProductionFpCase): ProductionFpCaseResult {
  const open = openProductionFindings(evalCase.diff).filter(
    (finding) => finding.category === evalCase.class,
  );
  const predictedPositive = open.length > 0;
  const passed =
    evalCase.label === 'safe' ? predictedPositive === false : predictedPositive === true;
  return {
    id: evalCase.id,
    label: evalCase.label,
    class: evalCase.class,
    predictedPositive,
    passed,
  };
}

function rate(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return numerator / denominator;
}

export function runProductionFpEval(
  corpus: readonly ProductionFpCase[] = PRODUCTION_FP_CORPUS,
): ProductionFpReport {
  const cases = corpus.map(evaluateProductionFpCase);
  const safe = cases.filter((entry) => entry.label === 'safe');
  const vulnerable = cases.filter((entry) => entry.label === 'vulnerable');
  const falsePositives = safe.filter((entry) => entry.predictedPositive).length;
  const truePositives = vulnerable.filter((entry) => entry.predictedPositive).length;
  const falsePositiveRate = rate(falsePositives, safe.length);
  const recall = rate(truePositives, vulnerable.length);
  return {
    cases,
    safeCount: safe.length,
    vulnerableCount: vulnerable.length,
    falsePositiveRate,
    recall,
    passed:
      falsePositiveRate <= PRODUCTION_FP_EVAL_THRESHOLDS.maxFalsePositiveRate &&
      recall >= PRODUCTION_FP_EVAL_THRESHOLDS.minRecall,
  };
}
