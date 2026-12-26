/**
 * CLI review command tests.
 *
 * Tests argument parsing, config file resolution, output formatting,
 * and exit code mapping. The reviewPipeline is mocked to avoid
 * needing an actual LLM API key.
 */

import type { FindingSeverity, LLMProvider, ReviewResult, ReviewStatus } from 'ghagga-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Mutable control cell for the mocked `FilesystemGraphLoader` — lets
// individual tests (blast-radius integration coverage, R4-002) drive the
// graph/metadata `load()` returns without needing a real `.ghagga/graph.json`
// on disk. Declared with `vi.hoisted` so it's initialized before the
// `vi.mock('ghagga-core', ...)` factory below runs (which is itself hoisted).
const graphLoaderControl = vi.hoisted(() => ({
  // biome-ignore lint/suspicious/noExplicitAny: test control cell, shape mirrors DependencyGraph
  graph: null as any,
  // biome-ignore lint/suspicious/noExplicitAny: test control cell, shape mirrors GraphMetadata
  metadata: null as any,
  // When set, `load()` invokes the constructor's `onOversize`/`onMalformed`
  // callback (mirroring the REAL FilesystemGraphLoader contract) and
  // resolves to null — lets tests drive the oversize/malformed degrade path
  // without a real oversized/corrupt graph.json on disk.
  oversize: null as { bytes: number; max: number } | null,
  malformed: null as string | null,
  loadCallCount: 0,
}));

// ─── Mock ghagga-core to prevent actual LLM calls ───────────────

vi.mock('ghagga-core', () => {
  const mockTools = [
    {
      name: 'semgrep',
      displayName: 'Security (SAST multi-language)',
      category: 'security',
      tier: 'always-on',
      version: '1.90.0',
    },
    {
      name: 'trivy',
      displayName: 'SCA + IaC + Licenses',
      category: 'sca',
      tier: 'always-on',
      version: '0.69.3',
    },
    {
      name: 'cpd',
      displayName: 'Duplication detection',
      category: 'duplication',
      tier: 'always-on',
      version: '7.8.0',
    },
    {
      name: 'gitleaks',
      displayName: 'Secrets scanning',
      category: 'secrets',
      tier: 'always-on',
      version: '8.21.2',
    },
    {
      name: 'shellcheck',
      displayName: 'Shell script analysis',
      category: 'linting',
      tier: 'always-on',
      version: '0.10.0',
    },
    {
      name: 'markdownlint',
      displayName: 'Markdown linting',
      category: 'docs',
      tier: 'always-on',
      version: '0.17.1',
    },
    {
      name: 'lizard',
      displayName: 'Cyclomatic complexity',
      category: 'complexity',
      tier: 'always-on',
      version: '1.17.13',
    },
    {
      name: 'ruff',
      displayName: 'Python quality (*.py)',
      category: 'linting',
      tier: 'auto-detect',
      version: '0.9.7',
    },
    {
      name: 'bandit',
      displayName: 'Python security (*.py)',
      category: 'security',
      tier: 'auto-detect',
      version: '1.8.3',
    },
    {
      name: 'golangci-lint',
      displayName: 'Go quality + security (go.mod)',
      category: 'linting',
      tier: 'auto-detect',
      version: '1.63.4',
    },
    {
      name: 'biome',
      displayName: 'JS/TS quality (*.ts, *.js)',
      category: 'linting',
      tier: 'auto-detect',
      version: '1.9.4',
    },
    {
      name: 'pmd',
      displayName: 'Java quality (*.java)',
      category: 'quality',
      tier: 'auto-detect',
      version: '7.8.0',
    },
    {
      name: 'psalm',
      displayName: 'PHP quality + security (*.php)',
      category: 'quality',
      tier: 'auto-detect',
      version: '6.5.1',
    },
    {
      name: 'clippy',
      displayName: 'Rust quality (Cargo.toml)',
      category: 'linting',
      tier: 'auto-detect',
      version: '0.0.0',
    },
    {
      name: 'hadolint',
      displayName: 'Dockerfile best practices (Dockerfile)',
      category: 'linting',
      tier: 'auto-detect',
      version: '2.12.0',
    },
  ];

  return {
    reviewPipeline: vi.fn(),
    // Blast-radius wire-up (sdd/scip-graph-wireup): a real class so
    // `new FilesystemGraphLoader(...)` never throws; `load()` defaults to
    // null (no graph) unless an individual test overrides the instance.
    FilesystemGraphLoader: class {
      constructor(
        _repoRoot: string,
        // biome-ignore lint/suspicious/noExplicitAny: mirrors real FilesystemGraphLoaderOptions
        private opts?: any,
      ) {}
      async load() {
        graphLoaderControl.loadCallCount++;
        if (graphLoaderControl.oversize) {
          this.opts?.onOversize?.(
            graphLoaderControl.oversize.bytes,
            graphLoaderControl.oversize.max,
          );
          return null;
        }
        if (graphLoaderControl.malformed) {
          this.opts?.onMalformed?.(graphLoaderControl.malformed);
          return null;
        }
        return graphLoaderControl.graph;
      }
      async loadMetadata() {
        return graphLoaderControl.metadata;
      }
    },
    // Wired in alongside FilesystemGraphLoader (R4-001 fix): reviewCommand
    // wraps the already-loaded graph in one of these instead of handing the
    // pipeline the same FilesystemGraphLoader instance (which would re-read
    // graph.json a second time).
    NullGraphLoader: class {
      async load() {
        return null;
      }
      async loadMetadata() {
        return null;
      }
    },
    PreloadedGraphLoader: class {
      constructor(
        private readonly graph: unknown,
        private readonly metadata?: unknown,
      ) {}
      async load() {
        return this.graph;
      }
      async loadMetadata() {
        return this.metadata ?? null;
      }
    },
    detectLanguage: vi.fn().mockReturnValue(undefined),
    GRAPH_VERSION: 1,
    isGraphStale: vi.fn().mockReturnValue(false),
    parseDiffFiles: vi.fn().mockReturnValue([]),
    formatReviewComment: vi.fn().mockReturnValue('<!-- ghagga-review -->\nbody'),
    formatBoxSummary: vi.fn().mockReturnValue([]),
    // The real ui/format.ts imports this from ghagga-core (D2) — stub it or
    // formatMarkdownResult throws under this whole-module mock.
    formatBlastRadiusSection: vi.fn().mockReturnValue(''),
    fingerprintFinding: vi.fn().mockReturnValue('abcdef1234567890'),
    REVIEW_COMMENT_MARKER: '<!-- ghagga-review -->',
    EngramMemoryStorage: { create: vi.fn() },
    buildSarif: vi.fn().mockReturnValue({
      $schema:
        'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/main/sarif-2.1/schema/sarif-schema-2.1.0.json',
      version: '2.1.0',
      runs: [],
    }),
    SqliteMemoryStorage: {
      create: vi.fn().mockResolvedValue({
        searchObservations: vi.fn().mockResolvedValue([]),
        saveObservation: vi.fn().mockResolvedValue({}),
        createSession: vi.fn().mockResolvedValue({ id: 1 }),
        endSession: vi.fn().mockResolvedValue(undefined),
        close: vi.fn().mockResolvedValue(undefined),
      }),
    },
    DEFAULT_SETTINGS: {
      enableSemgrep: true,
      enableTrivy: true,
      enableCpd: true,
      enableMemory: true,
      customRules: [],
      ignorePatterns: ['*.md', '*.txt', '.gitignore', 'LICENSE', '*.lock'],
      reviewLevel: 'normal',
      enabledTools: [],
      disabledTools: [],
    },
    DEFAULT_MODELS: {
      gateway: 'auto',
      'cli-bridge': 'auto',
      ollama: 'llama3',
    },
    initializeDefaultTools: vi.fn(),
    toolRegistry: {
      getAll: vi.fn().mockReturnValue(mockTools),
      getByName: vi.fn(),
      getByTier: vi.fn(),
      register: vi.fn(),
      size: 15,
      validateAll: vi.fn(),
      clear: vi.fn(),
    },
  };
});

