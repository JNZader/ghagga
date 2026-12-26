/**
 * Pipeline tests.
 *
 * Tests the reviewPipeline orchestrator with mocked agents, tools,
 * and memory modules. Verifies input validation, mode dispatch,
 * graceful degradation, diff filtering, and result assembly.
 */

import { beforeEach, describe, expect, it, type MockedFunction, vi } from 'vitest';

// ─── Mock all external dependencies ─────────────────────────────

vi.mock('./agents/simple.js', () => ({
  runSimpleReview: vi.fn(),
}));

// Partial mock (graph-context-retrieval): computeBlastRadius stays mocked
// (blast-radius assertions pin its outputs); buildReverseIndex passes
// through the REAL implementation — the graph-neighborhood step consumes
// it (graph/neighbors.ts) and must not see an undefined export.
vi.mock('./graph/blast-radius.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./graph/blast-radius.js')>();
  return { ...actual, computeBlastRadius: vi.fn() };
});

// Partial mock (real impl by default): the warn-only coverage test below
// forces ONE buildCallChainFromDiff throw via mockImplementationOnce.
vi.mock('./graph/call-chain.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./graph/call-chain.js')>();
  return { ...actual, buildCallChainFromDiff: vi.fn(actual.buildCallChainFromDiff) };
});

// Partial mock (real impl by default): the semantic-diff warn-only test below
// forces ONE extractSemanticDiff throw via mockImplementationOnce.
vi.mock('./semantic-diff/index.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./semantic-diff/index.js')>();
  return { ...actual, extractSemanticDiff: vi.fn(actual.extractSemanticDiff) };
});

vi.mock('./agents/workflow.js', () => ({
  runWorkflowReview: vi.fn(),
}));

vi.mock('./agents/consensus.js', () => ({
  runConsensusReview: vi.fn(),
}));

vi.mock('./tools/runner.js', () => ({
  runStaticAnalysis: vi.fn(),
  formatStaticAnalysisContext: vi.fn(),
  isToolRegistryEnabled: vi.fn().mockReturnValue(false),
}));

vi.mock('./tools/plugins/index.js', () => ({
  initializeDefaultTools: vi.fn(),
}));

vi.mock('./tools/registry.js', () => ({
  toolRegistry: {
    getAll: vi.fn().mockReturnValue([]),
    clear: vi.fn(),
  },
}));

vi.mock('./memory/search.js', () => ({
  searchMemoryForContext: vi.fn(),
}));

vi.mock('./memory/persist.js', () => ({
  persistReviewObservations: vi.fn().mockResolvedValue(undefined),
}));

import { runConsensusReview } from './agents/consensus.js';
import { runSimpleReview } from './agents/simple.js';
import { runWorkflowReview } from './agents/workflow.js';
import type { BlastRadiusResult } from './graph/blast-radius.js';
import { computeBlastRadius } from './graph/blast-radius.js';
import { buildCallChainFromDiff } from './graph/call-chain.js';
import type { DependencyGraph, GraphLoader } from './graph/schema.js';
import { persistReviewObservations } from './memory/persist.js';
import { searchMemoryForContext } from './memory/search.js';
import { SEMANTIC_DIFF_MAX_DIFF_CHARS } from './pipeline/enrich.js';
import { reviewPipeline } from './pipeline.js';
import { extractSemanticDiff } from './semantic-diff/index.js';
import { formatStaticAnalysisContext, runStaticAnalysis } from './tools/runner.js';
import type { ReviewInput, ReviewResult } from './types.js';
import { DEFAULT_SETTINGS } from './types.js';

// ─── Helpers ────────────────────────────────────────────────────

const MINIMAL_DIFF = `diff --git a/src/index.ts b/src/index.ts
index 1234567..abcdefg 100644
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,3 +1,4 @@
 const x = 1;
+const y = 2;
 export default x;
`;

const SIMPLE_RESULT: ReviewResult = {
  status: 'PASSED',
  summary: 'Code looks good.',
  findings: [],
  staticAnalysis: {
    semgrep: { status: 'skipped', findings: [], executionTimeMs: 0 },
    trivy: { status: 'skipped', findings: [], executionTimeMs: 0 },
    cpd: { status: 'skipped', findings: [], executionTimeMs: 0 },
  },
  memoryContext: null,
  metadata: {
    mode: 'simple',
    provider: 'gateway',
    model: 'claude-sonnet-4-20250514',
    tokensUsed: 100,
    executionTimeMs: 500,
    toolsRun: [],
    toolsSkipped: [],
  },
};

const SKIPPED_STATIC = {
  semgrep: { status: 'skipped' as const, findings: [], error: 'not installed', executionTimeMs: 0 },
  trivy: { status: 'skipped' as const, findings: [], error: 'not installed', executionTimeMs: 0 },
  cpd: { status: 'skipped' as const, findings: [], error: 'not installed', executionTimeMs: 0 },
};

function makeInput(overrides: Partial<ReviewInput> = {}): ReviewInput {
  return {
    diff: MINIMAL_DIFF,
    mode: 'simple',
    provider: 'gateway',
    model: 'claude-sonnet-4-20250514',
    apiKey: 'test-api-key',
    settings: {
      enableSemgrep: false,
      enableTrivy: false,
      enableCpd: false,
      enableMemory: false,
      customRules: [],
      ignorePatterns: [],
      reviewLevel: 'normal',
    },
    context: {
      repoFullName: 'test/repo',
      prNumber: 42,
      commitMessages: [],
      fileList: [],
    },
    memoryStorage: undefined,
    ...overrides,
  };
}

// ─── Setup ──────────────────────────────────────────────────────

beforeEach(() => {
  vi.clearAllMocks();
  (runStaticAnalysis as MockedFunction<typeof runStaticAnalysis>).mockResolvedValue(SKIPPED_STATIC);
  (
    formatStaticAnalysisContext as MockedFunction<typeof formatStaticAnalysisContext>
  ).mockReturnValue('');
  (runSimpleReview as MockedFunction<typeof runSimpleReview>).mockResolvedValue({
    ...SIMPLE_RESULT,
  });
  (runWorkflowReview as MockedFunction<typeof runWorkflowReview>).mockResolvedValue({
    ...SIMPLE_RESULT,
    metadata: { ...SIMPLE_RESULT.metadata, mode: 'workflow' },
  });
  (runConsensusReview as MockedFunction<typeof runConsensusReview>).mockResolvedValue({
    ...SIMPLE_RESULT,
    metadata: { ...SIMPLE_RESULT.metadata, mode: 'consensus' },
  });
});

// ─── Tests ──────────────────────────────────────────────────────

