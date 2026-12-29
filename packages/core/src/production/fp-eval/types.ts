export type ProductionFpLabel = 'safe' | 'vulnerable';

export type ProductionFpClass = 'migration' | 'resilience' | 'performance' | 'cicd' | 'correctness';

export interface ProductionFpCase {
  id: string;
  label: ProductionFpLabel;
  class: ProductionFpClass;
  rationale: string;
  diff: string;
}

export interface ProductionFpCaseResult {
  id: string;
  label: ProductionFpLabel;
  class: ProductionFpClass;
  predictedPositive: boolean;
  passed: boolean;
}

export interface ProductionFpReport {
  cases: ProductionFpCaseResult[];
  safeCount: number;
  vulnerableCount: number;
  falsePositiveRate: number;
  recall: number;
  passed: boolean;
}