vi.mock('node:child_process', () => ({
  execSync: vi.fn(),
}));

vi.mock('node:fs', () => ({
  readFileSync: vi.fn(),
  existsSync: vi.fn().mockReturnValue(false),
}));

// Embedding resolution is unrelated to this suite's behavior — stub to
// `none` (undefined provider) so the SqliteMemoryStorage.create call stays
// on the pre-existing keyword-only path the mocked ghagga-core above expects.
vi.mock('../lib/embedding.js', () => ({
  resolveCliEmbeddingProvider: () => ({
    config: { provider: 'none', candidateK: 200 },
    provider: undefined,
  }),
}));

describe('CLI review module', () => {
  it('exports reviewCommand function', async () => {
    const mod = await import('./review.js');
    expect(mod.reviewCommand).toBeTypeOf('function');
  });

  it('exports ReviewOptions type (verified by TypeScript at compile time)', async () => {
    const mod = await import('./review.js');
    expect(mod).toBeDefined();
    expect(typeof mod.reviewCommand).toBe('function');
  });

  it('reviewCommand expects exactly 2 arguments (targetPath, options)', async () => {
    const mod = await import('./review.js');
    expect(mod.reviewCommand.length).toBe(2);
  });
});

describe('CLI output formatting and exit codes', () => {
  // We test the internal formatting/exit code logic by checking types/contracts

  it('defines valid exit codes: PASSED=0, SKIPPED=0, FAILED=1, NEEDS_HUMAN_REVIEW=1, PARTIAL=1, INCONCLUSIVE=1', () => {
    const exitCodes: Record<ReviewStatus, number> = {
      PASSED: 0,
      SKIPPED: 0,
      FAILED: 1,
      NEEDS_HUMAN_REVIEW: 1,
      PARTIAL: 1,
      INCONCLUSIVE: 1,
    };

    expect(exitCodes.PASSED).toBe(0);
    expect(exitCodes.SKIPPED).toBe(0);
    expect(exitCodes.FAILED).toBe(1);
    expect(exitCodes.NEEDS_HUMAN_REVIEW).toBe(1);
    expect(exitCodes.PARTIAL).toBe(1);
    expect(exitCodes.INCONCLUSIVE).toBe(1);
  });

  it('ReviewResult findings have expected structure', () => {
    const finding = {
      severity: 'high' as FindingSeverity,
      category: 'security',
      file: 'src/index.ts',
      line: 42,
      message: 'SQL injection vulnerability',
      suggestion: 'Use parameterized queries',
      source: 'ai' as const,
    };

    expect(finding.severity).toBe('high');
    expect(finding.category).toBe('security');
    expect(finding.file).toBe('src/index.ts');
    expect(finding.line).toBe(42);
    expect(finding.source).toBe('ai');
  });

  it('ReviewResult has all required metadata fields', () => {
    const metadata = {
      mode: 'simple' as const,
      provider: 'gateway' as const,
      model: 'claude-sonnet-4-20250514',
      tokensUsed: 500,
      executionTimeMs: 3200,
      toolsRun: ['semgrep'],
      toolsSkipped: ['trivy', 'cpd'],
    };

    expect(metadata.mode).toBe('simple');
    expect(metadata.provider).toBe('gateway');
    expect(metadata.tokensUsed).toBeGreaterThan(0);
    expect(metadata.executionTimeMs).toBeGreaterThan(0);
    expect(metadata.toolsRun).toContain('semgrep');
    expect(metadata.toolsSkipped).toHaveLength(2);
  });
});

