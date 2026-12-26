import { describe, expect, it } from 'vitest';
import { SECURITY_FP_CORPUS } from './corpus.js';
import { addedFileDiff, parseDiffSlices } from './diff.js';
import { openSecurityFindings, runDeterministicSecurityPipeline } from './pipeline.js';
import { formatFpEvalReport, runSecurityFpEval, SECURITY_FP_EVAL_THRESHOLDS } from './runner.js';
import { scanDiffSlices } from './static-scan.js';
import { triageFindings } from './triage.js';

describe('security FP evaluation corpus', () => {
  it('contains unique ids and both safe and vulnerable cases', () => {
    const ids = SECURITY_FP_CORPUS.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(SECURITY_FP_CORPUS.some((entry) => entry.label === 'safe')).toBe(true);
    expect(SECURITY_FP_CORPUS.some((entry) => entry.label === 'vulnerable')).toBe(true);
    expect(
      SECURITY_FP_CORPUS.filter((entry) => entry.label === 'safe').length,
    ).toBeGreaterThanOrEqual(10);
    expect(
      SECURITY_FP_CORPUS.filter((entry) => entry.label === 'vulnerable').length,
    ).toBeGreaterThanOrEqual(6);
  });

  it('covers the documented look-alike classes', () => {
    const classes = new Set(SECURITY_FP_CORPUS.map((entry) => entry.class));
    expect(classes).toEqual(
      new Set([
        'sql-injection',
        'ssrf',
        'hardcoded-secret',
        'xss',
        'path-traversal',
        'unpinned-action',
        'unauthenticated-route',
        'authz',
      ]),
    );
  });
});

describe('parseDiffSlices', () => {
  it('collects added lines and skips deletions', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,2 @@',
      ' keep',
      '-old',
      '+added',
      '',
    ].join('\n');
    const slices = parseDiffSlices(diff);
    expect(slices).toHaveLength(1);
    expect(slices[0]?.addedLines).toEqual([{ file: 'src/a.ts', line: 2, text: 'added' }]);
  });

  it('keeps added lines whose content starts with ++', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,1 +1,2 @@',
      ' keep',
      '+++counter;',
      '',
    ].join('\n');
    const slices = parseDiffSlices(diff);
    expect(slices[0]?.addedLines).toEqual([{ file: 'src/a.ts', line: 2, text: '++counter;' }]);
  });
});

describe('deterministic security pipeline', () => {
  it('does not require LLM API keys', () => {
    const previous = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const report = runSecurityFpEval();
      expect(report.safeCount).toBeGreaterThan(0);
    } finally {
      if (previous === undefined) delete process.env.OPENAI_API_KEY;
      else process.env.OPENAI_API_KEY = previous;
    }
  });

  it('keeps a parameterized SQL change closed after triage', () => {
    const evalCase = SECURITY_FP_CORPUS.find((entry) => entry.id === 'fp-sql-parameterized-pg');
    expect(evalCase).toBeDefined();
    const slices = parseDiffSlices(evalCase!.diff);
    const scanned = scanDiffSlices(slices);
    expect(scanned.length).toBeGreaterThan(0);
    const triaged = triageFindings(scanned, slices);
    expect(triaged.every((finding) => finding.ledgerStatus === 'refuted')).toBe(true);
    expect(openSecurityFindings(runDeterministicSecurityPipeline(evalCase!.diff))).toHaveLength(0);
  });

  it('keeps an ownership-checked object read closed after triage', () => {
    const evalCase = SECURITY_FP_CORPUS.find((entry) => entry.id === 'fp-authz-owner-check-read');
    expect(evalCase).toBeDefined();
    const slices = parseDiffSlices(evalCase!.diff);
    const scanned = scanDiffSlices(slices);
    expect(scanned.some((finding) => finding.id === 'authz')).toBe(true);
    const triaged = triageFindings(scanned, slices);
    expect(
      triaged
        .filter((finding) => finding.id === 'authz')
        .every((finding) => finding.ledgerStatus === 'refuted'),
    ).toBe(true);
    expect(openSecurityFindings(runDeterministicSecurityPipeline(evalCase!.diff))).toHaveLength(0);
  });

  it('keeps a direct object lookup by caller id open', () => {
    const evalCase = SECURITY_FP_CORPUS.find((entry) => entry.id === 'tp-authz-idor-read');
    expect(evalCase).toBeDefined();
    const open = openSecurityFindings(runDeterministicSecurityPipeline(evalCase!.diff));
    expect(open.length).toBeGreaterThan(0);
    expect(open.some((finding) => finding.id === 'authz')).toBe(true);
  });

  it('does not let an unrelated allowlist refute a distant SSRF sink', () => {
    const diff = addedFileDiff('src/mixed.ts', [
      "const ALLOWED_HOSTS = new Set(['api.example.com']);",
      'function check(host: string) {',
      '  return ALLOWED_HOSTS.has(host);',
      '}',
      'const pad1 = 1;',
      'const pad2 = 2;',
      'const pad3 = 3;',
      'const pad4 = 4;',
      'const pad5 = 5;',
      'const pad6 = 6;',
      'const pad7 = 7;',
      'const pad8 = 8;',
      'function load(userUrl: string) {',
      '  return fetch(userUrl);',
      '}',
    ]);
    const open = openSecurityFindings(runDeterministicSecurityPipeline(diff));
    expect(open.some((finding) => finding.id === 'ssrf')).toBe(true);
  });

  it('keeps a concatenated SQL change open', () => {
    const evalCase = SECURITY_FP_CORPUS.find((entry) => entry.id === 'tp-sql-concat');
    expect(evalCase).toBeDefined();
    const open = openSecurityFindings(runDeterministicSecurityPipeline(evalCase!.diff));
    expect(open.length).toBeGreaterThan(0);
    expect(open.some((finding) => finding.id === 'sql-injection')).toBe(true);
  });

  it('fails recall if every finding is dropped', () => {
    const dropped = SECURITY_FP_CORPUS.map((entry) => ({
      ...entry,
      diff: addedFileDiff('src/clean.ts', ['export const ok = true;']),
    }));
    const report = runSecurityFpEval(dropped);
    expect(report.recall).toBe(0);
    expect(report.passed).toBe(false);
  });
});

describe('runSecurityFpEval', () => {
  it('meets the FPR and recall thresholds on the deterministic corpus', () => {
    const report = runSecurityFpEval();
    if (!report.passed) {
      throw new Error(formatFpEvalReport(report));
    }
    expect(report.falsePositiveRate).toBeLessThanOrEqual(
      SECURITY_FP_EVAL_THRESHOLDS.maxFalsePositiveRate,
    );
    expect(report.recall).toBeGreaterThanOrEqual(SECURITY_FP_EVAL_THRESHOLDS.minRecall);
    expect(report.passed).toBe(true);
  });

  it('formats a CI-readable report', () => {
    const text = formatFpEvalReport(runSecurityFpEval());
    expect(text).toContain('Security false-positive evaluation');
    expect(text).toContain('FPR:');
    expect(text).toContain('Recall:');
  });
});
