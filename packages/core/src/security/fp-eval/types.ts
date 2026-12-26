/**
 * Types for the deterministic security false-positive evaluation suite.
 *
 * The corpus is stack-agnostic: each case is a unified diff plus a ground-truth
 * label. The runner never calls an LLM and never needs API keys.
 */

import type { ReviewFinding } from '../../types.js';

/** Ground truth for a corpus case. */
export type FpEvalLabel = 'safe' | 'vulnerable';

/** Security class a case is written to exercise. */
export type FpEvalClass =
  | 'sql-injection'
  | 'ssrf'
  | 'hardcoded-secret'
  | 'xss'
  | 'path-traversal'
  | 'unpinned-action'
  | 'unauthenticated-route'
  | 'authz';

export interface FpEvalCase {
  /** Stable identifier used in reports and when adding cases. */
  id: string;
  label: FpEvalLabel;
  class: FpEvalClass;
  /** Why this diff is safe or vulnerable. */
  rationale: string;
  /** Unified diff under review. */
  diff: string;
}

export interface FpEvalThresholds {
  /** Maximum allowed false-positive rate on `safe` cases (0–1). */
  maxFalsePositiveRate: number;
  /** Minimum required recall on `vulnerable` cases (0–1). */
  minRecall: number;
}

export interface FpEvalCaseResult {
  id: string;
  label: FpEvalLabel;
  class: FpEvalClass;
  predictedPositive: boolean;
  passed: boolean;
  openFindings: ReviewFinding[];
}

export interface FpEvalReport {
  cases: FpEvalCaseResult[];
  safeCount: number;
  vulnerableCount: number;
  falsePositives: number;
  truePositives: number;
  falseNegatives: number;
  trueNegatives: number;
  falsePositiveRate: number;
  recall: number;
  thresholds: FpEvalThresholds;
  passed: boolean;
}

export interface DiffAddedLine {
  file: string;
  line: number;
  text: string;
}

export interface DiffFileSlice {
  file: string;
  addedLines: DiffAddedLine[];
  addedText: string;
}