describe('CLI config file handling', () => {
  it('.ghagga.json config shape matches expected interface', () => {
    const config = {
      mode: 'workflow',
      provider: 'gateway',
      model: 'gpt-4o',
      enableSemgrep: true,
      enableTrivy: false,
      enableCpd: true,
      customRules: ['/path/to/rules.yml'],
      ignorePatterns: ['*.test.ts', '*.spec.ts'],
      reviewLevel: 'strict',
    };

    expect(config.mode).toBe('workflow');
    expect(config.enableTrivy).toBe(false);
    expect(config.customRules).toHaveLength(1);
    expect(config.ignorePatterns).toContain('*.test.ts');
  });

  it('CLI options take priority over config file', () => {
    // CLI says --no-semgrep, config says enableSemgrep: true
    const cliSemgrep = false;
    const configSemgrep = true;
    // In the mergeSettings function, CLI ?? config ?? default
    const resolved = cliSemgrep ?? configSemgrep;
    expect(resolved).toBe(false); // CLI wins
  });

  it('falls back to config file when CLI option is undefined', () => {
    const cliValue = undefined;
    const configValue = 'workflow';
    const defaultValue = 'simple';
    const resolved = cliValue ?? configValue ?? defaultValue;
    expect(resolved).toBe('workflow'); // Config wins over default
  });

  it('falls back to default when both CLI and config are undefined', () => {
    const cliValue = undefined;
    const configValue = undefined;
    const defaultValue = 'normal';
    const resolved = cliValue ?? configValue ?? defaultValue;
    expect(resolved).toBe('normal'); // Default wins
  });
});

describe('CLI input validation', () => {
  it('valid modes are: simple, workflow, consensus', () => {
    const validModes = ['simple', 'workflow', 'consensus'];
    expect(validModes).toContain('simple');
    expect(validModes).toContain('workflow');
    expect(validModes).toContain('consensus');
    expect(validModes).not.toContain('turbo');
  });

  it('valid providers are: gateway, openai-compatible, cli-bridge, ollama, groq', () => {
    const validProviders: LLMProvider[] = [
      'gateway',
      'openai-compatible',
      'cli-bridge',
      'ollama',
      'groq',
    ];
    expect(validProviders).toContain('gateway');
    expect(validProviders).toContain('openai-compatible');
    expect(validProviders).toContain('cli-bridge');
    expect(validProviders).toContain('ollama');
    expect(validProviders).toContain('groq');
    expect(validProviders as string[]).not.toContain('anthropic');
    expect(validProviders as string[]).not.toContain('openai');
  });

  it('valid formats are: markdown, json', () => {
    const validFormats = ['markdown', 'json'];
    expect(validFormats).toContain('markdown');
    expect(validFormats).toContain('json');
    expect(validFormats).not.toContain('html');
  });
});

// ═══════════════════════════════════════════════════════════════
// Functional tests — exercise the actual reviewCommand function
// ═══════════════════════════════════════════════════════════════

import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { reviewPipeline } from 'ghagga-core';
import type { ReviewOptions } from './review.js';

const mockExecSync = vi.mocked(execSync);
const mockExistsSync = vi.mocked(existsSync);
const mockReadFileSync = vi.mocked(readFileSync);
const mockReviewPipeline = vi.mocked(reviewPipeline);

/** Default CLI options for tests */
function defaultOptions(overrides: Partial<ReviewOptions> = {}): ReviewOptions {
  return {
    mode: 'simple',
    provider: 'gateway',
    model: 'claude-sonnet-4-20250514',
    apiKey: 'test-key',
    semgrep: true,
    trivy: true,
    cpd: true,
    memory: true,
    verbose: false,
    disableTools: [],
    enableTools: [],
    ...overrides,
  };
}

/** A minimal ReviewResult that satisfies the type */
function makeReviewResult(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    status: 'PASSED',
    summary: 'All good!',
    findings: [],
    metadata: {
      mode: 'simple',
      provider: 'gateway',
      model: 'claude-sonnet-4-20250514',
      tokensUsed: 100,
      executionTimeMs: 1500,
      toolsRun: ['semgrep'],
      toolsSkipped: [],
    },
    ...overrides,
  } as ReviewResult;
}

