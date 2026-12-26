import { describe, expect, it } from 'vitest';
import type { CodeIntelResult } from '../code-intel/types.js';
import type { ReviewFinding, SecurityTrace } from '../types.js';
import {
  appendSecurityVariants,
  collectDiffScanLines,
  DEFAULT_MAX_SECURITY_VARIANTS,
  extractVariantSignatures,
  VARIANT_SEARCH_SOURCE,
} from './variant-search.js';

function trace(file: string, line: number): SecurityTrace {
  return {
    source: { file, line: Math.max(1, line - 2) },
    path: { file, line: Math.max(1, line - 1) },
    missingGuard: { file, line },
    sink: { file, line },
  };
}

function finding(overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  return {
    id: 'security-001',
    severity: 'high',
    category: 'security',
    vulnerabilityType: 'injection',
    file: 'src/a.ts',
    line: 2,
    message: 'Untrusted input reaches `eval()`',
    suggestion: 'Avoid dynamic evaluation of untrusted input',
    source: 'ai',
    securityTrace: trace('src/a.ts', 2),
    ...overrides,
  };
}

const SIBLING_DIFF = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,3 @@
 export function runA(input: string) {
+  return eval(input);
 }
diff --git a/src/b.ts b/src/b.ts
--- a/src/b.ts
+++ b/src/b.ts
@@ -1,2 +1,3 @@
 export function runB(input: string) {
+  return eval(input);
 }
diff --git a/src/c.ts b/src/c.ts
--- a/src/c.ts
+++ b/src/c.ts
@@ -1,2 +1,3 @@
 export function runC(input: string) {
+  return eval(input);
 }
`;

const NO_PATTERN_DIFF = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,3 @@
 export function runA(input: string) {
+  return input;
 }
diff --git a/src/b.ts b/src/b.ts
--- a/src/b.ts
+++ b/src/b.ts
@@ -1,2 +1,3 @@
 export function runB(input: string) {
+  return input;
 }
`;

describe('collectDiffScanLines', () => {
  it('numbers added and context lines on the new side', () => {
    const lines = collectDiffScanLines(SIBLING_DIFF);
    expect(lines).toEqual(
      expect.arrayContaining([
        { file: 'src/a.ts', line: 2, content: '  return eval(input);', added: true },
        { file: 'src/b.ts', line: 2, content: '  return eval(input);', added: true },
      ]),
    );
  });
});

describe('extractVariantSignatures', () => {
  it('extracts the dangerous sink from the seed line and message', () => {
    const signatures = extractVariantSignatures(finding(), collectDiffScanLines(SIBLING_DIFF));
    expect(signatures.map((item) => item.value)).toContain('eval');
  });

  it('returns no signatures when the finding has no sink, helper, or dangerous pattern', () => {
    const signatures = extractVariantSignatures(
      finding({
        message: 'Possible issue in the request handler',
        suggestion: 'Review this path',
        securityTrace: trace('src/a.ts', 2),
      }),
      collectDiffScanLines(NO_PATTERN_DIFF),
    );
    expect(signatures).toEqual([]);
  });

  it('uses a static rule hint when the seed line is missing from the diff', () => {
    const signatures = extractVariantSignatures(
      finding({
        source: 'semgrep',
        file: 'src/missing.ts',
        line: 40,
        message: 'javascript.lang.security.audit.eval-usage: detected dynamic eval',
        securityTrace: undefined,
      }),
      collectDiffScanLines(SIBLING_DIFF),
    );
    expect(signatures.map((item) => item.value)).toContain('eval');
  });
});

