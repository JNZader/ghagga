import { describe, expect, it } from 'vitest';
import type { ReviewFinding } from '../types.js';
import { collectSecurityCoverage } from './security-coverage.js';

const jwtDiff = `diff --git a/src/auth/jwt.ts b/src/auth/jwt.ts
--- a/src/auth/jwt.ts
+++ b/src/auth/jwt.ts
@@ -1,3 +1,4 @@
+import jwt from 'jsonwebtoken';
+const token = jwt.sign(payload, signingKey);
`;

const plainDiff = `diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,1 +1,1 @@
-old
+new
`;

function finding(overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  return {
    severity: 'high',
    category: 'security',
    file: 'src/auth/jwt.ts',
    message: 'issue',
    source: 'ai',
    ...overrides,
  };
}

describe('collectSecurityCoverage', () => {
  it('reports full coverage when every applicable class was evaluated', () => {
    const report = collectSecurityCoverage({
      filteredDiff: jwtDiff,
      truncatedDiff: jwtDiff,
      mode: 'fan-out',
      aiEnabled: true,
      toolsRun: ['gitleaks'],
      modelsUsed: [
        'security-authz:gateway/model',
        'security-jwt:gateway/model',
        'performance:gateway/model',
      ],
      findings: [],
    });

    expect(report.applicable).toBe(true);
    expect(report.evaluated).toEqual(expect.arrayContaining(['authz', 'jwt']));
    expect(report.omitted).toEqual([]);
    expect(report.classes.find((c) => c.type === 'authz')?.via).toContain('lens');
    expect(report.classes.find((c) => c.type === 'jwt')?.status).toBe('evaluated');
    expect(report.notApplicable).toContain('csrf');
    expect(report.notApplicable).toContain('upload');
    expect(report.notApplicable).toContain('llm');
  });

  it('evaluates llm through AISVS when the diff touches AI code', () => {
    const llmDiff = `diff --git a/src/chat.ts b/src/chat.ts
--- a/src/chat.ts
+++ b/src/chat.ts
@@ -1,1 +1,3 @@
+import OpenAI from 'openai';
+const completion = await openai.chat.completions.create({ model, messages });
`;
    const report = collectSecurityCoverage({
      filteredDiff: llmDiff,
      truncatedDiff: llmDiff,
      mode: 'simple',
      aiEnabled: false,
      toolsRun: ['aisvs'],
      findings: [],
    });

    expect(report.applicable).toBe(true);
    expect(report.classes.find((c) => c.type === 'llm')?.status).toBe('evaluated');
    expect(report.classes.find((c) => c.type === 'llm')?.via).toContain('static');
  });

  it('reports partial coverage when an applicable class was omitted', () => {
    const report = collectSecurityCoverage({
      filteredDiff: jwtDiff,
      truncatedDiff: jwtDiff,
      mode: 'fan-out',
      aiEnabled: true,
      lenses: ['performance', 'typing'],
      toolsRun: [],
      findings: [],
    });

    expect(report.applicable).toBe(true);
    expect(report.evaluated).toEqual([]);
    expect(report.omitted.map((entry) => entry.type)).toEqual(
      expect.arrayContaining(['authz', 'jwt']),
    );
    expect(report.omitted.every((entry) => entry.reason === 'config')).toBe(true);
  });

  it('marks budget truncation when the truncated diff drops an applicable class', () => {
    const truncated = `${plainDiff}\n\n[... diff truncated to fit token budget ...]`;
    const report = collectSecurityCoverage({
      filteredDiff: jwtDiff,
      truncatedDiff: truncated,
      mode: 'simple',
      aiEnabled: true,
      toolsRun: [],
      findings: [],
    });

    expect(report.applicable).toBe(true);
    expect(report.omitted.some((entry) => entry.reason === 'budget')).toBe(true);
    expect(report.classes.find((c) => c.type === 'jwt')?.status).toBe('omitted');
  });

  it('evaluates an applicable class through a mapped static scanner', () => {
    const report = collectSecurityCoverage({
      filteredDiff: jwtDiff,
      truncatedDiff: jwtDiff,
      mode: 'simple',
      aiEnabled: false,
      toolsRun: ['semgrep'],
      findings: [],
    });

    expect(report.classes.find((c) => c.type === 'jwt')?.status).toBe('evaluated');
    expect(report.classes.find((c) => c.type === 'jwt')?.via).toContain('static');
  });

  it('records a failed typed lens as omitted', () => {
    const report = collectSecurityCoverage({
      filteredDiff: jwtDiff,
      truncatedDiff: jwtDiff,
      mode: 'fan-out',
      aiEnabled: true,
      toolsRun: [],
      modelsUsed: ['security-authz:FAILED', 'security-jwt:gateway/model'],
      findings: [],
    });

    expect(report.classes.find((c) => c.type === 'authz')).toMatchObject({
      status: 'omitted',
      reason: 'failed',
    });
    expect(report.classes.find((c) => c.type === 'jwt')?.status).toBe('evaluated');
  });

  it('is not applicable for fan-out when only the generic security lens ran', () => {
    const report = collectSecurityCoverage({
      filteredDiff: plainDiff,
      truncatedDiff: plainDiff,
      mode: 'fan-out',
      aiEnabled: true,
      toolsRun: [],
      modelsUsed: ['security:gateway/model', 'performance:gateway/model'],
      findings: [],
    });

    expect(report.applicable).toBe(false);
    expect(report.notApplicable).toHaveLength(12);
    expect(report.notApplicable).toContain('llm');
  });

  it('is not applicable when the diff matches no vulnerability class', () => {
    const report = collectSecurityCoverage({
      filteredDiff: plainDiff,
      truncatedDiff: plainDiff,
      mode: 'simple',
      aiEnabled: true,
      toolsRun: ['semgrep', 'gitleaks'],
      findings: [finding({ category: 'style', message: 'rename', vulnerabilityType: undefined })],
    });

    expect(report.applicable).toBe(false);
    expect(report.evaluated).toEqual([]);
    expect(report.omitted).toEqual([]);
    expect(report.notApplicable).toHaveLength(12);
    expect(report.notApplicable).toContain('llm');
  });

  it('does not mark static coverage from an LLM typed finding alone', () => {
    const report = collectSecurityCoverage({
      filteredDiff: jwtDiff,
      truncatedDiff: jwtDiff,
      mode: 'simple',
      aiEnabled: true,
      toolsRun: [],
      findings: [finding({ vulnerabilityType: 'jwt', source: 'ai' })],
    });
    expect(report.classes.find((c) => c.type === 'jwt')?.via).not.toContain('static');
  });

  it('does not assume intended lenses ran when modelsUsed is empty', () => {
    const report = collectSecurityCoverage({
      filteredDiff: jwtDiff,
      truncatedDiff: jwtDiff,
      mode: 'fan-out',
      aiEnabled: true,
      toolsRun: [],
      findings: [],
    });
    expect(report.evaluated).toEqual([]);
    expect(report.omitted.map((entry) => entry.type)).toEqual(
      expect.arrayContaining(['authz', 'jwt']),
    );
  });

  it('ignores refuted and variant findings when computing coverage', () => {
    const report = collectSecurityCoverage({
      filteredDiff: plainDiff,
      truncatedDiff: plainDiff,
      mode: 'simple',
      aiEnabled: true,
      toolsRun: [],
      findings: [
        finding({ vulnerabilityType: 'csrf', ledgerStatus: 'refuted' }),
        finding({ vulnerabilityType: 'ssrf', source: 'variant-search' }),
      ],
    });
    expect(report.applicable).toBe(false);
  });

  it('treats a typed finding as applicable even without diff signals', () => {
    const report = collectSecurityCoverage({
      filteredDiff: plainDiff,
      truncatedDiff: plainDiff,
      mode: 'simple',
      aiEnabled: true,
      toolsRun: [],
      findings: [finding({ vulnerabilityType: 'csrf' })],
    });

    expect(report.applicable).toBe(true);
    expect(report.evaluated).toContain('csrf');
  });
});