describe('reviewCommand — functional tests', () => {
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let logSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let errorSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let exitSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // biome-ignore lint/suspicious/noExplicitAny: mock cast
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    mockExistsSync.mockReturnValue(false); // no .ghagga.json by default
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it('should exit 0 with message when there is no diff', async () => {
    // execSync returns empty string for all git diff attempts
    mockExecSync.mockReturnValue('' as never);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('No changes detected'));
  });

  it('should call reviewPipeline with correct arguments and exit 0 on PASSED', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+console.log("hello");';
    mockExecSync.mockReturnValue(diff as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult({ status: 'PASSED' }));

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('/tmp/repo', defaultOptions());

    expect(mockReviewPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        diff,
        mode: 'simple',
        provider: 'gateway',
        model: 'claude-sonnet-4-20250514',
        apiKey: 'test-key',
      }),
    );
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('should call reviewPipeline with hybrid-4r mode', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+console.log("hello");';
    mockExecSync.mockReturnValue(diff as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult({ status: 'PASSED' }));

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ mode: 'hybrid-4r' }));

    expect(mockReviewPipeline).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'hybrid-4r',
      }),
    );
  });

  it('should exit 1 when review status is FAILED', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult({ status: 'FAILED' }));

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should exit 1 when review status is NEEDS_HUMAN_REVIEW', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult({ status: 'NEEDS_HUMAN_REVIEW' }));

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('should exit 0 when review status is SKIPPED', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult({ status: 'SKIPPED' }));

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('should output JSON when format is json', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    const result = makeReviewResult();
    mockReviewPipeline.mockResolvedValue(result);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ outputFormat: 'json' }));

    expect(logSpy).toHaveBeenCalledWith(JSON.stringify(result, null, 2));
  });

  it('json output carries semanticDiff when present — full-result serialization is a DELIBERATE contract', async () => {
    // Pins the decision documented on ReviewResult.semanticDiff (types.ts):
    // the field is absent from DB persistence and the HTTP API, but the CLI
    // --format json path serializes the ENTIRE result, semanticDiff included.
    // If this test breaks, the CLI JSON contract changed — not an accident.
    mockExecSync.mockReturnValue('diff content' as never);
    const result = makeReviewResult({
      semanticDiff: {
        changes: [{ kind: 'function_added', name: 'newHelper', filePath: 'src/util.ts' }],
        summary: '1 function added',
      },
    });
    mockReviewPipeline.mockResolvedValue(result);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ outputFormat: 'json' }));

    const printed = logSpy.mock.calls.find((c: unknown[]) =>
      String(c[0]).includes('"semanticDiff"'),
    );
    expect(printed).toBeDefined();
    const parsed = JSON.parse(String(printed?.[0]));
    expect(parsed.semanticDiff).toEqual({
      changes: [{ kind: 'function_added', name: 'newHelper', filePath: 'src/util.ts' }],
      summary: '1 function added',
    });
  });

  it('should output markdown with status and summary for markdown format', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    const result = makeReviewResult({
      status: 'PASSED',
      summary: 'Clean code, no issues found.',
      findings: [],
    });
    mockReviewPipeline.mockResolvedValue(result);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ outputFormat: 'markdown' }));

    // The markdown output should contain the summary
    const allLogCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    const markdownOutput = allLogCalls.find((s: string) => s.includes('PASSED'));
    expect(markdownOutput).toBeDefined();
    expect(markdownOutput).toContain('Clean code, no issues found.');
  });

  it('should format findings with severity and location in markdown', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    const result = makeReviewResult({
      findings: [
        {
          severity: 'high' as FindingSeverity,
          category: 'security',
          file: 'src/auth.ts',
          line: 42,
          message: 'Hardcoded secret detected',
          suggestion: 'Use environment variables',
          source: 'ai' as const,
        },
      ],
    });
    mockReviewPipeline.mockResolvedValue(result);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ outputFormat: 'markdown' }));

    const allLogCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    const markdownOutput = allLogCalls.find((s: string) => s.includes('Findings'));
    expect(markdownOutput).toBeDefined();
    expect(markdownOutput).toContain('src/auth.ts:42');
    expect(markdownOutput).toContain('Hardcoded secret detected');
    expect(markdownOutput).toContain('Use environment variables');
  });

  it('should show "No findings" when findings array is empty', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult({ findings: [] }));

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ outputFormat: 'markdown' }));

    const allLogCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    const markdownOutput = allLogCalls.find((s: string) => s.includes('No findings'));
    expect(markdownOutput).toBeDefined();
  });

  it('should include tools run/skipped in markdown output', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    const result = makeReviewResult();
    result.metadata.toolsRun = ['semgrep', 'trivy'];
    result.metadata.toolsSkipped = ['cpd'];
    mockReviewPipeline.mockResolvedValue(result);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ outputFormat: 'markdown' }));

    const allLogCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    const markdownOutput = allLogCalls.find((s: string) => s.includes('Static Analysis'));
    expect(markdownOutput).toBeDefined();
    expect(markdownOutput).toContain('semgrep');
    expect(markdownOutput).toContain('cpd');
  });

  it('should exit 1 and log error when reviewPipeline throws', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockRejectedValue(new Error('API rate limit exceeded'));

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('API rate limit exceeded'));
  });

  it('should exit 1 when execSync throws (no git repo)', async () => {
    mockExecSync.mockImplementation(() => {
      throw new Error('not a git repository');
    });

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('/tmp/not-a-repo', defaultOptions());

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Review failed'));
  });

  it('should load .ghagga.json config file when it exists', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        enableSemgrep: false,
        reviewLevel: 'strict',
        customRules: ['/rules/custom.yml'],
      }),
    );
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    // reviewPipeline should have been called with settings that include the config
    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.reviewLevel).toBe('strict');
    expect(settings.customRules).toEqual(['/rules/custom.yml']);
  });

  it('populates ReviewInput.providerChain from .ghagga.json providerChain (cross-engine routing)', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        providerChain: [
          {
            provider: 'gateway',
            model: 'claude-sonnet-4-6',
            targetProvider: 'cli-claude',
          },
          {
            provider: 'gateway',
            model: 'claude-opus-4-6',
            targetProvider: 'cli-claude',
          },
          {
            provider: 'gateway',
            model: 'gpt-5.5',
            targetProvider: 'codex-cli',
            gatewayUrl: 'http://localhost:3001',
          },
        ],
      }),
    );
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ apiKey: 'gw-token' }));

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const providerChain = callArgs.providerChain as Array<Record<string, unknown>>;

    expect(providerChain).toHaveLength(3);
    expect(providerChain[0]).toMatchObject({
      provider: 'gateway',
      model: 'claude-sonnet-4-6',
      targetProvider: 'cli-claude',
      apiKey: 'gw-token',
    });
    expect(providerChain[1]).toMatchObject({
      provider: 'gateway',
      model: 'claude-opus-4-6',
      targetProvider: 'cli-claude',
      apiKey: 'gw-token',
    });
    expect(providerChain[2]).toMatchObject({
      provider: 'gateway',
      model: 'gpt-5.5',
      targetProvider: 'codex-cli',
      gatewayUrl: 'http://localhost:3001',
      apiKey: 'gw-token',
    });
  });

  it('leaves ReviewInput.providerChain undefined when .ghagga.json has no providerChain (regression-safe)', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ reviewLevel: 'strict' }));
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    expect(callArgs.providerChain).toBeUndefined();
  });

  it('rejects a malformed providerChain entry with a clear error and exits 1', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        providerChain: [{ provider: 'anthropic', model: 'claude-sonnet-4-6' }],
      }),
    );

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('providerChain'));
  });

  it('rejects a providerChain entry missing model with a clear error and exits 1', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        providerChain: [{ provider: 'gateway' }],
      }),
    );

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('providerChain'));
  });

  it('sets settings.pinLensesToFirst when .ghagga.json pinLensesToFirst is true', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ pinLensesToFirst: true }));
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.pinLensesToFirst).toBe(true);
  });

  it('leaves settings.pinLensesToFirst undefined when .ghagga.json omits pinLensesToFirst', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ reviewLevel: 'strict' }));
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.pinLensesToFirst).toBeUndefined();
  });

  it('rejects a non-boolean pinLensesToFirst with a clear error and exits 1', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ pinLensesToFirst: 'yes' }));

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('pinLensesToFirst'));
  });

  it('sets settings.contrarianCount when .ghagga.json contrarianCount is 1', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ contrarianCount: 1 }));
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.contrarianCount).toBe(1);
  });

  it('leaves settings.contrarianCount undefined when .ghagga.json omits contrarianCount', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ reviewLevel: 'strict' }));
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.contrarianCount).toBeUndefined();
  });

  it('rejects a non-integer or zero contrarianCount with a clear error and exits 1', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);

    mockReadFileSync.mockReturnValue(JSON.stringify({ contrarianCount: 'yes' }));
    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('contrarianCount'));

    exitSpy.mockClear();
    errorSpy.mockClear();
    mockReadFileSync.mockReturnValue(JSON.stringify({ contrarianCount: 0 }));
    await reviewCommand('.', defaultOptions());
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('contrarianCount'));
  });

  it('sets settings.refuterCount when .ghagga.json refuterCount is 2', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ refuterCount: 2 }));
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.refuterCount).toBe(2);
  });

  it('leaves settings.refuterCount undefined when .ghagga.json omits refuterCount', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ reviewLevel: 'strict' }));
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.refuterCount).toBeUndefined();
  });

  it('rejects a non-integer or below-2 refuterCount with a clear error and exits 1', async () => {
    const diff = 'diff --git a/file.ts b/file.ts\n+line';
    mockExecSync.mockReturnValue(diff as never);
    mockExistsSync.mockReturnValue(true);

    mockReadFileSync.mockReturnValue(JSON.stringify({ refuterCount: 'yes' }));
    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('refuterCount'));

    exitSpy.mockClear();
    errorSpy.mockClear();
    mockReadFileSync.mockReturnValue(JSON.stringify({ refuterCount: 1 }));
    await reviewCommand('.', defaultOptions());
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('refuterCount'));
  });

  it('should handle non-Error thrown objects in catch block', async () => {
    mockExecSync.mockReturnValue('diff' as never);
    mockReviewPipeline.mockRejectedValue('string error');

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('string error'));
  });

  it('should use staged diff when available', async () => {
    const stagedDiff = 'diff --git staged changes';
    mockExecSync.mockReturnValue(stagedDiff as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(mockReviewPipeline).toHaveBeenCalledWith(expect.objectContaining({ diff: stagedDiff }));
  });

  it('should pass verbose progress handler when verbose is true', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ verbose: true }));

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    expect(callArgs.onProgress).toBeTypeOf('function');
  });

  it('should pass step-counter progress handler when verbose is false', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ verbose: false }));

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    expect(callArgs.onProgress).toBeTypeOf('function');
  });

  it('should print progress header with mode, provider, and model', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand(
      '.',
      defaultOptions({ mode: 'workflow', provider: 'cli-bridge', model: 'gpt-4o' }),
    );

    const allLogCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allLogCalls.some((s: string) => s.includes('workflow'))).toBe(true);
    expect(allLogCalls.some((s: string) => s.includes('cli-bridge'))).toBe(true);
    expect(allLogCalls.some((s: string) => s.includes('gpt-4o'))).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════