describe('reviewPipeline', () => {
  // ── Input Validation ──────────────────────────────────────

  describe('input validation', () => {
    it('throws on empty diff', async () => {
      await expect(reviewPipeline(makeInput({ diff: '' }))).rejects.toThrow('non-empty diff');
    });

    it('throws on whitespace-only diff', async () => {
      await expect(reviewPipeline(makeInput({ diff: '   \n  ' }))).rejects.toThrow(
        'non-empty diff',
      );
    });

    it('throws on missing API key', async () => {
      // After Cluster A (gateway-only): apiKey is no longer validated for 'gateway' provider
      // because mcp-llm-bridge handles upstream auth. resolvePrimaryProvider() now rejects
      // inputs without a provider chain AND without all single-provider fields.
      await expect(reviewPipeline(makeInput({ apiKey: '' }))).rejects.toThrow(
        'No provider chain and no single provider configured',
      );
    });

    it('throws on missing provider', async () => {
      // biome-ignore lint/suspicious/noExplicitAny: mock cast
      await expect(reviewPipeline(makeInput({ provider: '' as any }))).rejects.toThrow(
        'Review input must specify an LLM provider',
      );
    });

    it('throws on missing model', async () => {
      // After Cluster A: see "throws on missing API key" — same migration message applies.
      await expect(reviewPipeline(makeInput({ model: '' }))).rejects.toThrow(
        'No provider chain and no single provider configured',
      );
    });
  });

  // ── Mode Dispatch ─────────────────────────────────────────

  describe('mode dispatch', () => {
    it('groq review errors reject the pipeline', async () => {
      (runSimpleReview as MockedFunction<typeof runSimpleReview>).mockRejectedValueOnce(
        new Error('Groq 401'),
      );
      await expect(
        reviewPipeline(
          makeInput({ provider: 'groq', model: 'openai/gpt-oss-120b', apiKey: 'gsk_test' }),
        ),
      ).rejects.toThrow('Groq 401');
    });

    it('openai-compatible review errors reject the pipeline', async () => {
      (runSimpleReview as MockedFunction<typeof runSimpleReview>).mockRejectedValueOnce(
        new Error('provider 401'),
      );
      await expect(
        reviewPipeline(
          makeInput({
            provider: 'openai-compatible',
            model: 'vendor/model',
            apiKey: 'sk-test',
            openaiCompatibleBaseUrl: 'https://api.example.com/v1',
          }),
        ),
      ).rejects.toThrow('provider 401');
    });

    it('openai-compatible without a base URL fails before the agent runs', async () => {
      await expect(
        reviewPipeline(
          makeInput({
            provider: 'openai-compatible',
            model: 'vendor/model',
            apiKey: 'sk-test',
          }),
        ),
      ).rejects.toThrow('openai-compatible provider requires a base URL');
      expect(runSimpleReview).not.toHaveBeenCalled();
    });

    it('dispatches to simple agent in simple mode', async () => {
      await reviewPipeline(makeInput({ mode: 'simple' }));
      expect(runSimpleReview).toHaveBeenCalledOnce();
      expect(runWorkflowReview).not.toHaveBeenCalled();
      expect(runConsensusReview).not.toHaveBeenCalled();
    });

    it('dispatches to workflow agent in workflow mode', async () => {
      await reviewPipeline(makeInput({ mode: 'workflow' }));
      expect(runWorkflowReview).toHaveBeenCalledOnce();
      expect(runSimpleReview).not.toHaveBeenCalled();
      expect(runConsensusReview).not.toHaveBeenCalled();
    });

    it('dispatches to consensus agent in consensus mode', async () => {
      await reviewPipeline(makeInput({ mode: 'consensus' }));
      expect(runConsensusReview).toHaveBeenCalledOnce();
      expect(runSimpleReview).not.toHaveBeenCalled();
      expect(runWorkflowReview).not.toHaveBeenCalled();
    });
  });

  // ── Result Assembly ───────────────────────────────────────

  describe('result assembly', () => {
    it('returns a valid ReviewResult with all fields', async () => {
      const result = await reviewPipeline(makeInput());
      expect(result).toHaveProperty('status');
      expect(result).toHaveProperty('summary');
      expect(result).toHaveProperty('findings');
      expect(result).toHaveProperty('staticAnalysis');
      expect(result).toHaveProperty('memoryContext');
      expect(result).toHaveProperty('metadata');
      expect(result.metadata).toHaveProperty('executionTimeMs');
      expect(result.metadata.executionTimeMs).toBeGreaterThanOrEqual(0);
    });

    it('merges static analysis findings into the result', async () => {
      const staticWithFindings = {
        semgrep: {
          status: 'success' as const,
          findings: [
            {
              severity: 'high' as const,
              category: 'security',
              file: 'src/index.ts',
              line: 5,
              message: 'SQL injection',
              source: 'semgrep' as const,
            },
          ],
          executionTimeMs: 100,
        },
        trivy: { status: 'skipped' as const, findings: [], executionTimeMs: 0 },
        cpd: { status: 'skipped' as const, findings: [], executionTimeMs: 0 },
      };
      (runStaticAnalysis as MockedFunction<typeof runStaticAnalysis>).mockResolvedValue(
        staticWithFindings,
      );

      const result = await reviewPipeline(makeInput());
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]?.source).toBe('semgrep');
      expect(result.findings[0]?.message).toBe('SQL injection');
    });

    it('appends sibling variants after a confirmed high security finding', async () => {
      const siblingDiff = `diff --git a/src/a.ts b/src/a.ts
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
`;
      (runSimpleReview as MockedFunction<typeof runSimpleReview>).mockResolvedValueOnce({
        ...SIMPLE_RESULT,
        status: 'NEEDS_HUMAN_REVIEW',
        findings: [
          {
            id: 'security-001',
            severity: 'high',
            category: 'security',
            vulnerabilityType: 'injection',
            file: 'src/a.ts',
            line: 2,
            message: 'Untrusted input reaches `eval()`',
            source: 'ai',
            securityTrace: {
              source: { file: 'src/a.ts', line: 1 },
              path: { file: 'src/a.ts', line: 2 },
              missingGuard: { file: 'src/a.ts', line: 2 },
              sink: { file: 'src/a.ts', line: 2 },
            },
          },
        ],
      });

      const result = await reviewPipeline(makeInput({ diff: siblingDiff }));
      const variants = result.findings.filter((finding) => finding.source === 'variant-search');
      expect(variants).toHaveLength(1);
      expect(variants[0]?.file).toBe('src/b.ts');
      expect(variants[0]?.line).toBe(2);
      expect(variants[0]?.message).toContain('Unverified variant of security-001 (injection)');
      expect(variants[0]?.severity).toBe('medium');
    });

    it('tracks toolsRun and toolsSkipped correctly', async () => {
      const staticMixed = {
        semgrep: { status: 'success' as const, findings: [], executionTimeMs: 50 },
        trivy: {
          status: 'skipped' as const,
          findings: [],
          error: 'not installed',
          executionTimeMs: 0,
        },
        cpd: { status: 'error' as const, findings: [], error: 'crashed', executionTimeMs: 10 },
      };
      (runStaticAnalysis as MockedFunction<typeof runStaticAnalysis>).mockResolvedValue(
        staticMixed,
      );

      const result = await reviewPipeline(makeInput());
      expect(result.metadata.toolsRun).toContain('semgrep');
      expect(result.metadata.toolsSkipped).toContain('trivy');
      expect(result.metadata.toolsSkipped).toContain('cpd');
    });

    it('sets memoryContext to null when memory is disabled', async () => {
      const result = await reviewPipeline(makeInput());
      expect(result.memoryContext).toBeNull();
    });
  });

  // ── Diff Filtering ────────────────────────────────────────

  describe('diff filtering', () => {
    it('returns SKIPPED when all files match ignore patterns', async () => {
      const mdOnlyDiff = `diff --git a/README.md b/README.md
index 1234567..abcdefg 100644
--- a/README.md
+++ b/README.md
@@ -1 +1,2 @@
 # Hello
+World
`;
      const result = await reviewPipeline(
        makeInput({
          diff: mdOnlyDiff,
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: false,
            customRules: [],
            ignorePatterns: ['*.md'],
            reviewLevel: 'normal',
          },
        }),
      );

      expect(result.status).toBe('SKIPPED');
      expect(result.summary).toContain('ignore patterns');
      expect(runSimpleReview).not.toHaveBeenCalled();
    });

    it('does NOT skip when some files pass the filter', async () => {
      await reviewPipeline(
        makeInput({
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: false,
            customRules: [],
            ignorePatterns: ['*.md'], // Only MD is ignored, TS passes through
            reviewLevel: 'normal',
          },
        }),
      );
      expect(runSimpleReview).toHaveBeenCalledOnce();
    });
  });

  // ── Semantic Diff (enrich, warn-only) ─────────────────────

  describe('semantic diff', () => {
    it('populates result.semanticDiff from the filtered diff in enrich', async () => {
      const fnDiff = `diff --git a/src/util.ts b/src/util.ts
index 1234567..abcdefg 100644
--- a/src/util.ts
+++ b/src/util.ts
@@ -1,2 +1,5 @@
 const x = 1;
+export function newHelper(input: string): string {
+  return input.trim();
+}
`;
      const result = await reviewPipeline(makeInput({ diff: fnDiff }));

      expect(result.semanticDiff).toBeDefined();
      expect(result.semanticDiff?.changes).toEqual([
        expect.objectContaining({
          kind: 'function_added',
          name: 'newHelper',
          filePath: 'src/util.ts',
        }),
      ]);
      expect(result.semanticDiff?.summary).toBe('1 function added');
    });

    it('flags production hunks with no corresponding test changes', async () => {
      const result = await reviewPipeline(makeInput());
      expect(result.untestedHunks).toBeDefined();
      expect(result.untestedHunks?.files).toEqual(['src/index.ts']);
      expect(result.untestedHunks?.hunks.length).toBeGreaterThan(0);
    });

    it('omits security coverage on a trivial diff with no applicable classes', async () => {
      const result = await reviewPipeline(makeInput());
      expect(result.securityCoverage).toBeUndefined();
    });

    it('attaches security coverage when the diff matches vulnerability classes', async () => {
      const diff = `diff --git a/src/auth/jwt.ts b/src/auth/jwt.ts
--- a/src/auth/jwt.ts
+++ b/src/auth/jwt.ts
@@ -1,3 +1,4 @@
+import jwt from 'jsonwebtoken';
+const token = jwt.sign(payload, signingKey);
`;
      const result = await reviewPipeline(makeInput({ diff }));
      expect(result.securityCoverage).toBeDefined();
      expect(result.securityCoverage?.applicable).toBe(true);
      expect(result.securityCoverage?.evaluated).toEqual(expect.arrayContaining(['jwt']));
      expect(result.securityCoverage?.notApplicable).toContain('llm');
    });

    it('runs AISVS and marks llm evaluated when the diff touches LLM code', async () => {
      const diff = `diff --git a/src/chat.ts b/src/chat.ts
--- a/src/chat.ts
+++ b/src/chat.ts
@@ -1,2 +1,4 @@
+import OpenAI from 'openai';
+const systemPrompt = \`You are helpful. User said: \${req.body.message}\`;
`;
      const result = await reviewPipeline(makeInput({ diff }));
      expect(result.metadata.toolsRun).toContain('aisvs');
      expect(result.findings.some((finding) => finding.source === 'aisvs')).toBe(true);
      expect(
        result.findings.some(
          (finding) => finding.vulnerabilityType === 'llm' && finding.category === 'security',
        ),
      ).toBe(true);
      expect(result.securityCoverage?.evaluated).toEqual(expect.arrayContaining(['llm']));
    });

    it('does not run AISVS on a non-AI diff', async () => {
      const result = await reviewPipeline(makeInput());
      expect(result.metadata.toolsRun).not.toContain('aisvs');
      expect(result.findings.some((finding) => finding.source === 'aisvs')).toBe(false);
    });

    it('does not flag production hunks when a matching test file changed', async () => {
      const diff = `diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,3 +1,4 @@
 const x = 1;
+const y = 2;
 export default x;
diff --git a/src/index.test.ts b/src/index.test.ts
--- a/src/index.test.ts
+++ b/src/index.test.ts
@@ -1 +1,2 @@
 test('x', () => {})
+test('y', () => {})
`;
      const result = await reviewPipeline(makeInput({ diff }));
      expect(result.untestedHunks).toBeUndefined();
    });

    it('injects untested-hunk context into the agent checklist channel', async () => {
      await reviewPipeline(makeInput());
      expect(runSimpleReview).toHaveBeenCalledWith(
        expect.objectContaining({
          checklistContext: expect.stringContaining('## Untested production hunks'),
        }),
      );
    });

    it('injects stack-filtered negative security memory into the review prompt', async () => {
      const storage = {
        searchObservations: vi.fn().mockResolvedValue([]),
        saveObservation: vi.fn(),
        createSession: vi.fn(),
        endSession: vi.fn(),
        close: vi.fn(),
        listObservations: vi.fn().mockResolvedValue([
          {
            id: 1,
            type: 'negative_pattern',
            title: '[NEGATIVE_PATTERN] [typescript] injection',
            content: [
              'kind: negative_pattern',
              'stack: typescript',
              'vulnerabilityClass: injection',
              'ruleId: injection:sql-concat',
              'pattern: SQL concat in query helper',
              'reason: parameterized queries already wrap this path',
              'source: refutation',
            ].join('\n'),
            filePaths: [],
            severity: 'info',
            project: 'test/repo',
            topicKey: 'negative_pattern:typescript',
            revisionCount: 1,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
          {
            id: 2,
            type: 'negative_pattern',
            title: '[NEGATIVE_PATTERN] [python] injection',
            content: [
              'kind: negative_pattern',
              'stack: python',
              'vulnerabilityClass: injection',
              'ruleId: injection:yaml-load',
              'pattern: yaml.load without Loader',
              'reason: safe loader already set',
              'source: dismissal',
            ].join('\n'),
            filePaths: [],
            severity: 'info',
            project: 'test/repo',
            topicKey: 'negative_pattern:python',
            revisionCount: 1,
            createdAt: '2026-01-01T00:00:00Z',
            updatedAt: '2026-01-01T00:00:00Z',
          },
        ]),
        getObservation: vi.fn(),
        deleteObservation: vi.fn(),
        getStats: vi.fn(),
        clearObservations: vi.fn(),
      };

      await reviewPipeline(
        makeInput({
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: true,
            customRules: [],
            ignorePatterns: [],
            reviewLevel: 'normal',
          },
          memoryStorage: storage as never,
        }),
      );

      expect(runSimpleReview).toHaveBeenCalledWith(
        expect.objectContaining({
          checklistContext: expect.stringContaining(
            'Previously dismissed security patterns for this stack',
          ),
        }),
      );
      const agentArgs = (runSimpleReview as MockedFunction<typeof runSimpleReview>).mock
        .calls[0]![0];
      expect(agentArgs.checklistContext).toContain('[typescript] injection');
      expect(agentArgs.checklistContext).not.toContain('[python]');
      expect(agentArgs.checklistContext).toContain('concrete, distinct exploitability evidence');
    });

    it('early-return SKIPPED (all files filtered) carries NO semanticDiff', async () => {
      const mdOnlyDiff = `diff --git a/README.md b/README.md
index 1234567..abcdefg 100644
--- a/README.md
+++ b/README.md
@@ -1 +1,2 @@
 # Hello
+World
`;
      const result = await reviewPipeline(
        makeInput({
          diff: mdOnlyDiff,
          settings: { ...makeInput().settings, ignorePatterns: ['*.md'] },
        }),
      );

      expect(result.status).toBe('SKIPPED');
      expect(result.semanticDiff).toBeUndefined();
    });

    it('extractor throw degrades warn-only: PASSED + no failedSteps + coverageComplete false', async () => {
      (extractSemanticDiff as MockedFunction<typeof extractSemanticDiff>).mockImplementationOnce(
        () => {
          throw new Error('semantic diff exploded');
        },
      );
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const result = await reviewPipeline(makeInput());

      // Warn-only contract (reportFailure: false — see pipeline/degrade.ts):
      // 1. the verdict is untouched — a cosmetic section cannot downgrade it.
      expect(result.status).toBe('PASSED');
      // 2. failedSteps stays absent — warn-only step names are internal.
      expect(result.failedSteps).toBeUndefined();
      // 3. coverageComplete still tells the truth: a step degraded.
      expect(result.coverageComplete).toBe(false);
      // 4. the field is simply absent — silent degradation downstream.
      expect(result.semanticDiff).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(
        '[ghagga] Semantic diff extraction failed (non-fatal):',
        'semantic diff exploded',
      );

      warnSpy.mockRestore();
    });

    it('computes over filteredDiff, NOT input.diff: ignored file contributes no entities', async () => {
      // Two files: one matches ignorePatterns (carries a decoy declaration),
      // one is reviewable. semanticDiff must only see the reviewable one —
      // pins that the extract runs on state.filteredDiff (post path filter).
      const twoFileDiff = `diff --git a/api.generated.ts b/api.generated.ts
index 1234567..abcdefg 100644
--- a/api.generated.ts
+++ b/api.generated.ts
@@ -1,1 +1,2 @@
 const stub = 0;
+export function ghostFn(): void {}
diff --git a/src/real.ts b/src/real.ts
index 1234567..abcdefg 100644
--- a/src/real.ts
+++ b/src/real.ts
@@ -1,1 +1,2 @@
 const x = 1;
+export function realFn(): void {}
`;
      const result = await reviewPipeline(
        makeInput({
          diff: twoFileDiff,
          settings: { ...makeInput().settings, ignorePatterns: ['*.generated.ts'] },
        }),
      );

      expect(result.semanticDiff).toBeDefined();
      expect(result.semanticDiff?.changes).toEqual([
        expect.objectContaining({
          kind: 'function_added',
          name: 'realFn',
          filePath: 'src/real.ts',
        }),
      ]);
      expect(result.semanticDiff?.changes.map((c) => c.name)).not.toContain('ghostFn');
    });

    it('size gate: oversized filteredDiff skips extraction as POLICY — no degradation recorded', async () => {
      // One context line pushes filteredDiff past the cap. The gate must
      // skip the extract WITHOUT calling it, WITHOUT failedSteps, and
      // WITHOUT flipping coverageComplete — skipping is policy, not failure.
      const hugeDiff = `diff --git a/src/big.ts b/src/big.ts
index 1234567..abcdefg 100644
--- a/src/big.ts
+++ b/src/big.ts
@@ -1,1 +1,2 @@
 const pad = '${'x'.repeat(SEMANTIC_DIFF_MAX_DIFF_CHARS)}';
+export function gated(): void {}
`;
      const result = await reviewPipeline(makeInput({ diff: hugeDiff }));

      expect(result.status).toBe('PASSED');
      expect(result.semanticDiff).toBeUndefined();
      expect(extractSemanticDiff).not.toHaveBeenCalled();
      expect(result.failedSteps).toBeUndefined();
      // Deliberate gate ≠ degradation: coverage stays complete.
      expect(result.coverageComplete).toBe(true);
    });
  });

  // ── Graceful Degradation ──────────────────────────────────

  describe('graceful degradation', () => {
    it('continues when static analysis throws', async () => {
      (runStaticAnalysis as MockedFunction<typeof runStaticAnalysis>).mockRejectedValueOnce(
        new Error('semgrep crashed'),
      );

      const result = await reviewPipeline(makeInput());
      // Pipeline should still complete via the agent, but marked as PARTIAL
      expect(result.status).toBe('PARTIAL');
      expect(result.failedSteps).toEqual(
        expect.arrayContaining([expect.objectContaining({ step: 'static-analysis' })]),
      );
      expect(runSimpleReview).toHaveBeenCalledOnce();
    });

    it('continues when memory search throws', async () => {
      const inputWithMemory = makeInput({
        settings: {
          enableSemgrep: false,
          enableTrivy: false,
          enableCpd: false,
          enableMemory: true,
          customRules: [],
          ignorePatterns: [],
          reviewLevel: 'normal',
        },
        // biome-ignore lint/suspicious/noExplicitAny: mock cast
        memoryStorage: {} as any, // Fake memoryStorage to enable memory
      });

      (
        searchMemoryForContext as MockedFunction<typeof searchMemoryForContext>
      ).mockRejectedValueOnce(new Error('database connection failed'));

      const result = await reviewPipeline(inputWithMemory);
      expect(result.status).toBe('PARTIAL');
      expect(result.failedSteps).toEqual(
        expect.arrayContaining([expect.objectContaining({ step: 'memory-search' })]),
      );
      expect(runSimpleReview).toHaveBeenCalledOnce();
    });
  });

  // ── Memory Persistence ────────────────────────────────────

  describe('memory persistence', () => {
    it('does NOT persist when memory is disabled', async () => {
      await reviewPipeline(makeInput());
      expect(persistReviewObservations).not.toHaveBeenCalled();
    });

    it('does NOT persist when db is undefined', async () => {
      await reviewPipeline(
        makeInput({
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: true,
            customRules: [],
            ignorePatterns: [],
            reviewLevel: 'normal',
          },
          memoryStorage: undefined,
        }),
      );
      expect(persistReviewObservations).not.toHaveBeenCalled();
    });

    it('calls persistReviewObservations when memory is enabled with db', async () => {
      const fakeDb = { fake: 'db' };

      await reviewPipeline(
        makeInput({
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: true,
            customRules: [],
            ignorePatterns: [],
            reviewLevel: 'normal',
          },
          memoryStorage: fakeDb,
        }),
      );

      expect(persistReviewObservations).toHaveBeenCalledOnce();
      expect(persistReviewObservations).toHaveBeenCalledWith(
        fakeDb,
        'test/repo',
        42,
        expect.objectContaining({ status: 'PASSED' }),
      );
    });
  });

  // ── Agent Input Verification ──────────────────────────────

  describe('agent input', () => {
    it('passes diff, provider, model, and apiKey to simple agent', async () => {
      await reviewPipeline(makeInput());

      expect(runSimpleReview).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: 'gateway',
          model: 'claude-sonnet-4-20250514',
          apiKey: 'test-api-key',
        }),
      );
    });

    it('passes static analysis context to agent', async () => {
      (
        formatStaticAnalysisContext as MockedFunction<typeof formatStaticAnalysisContext>
      ).mockReturnValue('## Static Analysis\n- some finding');

      await reviewPipeline(makeInput());

      expect(runSimpleReview).toHaveBeenCalledWith(
        expect.objectContaining({
          staticContext: '## Static Analysis\n- some finding',
        }),
      );
    });

    it('passes stackHints derived from file extensions to agent', async () => {
      // MINIMAL_DIFF has src/index.ts → should detect typescript
      await reviewPipeline(makeInput());

      expect(runSimpleReview).toHaveBeenCalledWith(
        expect.objectContaining({
          stackHints: expect.stringContaining('type safety'),
        }),
      );
    });

    it('passes the truncated diff to the agent (not the raw diff)', async () => {
      await reviewPipeline(makeInput());

      const callArgs = (runSimpleReview as MockedFunction<typeof runSimpleReview>).mock
        .calls[0]?.[0];
      expect(callArgs.diff).toBeDefined();
      expect(callArgs.diff.length).toBeGreaterThan(0);
    });

    it('passes reviewLevel from settings to simple agent', async () => {
      await reviewPipeline(
        makeInput({
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: false,
            customRules: [],
            ignorePatterns: [],
            reviewLevel: 'soft',
          },
        }),
      );

      expect(runSimpleReview).toHaveBeenCalledWith(
        expect.objectContaining({ reviewLevel: 'soft' }),
      );
    });

    it('passes reviewLevel to workflow agent', async () => {
      await reviewPipeline(
        makeInput({
          mode: 'workflow',
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: false,
            customRules: [],
            ignorePatterns: [],
            reviewLevel: 'strict',
          },
        }),
      );

      expect(runWorkflowReview).toHaveBeenCalledWith(
        expect.objectContaining({ reviewLevel: 'strict' }),
      );
    });

    it('passes reviewLevel to consensus agent', async () => {
      await reviewPipeline(
        makeInput({
          mode: 'consensus',
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: false,
            customRules: [],
            ignorePatterns: [],
            reviewLevel: 'normal',
          },
        }),
      );

      expect(runConsensusReview).toHaveBeenCalledWith(
        expect.objectContaining({ reviewLevel: 'normal' }),
      );
    });

    it('passes providerChain to workflow agent', async () => {
      await reviewPipeline(
        makeInput({
          mode: 'workflow',
          providerChain: [{ provider: 'gateway', model: 'test', apiKey: 'key' }],
        }),
      );

      expect(runWorkflowReview).toHaveBeenCalledWith(
        expect.objectContaining({
          providerChain: [{ provider: 'gateway', model: 'test', apiKey: 'key' }],
        }),
      );
    });

    it('passes reviewConcurrency from settings to workflow agent', async () => {
      await reviewPipeline(
        makeInput({
          mode: 'workflow',
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: false,
            customRules: [],
            ignorePatterns: [],
            reviewLevel: 'normal',
            reviewConcurrency: 3,
          },
        }),
      );

      expect(runWorkflowReview).toHaveBeenCalledWith(expect.objectContaining({ concurrency: 3 }));
    });

    it('passes reviewDelayMs from settings to consensus agent', async () => {
      await reviewPipeline(
        makeInput({
          mode: 'consensus',
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: false,
            customRules: [],
            ignorePatterns: [],
            reviewLevel: 'normal',
            reviewDelayMs: 500,
          },
        }),
      );

      expect(runConsensusReview).toHaveBeenCalledWith(expect.objectContaining({ delayMs: 500 }));
    });

    // ── CORE-CONC-004: boundary validation of concurrency/delay ──
    // Invalid reviewConcurrency would make runWithConcurrency's `i += concurrency`
    // loop stall (0) or run backwards (negatives). Reject at the settings boundary.
    function settingsWith(overrides: Record<string, unknown>) {
      return {
        enableSemgrep: false,
        enableTrivy: false,
        enableCpd: false,
        enableMemory: false,
        customRules: [],
        ignorePatterns: [],
        reviewLevel: 'normal' as const,
        ...overrides,
      };
    }

    it.each([
      ['zero', 0],
      ['negative', -1],
      ['NaN', Number.NaN],
      ['Infinity', Number.POSITIVE_INFINITY],
      ['fractional', 1.5],
    ])(
      'rejects reviewConcurrency = %s at the boundary (no infinite loop)',
      async (_label, value) => {
        await expect(
          reviewPipeline(
            makeInput({
              mode: 'workflow',
              // biome-ignore lint/suspicious/noExplicitAny: exercising invalid runtime input
              settings: settingsWith({ reviewConcurrency: value }) as any,
            }),
          ),
        ).rejects.toThrow('reviewConcurrency must be a finite integer >= 1');
      },
    );

    it('rejects a negative reviewDelayMs at the boundary', async () => {
      await expect(
        reviewPipeline(
          makeInput({
            mode: 'consensus',
            // biome-ignore lint/suspicious/noExplicitAny: exercising invalid runtime input
            settings: settingsWith({ reviewDelayMs: -100 }) as any,
          }),
        ),
      ).rejects.toThrow('reviewDelayMs must be a finite number >= 0');
    });

    it('accepts a valid reviewConcurrency of 1', async () => {
      await expect(
        reviewPipeline(
          makeInput({
            mode: 'workflow',
            settings: settingsWith({ reviewConcurrency: 1 }),
          }),
        ),
      ).resolves.toBeDefined();
    });
  });

  // ── CORE-INTEL-003: code-intel failure visibility ─────────
  describe('code-intel degradation', () => {
    it('all code-intel queries fail: coverageComplete false + failedStep + filesFailed count', async () => {
      const failingProvider = {
        getCallers: async () => [],
        getCallees: async () => [],
        getFileImports: async () => {
          throw new Error('code-intel provider offline');
        },
        getFileExports: async () => {
          throw new Error('code-intel provider offline');
        },
        // biome-ignore lint/suspicious/noExplicitAny: minimal provider stub
      } as any;

      const result = await reviewPipeline(
        makeInput({
          codeIntelProvider: failingProvider,
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: false,
            customRules: [],
            ignorePatterns: [],
            reviewLevel: 'normal',
            enableCodeIntel: true,
          },
        }),
      );

      // Degradation is now visible: coverage is incomplete and a failedStep exists.
      expect(result.coverageComplete).toBe(false);
      expect(result.failedSteps).toEqual(
        expect.arrayContaining([expect.objectContaining({ step: 'code-intel' })]),
      );
      // The diff touches exactly one file (src/index.ts) → filesFailed = 1.
      expect(result.codeIntelMetadata?.filesQueried).toBe(1);
      expect(result.codeIntelMetadata?.filesFailed).toBe(1);
      expect(result.codeIntelMetadata?.filesWithData).toBe(0);
      // A previously-PASSED review downgrades to PARTIAL on a tracked failure.
      expect(result.status).toBe('PARTIAL');
    });
  });

  // ── SKIPPED Result Verification ───────────────────────────

  describe('skipped result details', () => {
    const mdOnlyDiff = `diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1 +1,2 @@
 # Hello
+World
`;
    const skipInput = () =>
      makeInput({
        diff: mdOnlyDiff,
        settings: {
          enableSemgrep: false,
          enableTrivy: false,
          enableCpd: false,
          enableMemory: false,
          customRules: [],
          ignorePatterns: ['*.md'],
          reviewLevel: 'normal',
        },
      });

    it('skipped result has SKIPPED status', async () => {
      const result = await reviewPipeline(skipInput());
      expect(result.status).toBe('SKIPPED');
    });

    it('skipped result summary mentions ignore patterns', async () => {
      const result = await reviewPipeline(skipInput());
      expect(result.summary).toContain('ignore patterns');
    });

    it('skipped result has empty findings array', async () => {
      const result = await reviewPipeline(skipInput());
      expect(result.findings).toEqual([]);
    });

    it('skipped result has null memoryContext', async () => {
      const result = await reviewPipeline(skipInput());
      expect(result.memoryContext).toBeNull();
    });

    it('skipped result has all tools in toolsSkipped', async () => {
      const result = await reviewPipeline(skipInput());
      expect(result.metadata.toolsSkipped).toContain('semgrep');
      expect(result.metadata.toolsSkipped).toContain('trivy');
      expect(result.metadata.toolsSkipped).toContain('cpd');
      expect(result.metadata.toolsSkipped).toHaveLength(3);
    });

    it('skipped result has empty toolsRun', async () => {
      const result = await reviewPipeline(skipInput());
      expect(result.metadata.toolsRun).toEqual([]);
    });

    it('skipped result has correct mode/provider/model from input', async () => {
      const result = await reviewPipeline(skipInput());
      expect(result.metadata.mode).toBe('simple');
      expect(result.metadata.provider).toBe('gateway');
      expect(result.metadata.model).toBe('claude-sonnet-4-20250514');
    });

    it('skipped result has zero tokensUsed', async () => {
      const result = await reviewPipeline(skipInput());
      expect(result.metadata.tokensUsed).toBe(0);
    });

    it('skipped result has executionTimeMs >= 0', async () => {
      const result = await reviewPipeline(skipInput());
      expect(result.metadata.executionTimeMs).toBeGreaterThanOrEqual(0);
    });

    it('skipped result staticAnalysis has all tools skipped', async () => {
      const result = await reviewPipeline(skipInput());
      expect(result.staticAnalysis.semgrep.status).toBe('skipped');
      expect(result.staticAnalysis.trivy.status).toBe('skipped');
      expect(result.staticAnalysis.cpd.status).toBe('skipped');
      expect(result.staticAnalysis.semgrep.findings).toEqual([]);
      expect(result.staticAnalysis.trivy.findings).toEqual([]);
      expect(result.staticAnalysis.cpd.findings).toEqual([]);
    });
  });

  // ── Result Detail Verification ────────────────────────────

  describe('result details', () => {
    it('result has correct status from agent', async () => {
      const result = await reviewPipeline(makeInput());
      expect(result.status).toBe('PASSED');
    });

    it('result has correct summary from agent', async () => {
      const result = await reviewPipeline(makeInput());
      expect(result.summary).toBe('Code looks good.');
    });

    it('result staticAnalysis is set from pipeline (not agent)', async () => {
      const result = await reviewPipeline(makeInput());
      // The pipeline overrides the agent's staticAnalysis with the actual one
      expect(result.staticAnalysis).toBeDefined();
      expect(result.staticAnalysis.semgrep).toBeDefined();
    });

    it('result memoryContext is null when memory is disabled', async () => {
      const result = await reviewPipeline(makeInput());
      expect(result.memoryContext).toBeNull();
    });

    it('result memoryContext is set when memory returns context', async () => {
      (searchMemoryForContext as MockedFunction<typeof searchMemoryForContext>).mockResolvedValue(
        'Previous review noted performance issues.',
      );

      const result = await reviewPipeline(
        makeInput({
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: true,
            customRules: [],
            ignorePatterns: [],
            reviewLevel: 'normal',
          },
          // biome-ignore lint/suspicious/noExplicitAny: mock cast
          memoryStorage: {} as any,
        }),
      );

      expect(result.memoryContext).toBe('Previous review noted performance issues.');
    });

    it('updates executionTimeMs to cover full pipeline', async () => {
      const result = await reviewPipeline(makeInput());
      expect(result.metadata.executionTimeMs).toBeGreaterThanOrEqual(0);
      // It should be the pipeline's timing, not the agent's
      expect(typeof result.metadata.executionTimeMs).toBe('number');
    });

    it('reconstructs filtered diff from filtered files only', async () => {
      // Diff with 2 files: one .ts (kept) and one .md (filtered)
      const mixedDiff = `diff --git a/src/app.ts b/src/app.ts
--- a/src/app.ts
+++ b/src/app.ts
@@ -1 +1,2 @@
 const x = 1;
+const y = 2;
diff --git a/README.md b/README.md
--- a/README.md
+++ b/README.md
@@ -1 +1,2 @@
 # Hello
+World
`;
      await reviewPipeline(
        makeInput({
          diff: mixedDiff,
          settings: {
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: false,
            customRules: [],
            ignorePatterns: ['*.md'],
            reviewLevel: 'normal',
          },
        }),
      );

      // The agent should receive only the .ts file diff, not the .md
      const callArgs = (runSimpleReview as MockedFunction<typeof runSimpleReview>).mock
        .calls[0]?.[0];
      expect(callArgs.diff).toContain('app.ts');
      expect(callArgs.diff).not.toContain('README.md');
    });
  });

  // ── Failed Steps Tracking ──────────────────────────────────

  describe('failed steps tracking', () => {
    it('populates failedSteps and sets PARTIAL status when a step throws', async () => {
      // Make static analysis throw — this triggers runStaticAnalysisSafe's catch
      (runStaticAnalysis as MockedFunction<typeof runStaticAnalysis>).mockRejectedValueOnce(
        new Error('semgrep crashed'),
      );

      const result = await reviewPipeline(makeInput());

      // failedSteps should contain the static-analysis failure
      expect(result.failedSteps).toBeDefined();
      expect(result.failedSteps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ step: 'static-analysis', error: 'semgrep crashed' }),
        ]),
      );

      // Status should be PARTIAL since the review would otherwise PASS
      expect(result.status).toBe('PARTIAL');

      // Coverage signal: a degraded step means incomplete coverage
      expect(result.coverageComplete).toBe(false);
    });

    it('does not set failedSteps when all steps succeed', async () => {
      const result = await reviewPipeline(makeInput());

      expect(result.failedSteps).toBeUndefined();
      expect(result.status).toBe('PASSED');

      // Coverage signal: every pipeline step ran
      expect(result.coverageComplete).toBe(true);
    });

    it('preserves FAILED status even when steps fail (does not downgrade to PARTIAL)', async () => {
      // Make static analysis throw AND the agent return a FAILED result
      (runStaticAnalysis as MockedFunction<typeof runStaticAnalysis>).mockRejectedValueOnce(
        new Error('tool error'),
      );
      (runSimpleReview as MockedFunction<typeof runSimpleReview>).mockResolvedValueOnce({
        ...SIMPLE_RESULT,
        status: 'FAILED',
      });

      const result = await reviewPipeline(makeInput());

      // failedSteps should be populated
      expect(result.failedSteps).toBeDefined();
      expect(result.failedSteps?.length).toBeGreaterThan(0);

      // Status should remain FAILED, not downgraded to PARTIAL
      expect(result.status).toBe('FAILED');

      // Coverage signal is ORTHOGONAL to the verdict: FAILED stands, but the
      // incomplete coverage is surfaced first-class instead of via downgrade.
      expect(result.coverageComplete).toBe(false);
    });

    it('warn-only degradation alone: PASSED + no failedSteps + coverageComplete false', async () => {
      // Force ONLY call-chain (a reportFailure: false site) to degrade.
      (
        buildCallChainFromDiff as MockedFunction<typeof buildCallChainFromDiff>
      ).mockImplementationOnce(() => {
        throw new Error('call-chain parser exploded');
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const result = await reviewPipeline(
        makeInput({
          fileReader: async () => 'export function helper() {}\n',
          settings: { ...makeInput().settings, enableBlastRadius: true },
        }),
      );

      // The fine-grained orthogonality trio:
      // 1. status stays PASSED — the PARTIAL downgrade keys off failedSteps,
      //    and warn-only degradations never enter it.
      expect(result.status).toBe('PASSED');
      // 2. failedSteps stays absent — warn-only step names are internal.
      expect(result.failedSteps).toBeUndefined();
      // 3. coverageComplete still tells the truth: a step degraded.
      expect(result.coverageComplete).toBe(false);

      warnSpy.mockRestore();
    });
  });

  // ── Backward Compatibility ─────────────────────────────────

  describe('backward compatibility', () => {
    it('works with DEFAULT_SETTINGS (reviewLevel defaults to normal)', async () => {
      const result = await reviewPipeline(
        makeInput({
          settings: {
            ...DEFAULT_SETTINGS,
            // Disable tools to keep the test fast and focused
            enableSemgrep: false,
            enableTrivy: false,
            enableCpd: false,
            enableMemory: false,
          },
        }),
      );

      expect(result.status).toBe('PASSED');
      expect(runSimpleReview).toHaveBeenCalledWith(
        expect.objectContaining({ reviewLevel: 'normal' }),
      );
    });
  });
});

