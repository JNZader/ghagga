import { describe, expect, it } from 'vitest';
import { addedFileDiff } from './fp-eval/diff.js';
import { scanPerformance } from './performance.js';

describe('scanPerformance', () => {
  it('does not flag SELECT * filtered by id', () => {
    const diff = addedFileDiff('src/orders.ts', [
      "await db.query('SELECT * FROM orders WHERE id = $1', [id]);",
    ]);
    expect(scanPerformance(diff)).toEqual([]);
  });

  it('flags SELECT * with no WHERE and no LIMIT', () => {
    const diff = addedFileDiff('src/orders.ts', ["await db.query('SELECT * FROM orders');"]);
    expect(
      scanPerformance(diff).some((finding) => finding.message.includes('unbounded-query')),
    ).toBe(true);
  });

  it('does not flag a module-level pool in a file that also defines a handler', () => {
    const diff = addedFileDiff('src/server.ts', [
      'const pool = new Pool({ max: 10 });',
      'export function handler(req, res) {',
      '  return pool.query("select 1");',
      '}',
    ]);
    expect(
      scanPerformance(diff).some((finding) => finding.message.includes('pool-per-request')),
    ).toBe(false);
  });

  it('flags a pool constructed inside a handler', () => {
    const diff = addedFileDiff('src/server.ts', [
      'export function handler(req, res) {',
      '  const pool = new Pool({ max: 10 });',
      '  return pool.query("select 1");',
      '}',
    ]);
    const finding = scanPerformance(diff).find((entry) =>
      entry.message.includes('pool-per-request'),
    );
    expect(finding?.line).toBeGreaterThan(0);
  });
});