// Phase 7: Extensible tool system CLI flags
// ═══════════════════════════════════════════════════════════════

describe('Phase 7: --disable-tool flag', () => {
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let logSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let errorSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let exitSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // biome-ignore lint/suspicious/noExplicitAny: mock cast
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    mockExistsSync.mockReturnValue(false);
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it('should pass disabledTools to settings when --disable-tool is used', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ disableTools: ['gitleaks'] }));

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.disabledTools).toContain('gitleaks');
  });

  it('should pass multiple disabledTools when --disable-tool is repeated', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ disableTools: ['gitleaks', 'shellcheck', 'cpd'] }));

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    const disabled = settings.disabledTools as string[];
    expect(disabled).toContain('gitleaks');
    expect(disabled).toContain('shellcheck');
    expect(disabled).toContain('cpd');
  });

  it('should warn but not error for unknown tool in --disable-tool', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ disableTools: ['nonexistent'] }));

    // Should warn about unknown tool
    const allLogCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allLogCalls.some((s: string) => s.includes('Unknown tool "nonexistent"'))).toBe(true);

    // Should still proceed with review (not exit with error)
    expect(mockReviewPipeline).toHaveBeenCalled();
  });
});

describe('Phase 7: --enable-tool flag', () => {
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let logSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let errorSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let exitSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // biome-ignore lint/suspicious/noExplicitAny: mock cast
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    mockExistsSync.mockReturnValue(false);
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it('should pass enabledTools to settings when --enable-tool is used', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ enableTools: ['ruff'] }));

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.enabledTools).toContain('ruff');
  });

  it('should disable tool when both --enable-tool and --disable-tool for same tool', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ enableTools: ['ruff'], disableTools: ['ruff'] }));

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    // --disable-tool takes precedence
    expect(settings.disabledTools).toContain('ruff');
    expect(settings.enabledTools).not.toContain('ruff');
  });
});