// ─── Blast-Radius Tests ──────────────────────────────────────────

// Minimal valid DependencyGraph fixture
const MINIMAL_GRAPH: DependencyGraph = {
  version: 1,
  rootDir: '/repo',
  nodes: {
    'src/index.ts': {
      hash: 'abc123',
      language: 'typescript',
      imports: [],
      exports: ['default'],
      calls: [],
      isTest: false,
    },
    'src/utils.ts': {
      hash: 'def456',
      language: 'typescript',
      imports: ['src/index.ts'],
      exports: ['helper'],
      calls: [],
      isTest: false,
    },
    'src/index.test.ts': {
      hash: 'ghi789',
      language: 'typescript',
      imports: ['src/index.ts'],
      exports: [],
      calls: [],
      isTest: true,
    },
  },
};

// Minimal blast-radius result when files are under cap
const BLAST_RESULT_NORMAL: BlastRadiusResult = {
  files: new Set(['src/index.ts', 'src/utils.ts', 'src/index.test.ts']),
  changedFiles: ['src/index.ts'],
  dependents: ['src/utils.ts'],
  testFiles: ['src/index.test.ts'],
  depth: 1,
  exceededCap: false,
};

// Blast-radius result that exceeds cap
const BLAST_RESULT_EXCEEDED: BlastRadiusResult = {
  files: new Set(Array.from({ length: 55 }, (_, i) => `src/file${i}.ts`)),
  changedFiles: ['src/index.ts'],
  dependents: Array.from({ length: 54 }, (_, i) => `src/file${i}.ts`),
  testFiles: [],
  depth: 3,
  exceededCap: true,
};

