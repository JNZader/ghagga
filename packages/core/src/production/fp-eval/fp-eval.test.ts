import { describe, expect, it } from 'vitest';
import { PRODUCTION_FP_CORPUS } from './corpus.js';
import { evaluateProductionFpCase, runProductionFpEval } from './runner.js';

describe('production FP evaluation corpus', () => {
  it('contains unique ids and both safe and vulnerable cases', () => {
    const ids = PRODUCTION_FP_CORPUS.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(PRODUCTION_FP_CORPUS.some((entry) => entry.label === 'safe')).toBe(true);
    expect(PRODUCTION_FP_CORPUS.some((entry) => entry.label === 'vulnerable')).toBe(true);
  });

  it('meets the false-positive and recall thresholds', () => {
    const report = runProductionFpEval();
    const failed = report.cases.filter((entry) => !entry.passed).map((entry) => entry.id);
    expect(failed, `failed cases: ${failed.join(', ')}`).toEqual([]);
    expect(report.passed).toBe(true);
  });

  it('does not flag a PostgreSQL 11 constant default', () => {
    const evalCase = PRODUCTION_FP_CORPUS.find((entry) => entry.id === 'fp-pg11-constant-default');
    expect(evalCase).toBeDefined();
    expect(evaluateProductionFpCase(evalCase!).predictedPositive).toBe(false);
  });

  it('flags a dropped column on an existing migration', () => {
    const evalCase = PRODUCTION_FP_CORPUS.find((entry) => entry.id === 'tp-drop-column');
    expect(evalCase).toBeDefined();
    expect(evaluateProductionFpCase(evalCase!).predictedPositive).toBe(true);
  });
});