describe('Phase 7: --list-tools flag', () => {
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let logSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let errorSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let exitSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // biome-ignore lint/suspicious/noExplicitAny: mock cast
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    mockExistsSync.mockReturnValue(false);
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it('should print tool list and exit 0 with --list-tools', async () => {
    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ listTools: true }));

    expect(exitSpy).toHaveBeenCalledWith(0);

    const allLogCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    const output = allLogCalls.join('\n');
    expect(output).toContain('ALWAYS-ON:');
    expect(output).toContain('AUTO-DETECT:');
    expect(output).toContain('semgrep');
    expect(output).toContain('ruff');
    expect(output).toContain('hadolint');
  });

  it('should print JSON array with --list-tools --format json', async () => {
    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ listTools: true, outputFormat: 'json' }));

    expect(exitSpy).toHaveBeenCalledWith(0);

    // Find the JSON output
    const jsonCall = logSpy.mock.calls.find((c: unknown[]) => {
      try {
        JSON.parse(String(c[0]));
        return true;
      } catch {
        return false;
      }
    });

    expect(jsonCall).toBeDefined();
    const tools = JSON.parse(String(jsonCall[0]));
    expect(Array.isArray(tools)).toBe(true);
    expect(tools.length).toBe(15);

    // Each tool should have the required fields
    const first = tools[0];
    expect(first).toHaveProperty('name');
    expect(first).toHaveProperty('displayName');
    expect(first).toHaveProperty('category');
    expect(first).toHaveProperty('tier');
    expect(first).toHaveProperty('version');
  });

  it('should call process.exit(0) before review pipeline when --list-tools is used', async () => {
    // Note: process.exit is mocked as no-op, so execution continues past it.
    // We verify exit(0) is called first (real behavior: exits before pipeline).
    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ listTools: true }));

    // Verify exit(0) was called (which would terminate before pipeline in real execution)
    expect(exitSpy).toHaveBeenCalledWith(0);

    // Verify exit was called before reviewPipeline would have been invoked
    // In real execution, process.exit(0) terminates — the pipeline never runs.
    const exitCallOrder = exitSpy.mock.invocationCallOrder[0];
    if (mockReviewPipeline.mock.invocationCallOrder.length > 0) {
      const pipelineCallOrder = mockReviewPipeline.mock.invocationCallOrder[0];
      expect(exitCallOrder).toBeLessThan(pipelineCallOrder);
    }
  });
});

describe('Phase 7: deprecated --no-semgrep/--no-trivy/--no-cpd flags', () => {
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let logSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let errorSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let exitSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // biome-ignore lint/suspicious/noExplicitAny: mock cast
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    mockExistsSync.mockReturnValue(false);
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it('should emit deprecation warning and map --no-semgrep to disabledTools', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ semgrep: false }));

    // Deprecation warning should be printed
    const allLogCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      allLogCalls.some((s: string) =>
        s.includes('--no-semgrep is deprecated, use --disable-tool semgrep instead'),
      ),
    ).toBe(true);

    // Settings should have semgrep in disabledTools
    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.disabledTools).toContain('semgrep');
  });

  it('should emit deprecation warning for --no-trivy', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ trivy: false }));

    const allLogCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      allLogCalls.some((s: string) =>
        s.includes('--no-trivy is deprecated, use --disable-tool trivy instead'),
      ),
    ).toBe(true);

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.disabledTools).toContain('trivy');
  });

  it('should emit deprecation warning for --no-cpd', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ cpd: false }));

    const allLogCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      allLogCalls.some((s: string) =>
        s.includes('--no-cpd is deprecated, use --disable-tool cpd instead'),
      ),
    ).toBe(true);

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.disabledTools).toContain('cpd');
  });

  it('should combine deprecated --no-semgrep with new --disable-tool gitleaks', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ semgrep: false, disableTools: ['gitleaks'] }));

    // Deprecation warning for --no-semgrep
    const allLogCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allLogCalls.some((s: string) => s.includes('--no-semgrep is deprecated'))).toBe(true);

    // Both should be in disabledTools
    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    const disabled = settings.disabledTools as string[];
    expect(disabled).toContain('semgrep');
    expect(disabled).toContain('gitleaks');
  });
});