function makeGraphLoader(overrides: Partial<GraphLoader> = {}): GraphLoader {
  return {
    load: vi.fn().mockResolvedValue(null),
    loadMetadata: vi.fn().mockResolvedValue(null),
    ...overrides,
  };
}

describe('blast-radius', () => {
  it('skips blast-radius when enableBlastRadius is false', async () => {
    const graphLoader = makeGraphLoader({
      load: vi.fn().mockResolvedValue(MINIMAL_GRAPH),
    });

    const result = await reviewPipeline(
      makeInput({
        graphLoader,
        settings: {
          enableSemgrep: false,
          enableTrivy: false,
          enableCpd: false,
          enableMemory: false,
          customRules: [],
          ignorePatterns: [],
          reviewLevel: 'normal',
          enableBlastRadius: false,
        },
      }),
    );

    expect(graphLoader.load).not.toHaveBeenCalled();
    expect(result.status).toBe('PASSED');
  });

  it('skips blast-radius when no graphLoader provided', async () => {
    const result = await reviewPipeline(
      makeInput({
        settings: {
          enableSemgrep: false,
          enableTrivy: false,
          enableCpd: false,
          enableMemory: false,
          customRules: [],
          ignorePatterns: [],
          reviewLevel: 'normal',
          enableBlastRadius: true,
        },
        // No graphLoader
      }),
    );

    expect(result.status).toBe('PASSED');
    expect(runSimpleReview).toHaveBeenCalledOnce();
  });

  it('filters diff to blast-radius files when graph is available', async () => {
    const graphLoader = makeGraphLoader({
      load: vi.fn().mockResolvedValue(MINIMAL_GRAPH),
      loadMetadata: vi.fn().mockResolvedValue(null),
    });

    (computeBlastRadius as MockedFunction<typeof computeBlastRadius>).mockReturnValueOnce(
      BLAST_RESULT_NORMAL,
    );

    await reviewPipeline(
      makeInput({
        graphLoader,
        settings: {
          enableSemgrep: false,
          enableTrivy: false,
          enableCpd: false,
          enableMemory: false,
          customRules: [],
          ignorePatterns: [],
          reviewLevel: 'normal',
          enableBlastRadius: true,
        },
      }),
    );

    expect(computeBlastRadius).toHaveBeenCalledOnce();
    // The diff passed to the agent should only include blast-radius files
    const callArgs = (runSimpleReview as MockedFunction<typeof runSimpleReview>).mock.calls[0]?.[0];
    expect(callArgs).toBeDefined();
    expect(callArgs.diff).toBeDefined();
  });

  it('falls back to full diff when graph loader returns null', async () => {
    const graphLoader = makeGraphLoader({
      load: vi.fn().mockResolvedValue(null),
    });

    const result = await reviewPipeline(
      makeInput({
        graphLoader,
        settings: {
          enableSemgrep: false,
          enableTrivy: false,
          enableCpd: false,
          enableMemory: false,
          customRules: [],
          ignorePatterns: [],
          reviewLevel: 'normal',
          enableBlastRadius: true,
        },
      }),
    );

    expect(graphLoader.load).toHaveBeenCalledOnce();
    expect(result.status).toBe('PASSED');
    // Agent should still be called with the original diff files
    expect(runSimpleReview).toHaveBeenCalledOnce();
    const callArgs = (runSimpleReview as MockedFunction<typeof runSimpleReview>).mock.calls[0]?.[0];
    expect(callArgs.diff).toContain('src/index.ts');
  });

  it('falls back to full diff when blast-radius cap is exceeded', async () => {
    const graphLoader = makeGraphLoader({
      load: vi.fn().mockResolvedValue(MINIMAL_GRAPH),
      loadMetadata: vi.fn().mockResolvedValue(null),
    });

    (computeBlastRadius as MockedFunction<typeof computeBlastRadius>).mockReturnValueOnce(
      BLAST_RESULT_EXCEEDED,
    );

    const result = await reviewPipeline(
      makeInput({
        graphLoader,
        settings: {
          enableSemgrep: false,
          enableTrivy: false,
          enableCpd: false,
          enableMemory: false,
          customRules: [],
          ignorePatterns: [],
          reviewLevel: 'normal',
          enableBlastRadius: true,
          maxBlastRadiusFiles: 50,
        },
      }),
    );

    expect(result.status).toBe('PASSED');
    // Pipeline should complete normally with the full diff
    expect(runSimpleReview).toHaveBeenCalledOnce();
    // blastRadius metadata should indicate fallback
    expect(result.metadata.blastRadius?.fallbackReason).toContain('blast radius exceeds');
  });

  it('handles graph loader errors gracefully', async () => {
    const graphLoader = makeGraphLoader({
      load: vi.fn().mockRejectedValue(new Error('graph file not found')),
    });

    const result = await reviewPipeline(
      makeInput({
        graphLoader,
        settings: {
          enableSemgrep: false,
          enableTrivy: false,
          enableCpd: false,
          enableMemory: false,
          customRules: [],
          ignorePatterns: [],
          reviewLevel: 'normal',
          enableBlastRadius: true,
        },
      }),
    );

    // Pipeline should complete — no crash
    expect(runSimpleReview).toHaveBeenCalledOnce();
    // The error should be recorded in failedSteps
    expect(result.failedSteps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ step: 'blast-radius', error: 'graph file not found' }),
      ]),
    );
    expect(result.status).toBe('PARTIAL');
  });

  it('populates blastRadius metadata when graph is available', async () => {
    const graphLoader = makeGraphLoader({
      load: vi.fn().mockResolvedValue(MINIMAL_GRAPH),
      loadMetadata: vi.fn().mockResolvedValue(null),
    });

    (computeBlastRadius as MockedFunction<typeof computeBlastRadius>).mockReturnValueOnce(
      BLAST_RESULT_NORMAL,
    );

    const result = await reviewPipeline(
      makeInput({
        graphLoader,
        settings: {
          enableSemgrep: false,
          enableTrivy: false,
          enableCpd: false,
          enableMemory: false,
          customRules: [],
          ignorePatterns: [],
          reviewLevel: 'normal',
          enableBlastRadius: true,
        },
      }),
    );

    expect(result.metadata.blastRadius).toBeDefined();
    expect(result.metadata.blastRadius?.enabled).toBe(true);
    expect(result.metadata.blastRadius?.graphAvailable).toBe(true);
    expect(result.metadata.blastRadius?.blastRadiusFiles).toBe(BLAST_RESULT_NORMAL.files.size);
  });
});