describe('appendSecurityVariants', () => {
  it('reports sibling eval sinks in other diff files for a confirmed high finding', () => {
    const result = appendSecurityVariants({
      findings: [finding()],
      diff: SIBLING_DIFF,
    });
    const variants = result.filter((item) => item.source === VARIANT_SEARCH_SOURCE);
    expect(variants).toHaveLength(2);
    expect(variants.map((item) => `${item.file}:${item.line}`)).toEqual([
      'src/b.ts:2',
      'src/c.ts:2',
    ]);
    for (const variant of variants) {
      expect(variant.severity).toBe('medium');
      expect(variant.vulnerabilityType).toBe('injection');
      expect(variant.message).toContain('Unverified variant of security-001 (injection)');
      expect(variant.message).toContain('eval');
      expect(variant.groupId).toBe('security-001');
    }
  });

  it('also searches from a confirmed critical finding', () => {
    const result = appendSecurityVariants({
      findings: [finding({ severity: 'critical' })],
      diff: SIBLING_DIFF,
    });
    const variants = result.filter((item) => item.source === VARIANT_SEARCH_SOURCE);
    expect(variants).toHaveLength(2);
    expect(variants.every((item) => item.severity === 'medium')).toBe(true);
  });

  it('deduplicates by file and line against existing findings and later seeds', () => {
    const existingSibling = finding({
      id: 'security-002',
      file: 'src/b.ts',
      line: 2,
      message: 'Untrusted input reaches `eval()`',
      securityTrace: trace('src/b.ts', 2),
    });
    const result = appendSecurityVariants({
      findings: [finding(), existingSibling],
      diff: SIBLING_DIFF,
    });
    const variants = result.filter((item) => item.source === VARIANT_SEARCH_SOURCE);
    expect(variants).toHaveLength(1);
    expect(variants[0]?.file).toBe('src/c.ts');
    expect(variants[0]?.line).toBe(2);
    const locations = result.map((item) => `${item.file}:${item.line}`);
    expect(new Set(locations).size).toBe(locations.length);
  });

  it('respects the maximum variant cap', () => {
    const result = appendSecurityVariants({
      findings: [finding()],
      diff: SIBLING_DIFF,
      maxVariants: 1,
    });
    const variants = result.filter((item) => item.source === VARIANT_SEARCH_SOURCE);
    expect(variants).toHaveLength(1);
    expect(variants[0]?.file).toBe('src/b.ts');
  });

  it('uses the default cap when maxVariants is omitted', () => {
    expect(DEFAULT_MAX_SECURITY_VARIANTS).toBe(8);
    const extraFiles = Array.from({ length: 10 }, (_, index) => {
      const name = `src/extra${index}.ts`;
      return `diff --git a/${name} b/${name}
--- a/${name}
+++ b/${name}
@@ -1,2 +1,3 @@
 export function extra${index}(input: string) {
+  return eval(input);
 }
`;
    }).join('');
    const result = appendSecurityVariants({
      findings: [finding()],
      diff: `${SIBLING_DIFF}${extraFiles}`,
    });
    const variants = result.filter((item) => item.source === VARIANT_SEARCH_SOURCE);
    expect(variants).toHaveLength(DEFAULT_MAX_SECURITY_VARIANTS);
  });

  it('does not search from low or info findings', () => {
    for (const severity of ['low', 'info'] as const) {
      const result = appendSecurityVariants({
        findings: [finding({ severity })],
        diff: SIBLING_DIFF,
      });
      expect(result).toHaveLength(1);
      expect(result[0]?.source).toBe('ai');
    }
  });

  it('does not search from medium findings either', () => {
    const result = appendSecurityVariants({
      findings: [finding({ severity: 'medium' })],
      diff: SIBLING_DIFF,
    });
    expect(result).toHaveLength(1);
  });

  it('does not fire when the confirmed finding has no clear pattern', () => {
    const result = appendSecurityVariants({
      findings: [
        finding({
          message: 'Possible issue in the request handler',
          suggestion: 'Review this path',
        }),
      ],
      diff: NO_PATTERN_DIFF,
    });
    expect(result).toHaveLength(1);
  });

  it('does not seed from refuted findings', () => {
    const result = appendSecurityVariants({
      findings: [finding({ ledgerStatus: 'refuted', refuteReason: 'speculative' })],
      diff: SIBLING_DIFF,
    });
    expect(result).toHaveLength(1);
  });

  it('does not report variants inside test files', () => {
    const diff = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,3 @@
 export function runA(input: string) {
+  return eval(input);
 }
diff --git a/src/a.test.ts b/src/a.test.ts
--- a/src/a.test.ts
+++ b/src/a.test.ts
@@ -1,2 +1,3 @@
 export function runTest(input: string) {
+  return eval(input);
 }
`;
    const result = appendSecurityVariants({
      findings: [finding()],
      diff,
    });
    expect(result.filter((item) => item.source === VARIANT_SEARCH_SOURCE)).toHaveLength(0);
  });

  it('prefers code-intel related files when those hunks are in the diff', () => {
    const codeIntelResults: CodeIntelResult[] = [
      {
        file: 'src/a.ts',
        callers: [{ file: 'src/c.ts', symbol: 'runC', line: 1 }],
        callees: [{ file: 'src/a.ts', symbol: 'eval', line: 2 }],
        imports: [],
        exports: ['runA'],
      },
    ];
    const result = appendSecurityVariants({
      findings: [finding()],
      diff: SIBLING_DIFF,
      maxVariants: 1,
      codeIntelResults,
    });
    const variants = result.filter((item) => item.source === VARIANT_SEARCH_SOURCE);
    expect(variants).toHaveLength(1);
    expect(variants[0]?.file).toBe('src/c.ts');
  });

  it('does not throw when a confirmed finding is missing category or message', () => {
    const incomplete = finding({
      category: undefined as unknown as string,
      message: undefined as unknown as string,
    });
    expect(() =>
      appendSecurityVariants({
        findings: [incomplete],
        diff: SIBLING_DIFF,
      }),
    ).not.toThrow();
  });

  it('does not match comments or string literals that only mention the sink', () => {
    const diff = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,2 +1,3 @@
 export function runA(input: string) {
+  return eval(input);
 }
diff --git a/src/b.ts b/src/b.ts
--- a/src/b.ts
+++ b/src/b.ts
@@ -1,2 +1,4 @@
 export function runB(input: string) {
+  // eval is dangerous
+  const label = 'eval';
 }
`;
    const result = appendSecurityVariants({
      findings: [finding()],
      diff,
    });
    expect(result.filter((item) => item.source === VARIANT_SEARCH_SOURCE)).toHaveLength(0);
  });

  it('does not mine signatures from the suggested fix', () => {
    const signatures = extractVariantSignatures(
      finding({
        message: 'Untrusted input reaches a dynamic sink',
        suggestion: 'Use execFile(cmd, args) or jwt.verify(token)',
      }),
      collectDiffScanLines(SIBLING_DIFF),
    );
    expect(signatures.map((item) => item.value)).not.toContain('execFile');
    expect(signatures.map((item) => item.value)).not.toContain('jwt.verify');
  });

  it('returns the original findings when maxVariants is 0', () => {
    const seed = finding();
    const result = appendSecurityVariants({
      findings: [seed],
      diff: SIBLING_DIFF,
      maxVariants: 0,
    });
    expect(result).toEqual([seed]);
  });
});