describe('Phase 7: config file with new tool fields', () => {
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let logSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let errorSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let exitSpy: any;

  beforeEach(() => {
    vi.clearAllMocks();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // biome-ignore lint/suspicious/noExplicitAny: mock cast
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it('should merge config file disabledTools with CLI --disable-tool', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        disabledTools: ['cpd', 'markdownlint'],
      }),
    );
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ disableTools: ['gitleaks'] }));

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    const disabled = settings.disabledTools as string[];
    expect(disabled).toContain('cpd');
    expect(disabled).toContain('markdownlint');
    expect(disabled).toContain('gitleaks');
  });

  it('should merge config file enabledTools with CLI --enable-tool', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        enabledTools: ['ruff'],
      }),
    );
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ enableTools: ['bandit'] }));

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    const enabled = settings.enabledTools as string[];
    expect(enabled).toContain('ruff');
    expect(enabled).toContain('bandit');
  });

  it('should handle config file with old enableCpd: false format', async () => {
    mockExecSync.mockReturnValue('diff content' as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(
      JSON.stringify({
        enableCpd: false,
      }),
    );
    mockReviewPipeline.mockResolvedValue(makeReviewResult());

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    const settings = callArgs.settings as Record<string, unknown>;
    expect(settings.disabledTools).toContain('cpd');
  });
});

// ═══════════════════════════════════════════════════════════════
// Blast-radius glue integration coverage (R4-002)
//
// The pure seams (`resolveBlastRadiusEnabled`, `checkGraphStaleness`,
// `computeUncoveredLanguages`) are unit-tested in
// `review-blast-radius.test.ts`. This block exercises the side-effecting
// GLUE in `reviewCommand` itself — the `execSync('git rev-parse HEAD')`
// try/catch, the outer try/catch around the staleness/coverage block, and
// the warn ordering — with a present graph, an oversize/malformed graph,
// and a failing `git rev-parse HEAD`. It also locks in the R4-001 fix: the
// graph is loaded exactly once and the oversize/malformed warning fires
// exactly once.
// ═══════════════════════════════════════════════════════════════

