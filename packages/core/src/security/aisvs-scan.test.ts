import { describe, expect, it } from 'vitest';
import {
  AISVS_SOURCE,
  isLlmSecurityApplicable,
  runAisvsStaticScanIfApplicable,
  scanDiffForAisvs,
} from './aisvs-scan.js';

const llmDiff = `diff --git a/src/chat.ts b/src/chat.ts
--- a/src/chat.ts
+++ b/src/chat.ts
@@ -1,2 +1,4 @@
+import OpenAI from 'openai';
+const systemPrompt = \`You are helpful. User said: \${req.body.message}\`;
`;

const plainDiff = `diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,1 +1,2 @@
+const y = 2;
`;

const evalOnlyDiff = `diff --git a/src/handler.ts b/src/handler.ts
--- a/src/handler.ts
+++ b/src/handler.ts
@@ -1,1 +1,2 @@
+eval(result.text);
`;

describe('isLlmSecurityApplicable', () => {
  it('is false for a non-AI diff', () => {
    expect(isLlmSecurityApplicable({ diff: plainDiff })).toBe(false);
    expect(isLlmSecurityApplicable({ diff: evalOnlyDiff })).toBe(false);
  });

  it('is true when the diff imports an LLM SDK', () => {
    expect(isLlmSecurityApplicable({ diff: llmDiff })).toBe(true);
  });
});

describe('scanDiffForAisvs', () => {
  it('maps prompt-injection hits onto security findings of type llm', () => {
    const findings = scanDiffForAisvs(llmDiff);
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((finding) => finding.category === 'security')).toBe(true);
    expect(findings.every((finding) => finding.vulnerabilityType === 'llm')).toBe(true);
    expect(findings.every((finding) => finding.source === AISVS_SOURCE)).toBe(true);
    expect(findings.some((finding) => /AISVS-11\.[12]/.test(finding.message))).toBe(true);
  });

  it('still reports catalog hits when asked to scan a non-AI snippet', () => {
    const findings = scanDiffForAisvs(evalOnlyDiff);
    expect(findings.some((finding) => finding.message.includes('AISVS-12.1'))).toBe(true);
  });
});

describe('runAisvsStaticScanIfApplicable', () => {
  it('skips non-AI diffs so static results stay unchanged', () => {
    expect(runAisvsStaticScanIfApplicable({ diff: plainDiff })).toBeUndefined();
    expect(runAisvsStaticScanIfApplicable({ diff: evalOnlyDiff })).toBeUndefined();
  });

  it('returns a successful tool result for AI diffs', () => {
    const result = runAisvsStaticScanIfApplicable({ diff: llmDiff });
    expect(result?.status).toBe('success');
    expect(result?.findings.some((finding) => finding.vulnerabilityType === 'llm')).toBe(true);
  });
});
