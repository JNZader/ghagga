/**
 * Build a production-quality finding with an explicit trigger and impact.
 */

import type { FindingSeverity, ReviewFinding } from '../types.js';
import type { ProductionCategory } from './categories.js';

export interface ProductionFindingInput {
  severity: FindingSeverity;
  category: ProductionCategory;
  file: string;
  line?: number;
  ruleId: string;
  trigger: string;
  impact: string;
  suggestion: string;
  source: string;
  invariant?: string;
  suggestedTest?: string;
}

/** Format the published message so trigger and impact stay visible. */
export function formatProductionMessage(input: ProductionFindingInput): string {
  return `[${input.ruleId}] Trigger: ${input.trigger} Impact: ${input.impact}`;
}

export function productionFinding(input: ProductionFindingInput): ReviewFinding {
  return {
    severity: input.severity,
    category: input.category,
    file: input.file,
    line: input.line,
    message: formatProductionMessage(input),
    suggestion: input.suggestion,
    source: input.source,
    evidence: input.trigger,
    triggerCondition: input.trigger,
    impact: input.impact,
    ...(input.invariant ? { invariant: input.invariant } : {}),
    ...(input.suggestedTest ? { suggestedTest: input.suggestedTest } : {}),
  };
}