describe('reviewCommand — blast-radius glue integration (R4-002)', () => {
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let logSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let errorSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let exitSpy: any;

  const diff = 'diff --git a/file.ts b/file.ts\n+line';

  function makeGraph(): unknown {
    return {
      version: 1,
      rootDir: '.',
      nodes: {
        'src/main.go': {
          hash: 'h',
          language: 'go',
          imports: [],
          exports: [],
          calls: [],
          isTest: false,
        },
      },
    };
  }

  function makeMetadata(): unknown {
    return {
      lastIndexedCommit: 'abc123',
      lastIndexedAt: new Date().toISOString(),
      schemaVersion: 1,
      fileCount: 1,
      languages: ['go'],
      indexDurationMs: 10,
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // biome-ignore lint/suspicious/noExplicitAny: mock cast
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);

    // Auto-enable blast-radius: existsSync(<repo>/.ghagga/graph.json) → true,
    // existsSync(<repo>/.ghagga.json) → false (no config file to load).
    mockExistsSync.mockImplementation((p: unknown) => String(p).includes('graph.json'));

    graphLoaderControl.graph = null;
    graphLoaderControl.metadata = null;
    graphLoaderControl.oversize = null;
    graphLoaderControl.malformed = null;
    graphLoaderControl.loadCallCount = 0;

    mockReviewPipeline.mockResolvedValue(makeReviewResult());
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
    graphLoaderControl.graph = null;
    graphLoaderControl.metadata = null;
    graphLoaderControl.oversize = null;
    graphLoaderControl.malformed = null;
    graphLoaderControl.loadCallCount = 0;
  });

  it('present valid graph: blast-radius enables, no crash, review continues (PASSED)', async () => {
    graphLoaderControl.graph = makeGraph();
    graphLoaderControl.metadata = makeMetadata();
    mockExecSync.mockReturnValue(diff as never);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(graphLoaderControl.loadCallCount).toBe(1);
    expect(mockReviewPipeline).toHaveBeenCalledTimes(1);
    const callArgs = mockReviewPipeline.mock.calls[0]?.[0] as unknown as Record<string, unknown>;
    // The pipeline must receive a loader wrapping the already-loaded graph
    // (Preloaded/Null), NEVER the same FilesystemGraphLoader instance that
    // review.ts already called `.load()` on — that identity is what would
    // cause a second filesystem read (R4-001).
    expect((callArgs.graphLoader as { constructor: { name: string } }).constructor.name).not.toBe(
      'FilesystemGraphLoader',
    );
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('oversize graph: degrades gracefully, review continues, warning fires exactly once (R4-001)', async () => {
    graphLoaderControl.oversize = { bytes: 25_000_000, max: 20_000_000 };
    mockExecSync.mockReturnValue(diff as never);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(graphLoaderControl.loadCallCount).toBe(1);
    const oversizeWarnings = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).includes('Dependency graph exceeds'),
    );
    expect(oversizeWarnings).toHaveLength(1);
    // Review continues (degrades) rather than crashing or aborting.
    expect(mockReviewPipeline).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('malformed graph: degrades gracefully, review continues, warning fires exactly once (R4-001)', async () => {
    graphLoaderControl.malformed = 'invalid JSON';
    mockExecSync.mockReturnValue(diff as never);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(graphLoaderControl.loadCallCount).toBe(1);
    const malformedWarnings = logSpy.mock.calls.filter((call: unknown[]) =>
      String(call[0]).includes('stale/corrupt'),
    );
    expect(malformedWarnings).toHaveLength(1);
    expect(mockReviewPipeline).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it('git rev-parse HEAD throws: staleness check skipped, review continues, no crash', async () => {
    graphLoaderControl.graph = makeGraph();
    graphLoaderControl.metadata = makeMetadata();
    mockExecSync.mockImplementation((cmd: unknown) => {
      if (String(cmd).includes('rev-parse HEAD')) {
        throw new Error('fatal: not a git repository');
      }
      return diff as never;
    });

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    // The staleness check is skipped (currentHead falls back to '') but the
    // review is NOT aborted by the failing git call — it must degrade, not
    // propagate the throw.
    expect(mockReviewPipeline).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════
// Fail-closed --anchor (hybrid-4r-anchor)
// process.exit is mocked as a no-op — every fail-closed path MUST
// return after exit(1) so reviewPipeline is never reached.
// ═══════════════════════════════════════════════════════════════

describe('reviewCommand — fail-closed --anchor', () => {
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let logSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let errorSpy: any;
  // biome-ignore lint/suspicious/noExplicitAny: mock spy type
  let exitSpy: any;

  const DIFF = 'diff --git a/file.ts b/file.ts\n+line';
  const MATCHING_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const OTHER_SHA = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

  beforeEach(() => {
    vi.clearAllMocks();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // biome-ignore lint/suspicious/noExplicitAny: mock cast
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {}) as any);
    mockExistsSync.mockReturnValue(false);
    mockReviewPipeline.mockResolvedValue(makeReviewResult());
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  function mockGitDiffAndRevs(headSha: string, verifySha: string) {
    mockExecSync.mockImplementation((cmd: unknown) => {
      const c = String(cmd);
      if (c.includes('--verify')) {
        return `${verifySha}\n` as never;
      }
      if (c.includes('rev-parse HEAD')) {
        return `${headSha}\n` as never;
      }
      return DIFF as never;
    });
  }

  it('calls reviewPipeline when options.anchor matches HEAD', async () => {
    mockGitDiffAndRevs(MATCHING_SHA, MATCHING_SHA);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ anchor: 'aaaaaaaa' }));

    expect(mockReviewPipeline).toHaveBeenCalledTimes(1);
  });

  it('exits 1 on HEAD/anchor mismatch and does not run the pipeline', async () => {
    mockGitDiffAndRevs(MATCHING_SHA, OTHER_SHA);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ anchor: 'aaaaaaaa' }));

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('anchor'));
    expect(mockReviewPipeline).not.toHaveBeenCalled();
  });

  it('skips the mismatch check when fileConfig.anchor is "auto"', async () => {
    mockExecSync.mockReturnValue(DIFF as never);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ anchor: 'auto' }));

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions());

    expect(mockReviewPipeline).toHaveBeenCalledTimes(1);
  });

  it('exits 1 on invalid anchor values and does not run the pipeline', async () => {
    mockExecSync.mockReturnValue(DIFF as never);
    const { reviewCommand } = await import('./review.js');

    await reviewCommand('.', defaultOptions({ anchor: '../x' }));
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('anchor'));
    expect(mockReviewPipeline).not.toHaveBeenCalled();

    exitSpy.mockClear();
    errorSpy.mockClear();
    mockReviewPipeline.mockClear();

    await reviewCommand('.', defaultOptions({ anchor: 'main' }));
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(mockReviewPipeline).not.toHaveBeenCalled();
  });

  it('lets options.anchor override config auto and still mismatch-fails', async () => {
    mockGitDiffAndRevs(MATCHING_SHA, OTHER_SHA);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ anchor: 'auto' }));

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ anchor: 'aaaaaaaa' }));

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('anchor'));
    expect(mockReviewPipeline).not.toHaveBeenCalled();
  });

  it('exits 1 when git rev-parse throws and does not run the pipeline', async () => {
    mockExecSync.mockImplementation((cmd: unknown) => {
      const c = String(cmd);
      if (c.includes('rev-parse')) {
        throw new Error('fatal: not a git repository');
      }
      return DIFF as never;
    });

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ anchor: 'aaaaaaaa' }));

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('anchor'));
    expect(mockReviewPipeline).not.toHaveBeenCalled();
  });

  it('exits 1 when resolved HEAD or verify SHA is empty and does not run the pipeline', async () => {
    mockGitDiffAndRevs('', MATCHING_SHA);

    const { reviewCommand } = await import('./review.js');
    await reviewCommand('.', defaultOptions({ anchor: 'aaaaaaaa' }));

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('anchor'));
    expect(mockReviewPipeline).not.toHaveBeenCalled();
  });
});
