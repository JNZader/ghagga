/**
 * Unit tests for formatReviewComment.
 *
 * Tests the PR comment formatting function in isolation,
 * covering all spec scenarios from the deduplicate-format-review-comment change.
 */

import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from './diff/parse.js';
import {
  buildStatsBar,
  categorizeFiles,
  demoteMarkdownHeadings,
  formatBlastRadiusSection,
  formatFileCategorySummary,
  formatReviewComment,
  formatSecurityCoverageSection,
  formatSemanticDiffSection,
  formatUntestedHunksSection,
  SEVERITY_EMOJI,
  STATUS_EMOJI,
} from './format.js';
import { computeBlastRadius } from './graph/blast-radius.js';
import { renderMermaidDiagram } from './graph/diagram.js';
import { buildBlastRadiusDiagramSummary } from './graph/diagram-summary.js';
import type { BlastRadiusDiagram, DependencyGraph, GraphNode } from './graph/schema.js';
import { GRAPH_VERSION } from './graph/schema.js';
import {
  type EntityChange,
  extractSemanticDiff,
  type SemanticDiff,
} from './semantic-diff/index.js';
import type { FindingSeverity, ReviewFinding, ReviewResult } from './types.js';

/** Minimal graph node for the blast-radius diagram tests. */
function makeGraphNode(overrides: Partial<GraphNode> = {}): GraphNode {
  return {
    hash: 'h',
    language: 'typescript',
    imports: [],
    exports: [],
    calls: [],
    isTest: false,
    ...overrides,
  };
}

// ─── Helpers ────────────────────────────────────────────────────

function makeResult(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    status: 'PASSED',
    summary: 'All good.',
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
      tokensUsed: 1000,
      executionTimeMs: 2000,
      toolsRun: [],
      toolsSkipped: [],
    },
    ...overrides,
  };
}

function makeFinding(overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  return {
    severity: 'medium',
    category: 'style',
    file: 'src/index.ts',
    message: 'Test finding',
    source: 'ai',
    ...overrides,
  };
}

// ─── Exported Constants ─────────────────────────────────────────

describe('STATUS_EMOJI', () => {
  it('maps all ReviewStatus values', () => {
    expect(STATUS_EMOJI.PASSED).toContain('PASSED');
    expect(STATUS_EMOJI.FAILED).toContain('FAILED');
    expect(STATUS_EMOJI.NEEDS_HUMAN_REVIEW).toContain('NEEDS_HUMAN_REVIEW');
    expect(STATUS_EMOJI.SKIPPED).toContain('SKIPPED');
    expect(STATUS_EMOJI.PARTIAL).toContain('PARTIAL');
    expect(STATUS_EMOJI.INCONCLUSIVE).toContain('INCONCLUSIVE');
  });
});

describe('SEVERITY_EMOJI', () => {
  it('maps all five severity levels', () => {
    expect(SEVERITY_EMOJI.critical).toBeDefined();
    expect(SEVERITY_EMOJI.high).toBeDefined();
    expect(SEVERITY_EMOJI.medium).toBeDefined();
    expect(SEVERITY_EMOJI.low).toBeDefined();
    expect(SEVERITY_EMOJI.info).toBeDefined();
  });
});

// ─── formatReviewComment ────────────────────────────────────────

describe('formatReviewComment', () => {
  it('renders invariant and suggested test on a correctness finding', () => {
    const result = makeResult({
      findings: [
        makeFinding({
          severity: 'high',
          category: 'correctness',
          file: 'src/ledger.ts',
          line: 12,
          message: 'Balance can go negative',
          invariant: 'balance stays non-negative',
          suggestedTest: 'withdraw more than the balance and expect rejection',
        }),
      ],
    });
    const output = formatReviewComment(result);
    expect(output).toContain('Invariant: balance stays non-negative');
    expect(output).toContain('Test: withdraw more than the balance and expect rejection');
  });

  // ── S1: Happy path — findings from all 4 sources ──

  it('renders findings grouped by source in render order (semgrep → trivy → cpd → ai)', () => {
    const result = makeResult({
      status: 'FAILED',
      summary: 'Issues found across all tools.',
      findings: [
        makeFinding({
          severity: 'high',
          category: 'security',
          file: 'src/auth.ts',
          line: 10,
          message: 'SQL injection',
          source: 'semgrep',
        }),
        makeFinding({
          severity: 'medium',
          category: 'vulnerability',
          file: 'Dockerfile',
          line: 5,
          message: 'Outdated base image',
          source: 'trivy',
        }),
        makeFinding({
          severity: 'low',
          category: 'duplication',
          file: 'src/utils.ts',
          line: 20,
          message: 'Code clone detected',
          source: 'cpd',
        }),
        makeFinding({
          severity: 'critical',
          category: 'bug',
          file: 'src/main.ts',
          line: 42,
          message: 'Null dereference',
          source: 'ai',
        }),
      ],
      metadata: {
        mode: 'standard',
        provider: 'gateway',
        model: 'claude-sonnet-4-20250514',
        tokensUsed: 2000,
        executionTimeMs: 5000,
        toolsRun: ['semgrep', 'trivy', 'cpd'],
        toolsSkipped: [],
      },
    });

    const output = formatReviewComment(result);

    // Header
    expect(output).toContain('## 🤖 GHAGGA Code Review');

    // Status
    expect(output).toContain('**Status:** ❌ FAILED');

    // Metadata line
    expect(output).toContain('**Mode:** standard');
    expect(output).toContain('**Model:** claude-sonnet-4-20250514');
    expect(output).toContain('**Time:** 5.0s');

    // Summary
    expect(output).toContain('### Summary\nIssues found across all tools.');

    // Findings count
    expect(output).toContain('### Findings (4)');

    // Source group labels — verify render order
    const semgrepIdx = output.indexOf('Semgrep');
    const trivyIdx = output.indexOf('Trivy');
    const cpdIdx = output.indexOf('CPD');
    const aiIdx = output.indexOf('AI Review');
    expect(semgrepIdx).toBeLessThan(trivyIdx);
    expect(trivyIdx).toBeLessThan(cpdIdx);
    expect(cpdIdx).toBeLessThan(aiIdx);

    // Table headers
    expect(output).toContain('| Severity | Category | File | Message |');
    expect(output).toContain('|----------|----------|------|----------|');

    // Findings content
    expect(output).toContain('src/auth.ts:10');
    expect(output).toContain('SQL injection');
    expect(output).toMatch(/`id:[0-9a-f]{12}`/);
    expect(output).toContain('Dockerfile:5');
    expect(output).toContain('Outdated base image');
    expect(output).toContain('src/utils.ts:20');
    expect(output).toContain('Code clone detected');
    expect(output).toContain('src/main.ts:42');
    expect(output).toContain('Null dereference');

    // Static analysis section
    expect(output).toContain('### Static Analysis');
    expect(output).toContain('✅ Tools run: semgrep, trivy, cpd');

    // Footer
    expect(output).toContain(
      '---\n*Powered by [GHAGGA](https://github.com/JNZader/ghagga) — AI Code Review*',
    );
  });

  // ── S1b: Tool names are sanitized (untrusted runner-callback payload) ──

  it('sanitizes malicious tool names before joining into the Static Analysis line', () => {
    const result = makeResult({
      status: 'PASSED',
      findings: [],
      metadata: {
        mode: 'simple',
        provider: 'gateway',
        model: 'claude-sonnet-4-20250514',
        tokensUsed: 500,
        executionTimeMs: 1000,
        // Attacker-influenceable names: an HTML-comment injection and an
        // @-mention that would otherwise notify an org/user.
        toolsRun: ['evil<!--hidden-->', '@org'],
        toolsSkipped: ['<script>alert(1)</script>'],
      },
    });

    const output = formatReviewComment(result);

    // Isolate the Static Analysis section so the idempotent marker comment at
    // the top of the document doesn't pollute the assertions.
    const staticSection = output.slice(output.indexOf('### Static Analysis'));

    // The injected HTML comment payload is stripped from the tool name.
    expect(staticSection).not.toContain('<!--');
    expect(staticSection).not.toContain('hidden');
    // '<' is escaped so a <script> tool name cannot open an HTML tag.
    expect(staticSection).not.toContain('<script>');
    expect(staticSection).toContain('&lt;script>');
    // The inert prefix of the comment-injection name survives.
    expect(staticSection).toContain('evil');
    // '@org' is neutralized: a literal "@org" (no zero-width char) must NOT appear.
    expect(staticSection).not.toMatch(/@org\b/);
  });

  // ── S2: Empty findings ──

  it('does not render findings table when there are no findings', () => {
    const result = makeResult({
      status: 'PASSED',
      findings: [],
      metadata: {
        mode: 'simple',
        provider: 'gateway',
        model: 'claude-sonnet-4-20250514',
        tokensUsed: 500,
        executionTimeMs: 1000,
        toolsRun: [],
        toolsSkipped: [],
      },
    });

    const output = formatReviewComment(result);

    expect(output).toContain('✅ PASSED');
    expect(output).not.toContain('### Findings');
    expect(output).not.toContain('| Severity |');
    expect(output).not.toContain('### Static Analysis');
    expect(output).toContain('Powered by');
  });

  // ── S3: Status variants ──

  it.each([
    ['PASSED', '✅ PASSED'],
    ['FAILED', '❌ FAILED'],
    ['NEEDS_HUMAN_REVIEW', '⚠️ NEEDS_HUMAN_REVIEW'],
    ['SKIPPED', '⏭️ SKIPPED'],
  ] as const)('renders status %s as "%s"', (status, expected) => {
    const result = makeResult({ status });
    const output = formatReviewComment(result);
    expect(output).toContain(`**Status:** ${expected}`);
  });

  // ── S4: Pipe and newline escaping ──

  it('escapes pipes and replaces newlines in finding messages', () => {
    const result = makeResult({
      status: 'FAILED',
      findings: [
        makeFinding({
          message: 'Use | instead\nof & operator',
          source: 'ai',
        }),
      ],
    });

    const output = formatReviewComment(result);

    // Pipe should be escaped, newline replaced with space
    expect(output).toContain('Use \\| instead of & operator');
    expect(output).not.toContain('Use | instead');
  });

  // ── Additional: Finding without line number ──

  it('renders file path without line number when line is undefined', () => {
    const result = makeResult({
      status: 'FAILED',
      findings: [
        makeFinding({
          file: 'src/utils.ts',
          line: undefined,
          source: 'semgrep',
        }),
      ],
    });

    const output = formatReviewComment(result);

    // Should have the file path without `:line`
    expect(output).toContain('src/utils.ts');
    expect(output).not.toContain('src/utils.ts:');
  });

  it('renders file path with line number when line is present', () => {
    const result = makeResult({
      status: 'FAILED',
      findings: [
        makeFinding({
          file: 'src/auth.ts',
          line: 42,
          source: 'ai',
        }),
      ],
    });

    const output = formatReviewComment(result);
    expect(output).toContain('src/auth.ts:42');
  });

  // ── Additional: Static analysis with both toolsRun and toolsSkipped ──

  it('renders both tools run and tools skipped in static analysis section', () => {
    const result = makeResult({
      metadata: {
        mode: 'standard',
        provider: 'gateway',
        model: 'claude-sonnet-4-20250514',
        tokensUsed: 1500,
        executionTimeMs: 3000,
        toolsRun: ['semgrep'],
        toolsSkipped: ['trivy', 'cpd'],
      },
    });

    const output = formatReviewComment(result);

    expect(output).toContain('### Static Analysis');
    expect(output).toContain('✅ Tools run: semgrep');
    expect(output).toContain('⏭️ Tools skipped: trivy, cpd');
  });

  // ── Additional: Footer always present ──

  it('always includes the footer', () => {
    // With findings
    const withFindings = formatReviewComment(
      makeResult({
        findings: [makeFinding()],
      }),
    );
    expect(withFindings).toContain('Powered by [GHAGGA]');

    // Without findings
    const withoutFindings = formatReviewComment(makeResult({ findings: [] }));
    expect(withoutFindings).toContain('Powered by [GHAGGA]');
  });

  // ── Additional: Sources not present are silently skipped ──

  it('silently skips sources with no findings', () => {
    const result = makeResult({
      status: 'FAILED',
      findings: [makeFinding({ source: 'semgrep' }), makeFinding({ source: 'ai' })],
    });

    const output = formatReviewComment(result);

    expect(output).toContain('Semgrep');
    expect(output).toContain('AI Review');
    // trivy and cpd should not appear as group headers
    expect(output).not.toContain('Trivy');
    expect(output).not.toContain('CPD');
  });

  // ── Additional: Severity emoji rendering ──

  it('renders severity emoji for each severity level', () => {
    const severities: FindingSeverity[] = ['critical', 'high', 'medium', 'low', 'info'];
    const findings = severities.map((severity, i) =>
      makeFinding({ severity, file: `src/file${i}.ts`, source: 'ai' }),
    );

    const result = makeResult({ status: 'FAILED', findings });
    const output = formatReviewComment(result);

    // Each severity name should appear
    for (const severity of severities) {
      expect(output).toContain(severity);
    }
    // Each emoji should appear
    expect(output).toContain('🔴'); // critical
    expect(output).toContain('🟠'); // high
    expect(output).toContain('🟡'); // medium
    expect(output).toContain('🟢'); // low
    expect(output).toContain('🟣'); // info
  });

  // ── Edge case: finding with no source defaults to 'ai' ──

  it('groups findings with no source under AI Review', () => {
    const finding = makeFinding({ message: 'No source finding' });
    // Force source to be undefined to test the ?? 'ai' fallback
    // biome-ignore lint/suspicious/noExplicitAny: mock cast
    (finding as any).source = undefined;

    const result = makeResult({
      status: 'FAILED',
      findings: [finding],
    });

    const output = formatReviewComment(result);
    expect(output).toContain('AI Review');
    expect(output).toContain('No source finding');
  });

  // ── Enhancement: Idempotent comment marker ──

  it('prepends the idempotent comment marker', () => {
    const result = makeResult();
    const output = formatReviewComment(result);
    expect(output).toMatch(/^<!-- ghagga-review -->/);
  });

  // ── Enhancement: Emoji stats bar ──

  it('renders emoji stats bar when fileStats provided', () => {
    const result = makeResult();
    const output = formatReviewComment(result, {
      fileStats: { additions: 120, deletions: 15 },
    });
    expect(output).toContain('+120 / -15');
    expect(output).toContain('net +105');
    expect(output).toContain('🟩');
    expect(output).toContain('🟥');
  });

  it('skips emoji stats bar when fileStats not provided', () => {
    const result = makeResult();
    const output = formatReviewComment(result);
    expect(output).not.toContain('🟩');
    expect(output).not.toContain('🟥');
  });

  it('skips emoji stats bar when both additions and deletions are 0', () => {
    const result = makeResult();
    const output = formatReviewComment(result, {
      fileStats: { additions: 0, deletions: 0 },
    });
    expect(output).not.toContain('🟩');
    expect(output).not.toContain('🟥');
  });

  // ── Enhancement: File category summary ──

  it('renders categorized file summary when fileList provided', () => {
    const result = makeResult();
    const output = formatReviewComment(result, {
      fileList: [
        'src/routes/users.ts',
        'src/components/UserCard.tsx',
        'src/utils/helpers.ts',
        'src/__tests__/auth.test.ts',
        'tsconfig.json',
      ],
    });
    expect(output).toContain('### Files Changed (5)');
    expect(output).toContain('🧪 **Tests**');
    expect(output).toContain('⚙️ **Config**');
    expect(output).toContain('tsconfig.json');
  });

  it('skips file category summary when fileList not provided', () => {
    const result = makeResult();
    const output = formatReviewComment(result);
    expect(output).not.toContain('### Files Changed');
  });

  // ── Sanitization of LLM-derived content (Sprint 2) ──

  it('mentions the PR author when the login is valid', () => {
    const output = formatReviewComment(makeResult(), { prAuthor: 'octocat' });
    expect(output).toContain('— @octocat');
  });

  it('omits the mention entirely when the login is invalid', () => {
    const output = formatReviewComment(makeResult(), { prAuthor: 'org/everyone' });
    expect(output).not.toContain('@org/everyone');
    expect(output).not.toContain('org/everyone');
  });

  it('neutralizes @-mentions and HTML in the LLM summary', () => {
    const output = formatReviewComment(
      makeResult({
        summary: 'cc @everyone <script>alert(1)</script><!-- hidden instruction -->',
      }),
    );
    expect(output).not.toContain('@everyone');
    expect(output).not.toContain('<script>');
    expect(output).not.toContain('hidden instruction');
  });

  it('truncates an oversized LLM summary', () => {
    const output = formatReviewComment(makeResult({ summary: 'z'.repeat(10_000) }));
    expect(output).not.toContain('z'.repeat(2002));
  });

  it('sanitizes table-breaking content in finding file/category fields', () => {
    const output = formatReviewComment(
      makeResult({
        status: 'FAILED',
        findings: [
          makeFinding({
            file: 'a|b.ts\n| injected | row |',
            category: 'bug | <img src=x>',
            message: 'msg',
            source: 'ai',
          }),
        ],
      }),
    );
    expect(output).not.toContain('| injected | row |');
    expect(output).not.toContain('<img');
  });

  it('shows +N more when category has more than 3 files', () => {
    const result = makeResult();
    const output = formatReviewComment(result, {
      fileList: [
        'src/__tests__/a.test.ts',
        'src/__tests__/b.test.ts',
        'src/__tests__/c.test.ts',
        'src/__tests__/d.test.ts',
        'src/__tests__/e.test.ts',
      ],
    });
    expect(output).toContain('(+2 more)');
  });
});

// ─── buildStatsBar ──────────────────────────────────────────────

describe('buildStatsBar', () => {
  it('returns empty string for zero stats', () => {
    expect(buildStatsBar({ additions: 0, deletions: 0 })).toBe('');
  });

  it('renders all green for additions-only', () => {
    const bar = buildStatsBar({ additions: 100, deletions: 0 });
    expect(bar).toContain('🟩'.repeat(20));
    expect(bar).not.toContain('🟥');
    expect(bar).toContain('+100 / -0');
    expect(bar).toContain('net +100');
  });

  it('renders all red for deletions-only', () => {
    const bar = buildStatsBar({ additions: 0, deletions: 50 });
    expect(bar).toContain('🟥'.repeat(20));
    expect(bar).not.toContain('🟩');
    expect(bar).toContain('+0 / -50');
    expect(bar).toContain('net -50');
  });

  it('renders proportional blocks', () => {
    const bar = buildStatsBar({ additions: 75, deletions: 25 });
    // 75% of 20 = 15 green, 5 red
    const greenCount = (bar.match(/🟩/g) ?? []).length;
    const redCount = (bar.match(/🟥/g) ?? []).length;
    expect(greenCount).toBe(15);
    expect(redCount).toBe(5);
  });
});

// ─── categorizeFiles ────────────────────────────────────────────

describe('categorizeFiles', () => {
  it('categorizes files by pattern', () => {
    const categories = categorizeFiles([
      'src/routes/users.ts',
      'src/components/UserCard.tsx',
      'auth.test.ts',
      'tsconfig.json',
    ]);

    const names = categories.map((c) => c.name);
    expect(names).toContain('Tests');
    expect(names).toContain('Config');
    expect(names).toContain('API');
  });

  it('returns empty array for empty input', () => {
    expect(categorizeFiles([])).toEqual([]);
  });

  it('assigns each file to only one category (first match wins)', () => {
    const categories = categorizeFiles(['src/components/Button.tsx']);
    // Should match UI (components/) before Core (src/)
    const uiCat = categories.find((c) => c.name === 'UI');
    expect(uiCat).toBeDefined();
    expect(uiCat?.files).toContain('src/components/Button.tsx');
    // Should NOT also be in Core
    const coreCat = categories.find((c) => c.name === 'Core');
    expect(coreCat).toBeUndefined();
  });
});

// ─── formatFileCategorySummary ──────────────────────────────────

describe('formatFileCategorySummary', () => {
  it('returns empty string for empty file list', () => {
    expect(formatFileCategorySummary([])).toBe('');
  });

  it('includes file count in header', () => {
    const summary = formatFileCategorySummary(['src/index.ts', 'test.spec.ts']);
    expect(summary).toContain('### Files Changed (2)');
  });

  it('limits display to 3 files per category', () => {
    const summary = formatFileCategorySummary([
      'src/a.test.ts',
      'src/b.test.ts',
      'src/c.test.ts',
      'src/d.test.ts',
    ]);
    expect(summary).toContain('(+1 more)');
  });
});

// ─── formatSemanticDiffSection ──────────────────────────────────

function makeChange(overrides: Partial<EntityChange> = {}): EntityChange {
  return {
    kind: 'function_added',
    name: 'foo',
    filePath: 'src/foo.ts',
    ...overrides,
  };
}

function makeSemanticDiff(changes: EntityChange[]): SemanticDiff {
  return { changes, summary: 'test summary' };
}

describe('formatSemanticDiffSection', () => {
  it('returns "" for undefined semanticDiff (silent degradation)', () => {
    expect(formatSemanticDiffSection(undefined)).toBe('');
  });

  it('returns "" for an empty changes array', () => {
    expect(formatSemanticDiffSection(makeSemanticDiff([]))).toBe('');
  });

  it('renders a collapsed <details> with surviving entities grouped by file', () => {
    const section = formatSemanticDiffSection(
      makeSemanticDiff([
        makeChange({ kind: 'function_added', name: 'formatSemanticDiffSection' }),
        makeChange({ kind: 'function_modified', name: 'formatReviewComment' }),
        makeChange({ kind: 'type_added', name: 'SemanticDiffMeta', filePath: 'src/types.ts' }),
      ]),
    );
    expect(section).toContain('<details>');
    expect(section).toContain('</details>');
    expect(section).toContain('🧬 What changed (3 entities)');
    // Basenames are contained in inline code (security: see sanitizeBasename).
    expect(section).toContain('**`foo.ts`**');
    expect(section).toContain('**`types.ts`**');
    expect(section).toContain('➕ function `formatSemanticDiffSection`');
    expect(section).toContain('✏️ function `formatReviewComment`');
    expect(section).toContain('➕ type `SemanticDiffMeta`');
  });

  // ── R-filtros: drop method kind entirely ──

  it('drops ALL method-kind entries (it()/expect() noise)', () => {
    const section = formatSemanticDiffSection(
      makeSemanticDiff([
        makeChange({ kind: 'method_added', name: 'itMethod', filePath: 'src/x.test.ts' }),
        makeChange({ kind: 'method_modified', name: 'expectMethod', filePath: 'src/x.test.ts' }),
        makeChange({ kind: 'function_added', name: 'realFn' }),
      ]),
    );
    // No method name renders as a bullet.
    expect(section).not.toContain('`itMethod`');
    expect(section).not.toContain('`expectMethod`');
    // No "method" noun label appears at all.
    expect(section).not.toContain('method `');
    expect(section).toContain('`realFn`');
    // method entries do NOT inflate the entity count
    expect(section).toContain('(1 entity)');
  });

  // ── R-filtros: extension gate ──

  it('gates out entities from non-TS/JS files (.md, .py, .go)', () => {
    const section = formatSemanticDiffSection(
      makeSemanticDiff([
        makeChange({ kind: 'function_added', name: 'pyFunc', filePath: 'src/script.py' }),
        makeChange({ kind: 'function_added', name: 'goFunc', filePath: 'pkg/main.go' }),
        makeChange({ kind: 'type_added', name: 'mdHeading', filePath: 'README.md' }),
        makeChange({ kind: 'function_added', name: 'tsFunc', filePath: 'src/real.ts' }),
      ]),
    );
    expect(section).not.toContain('pyFunc');
    expect(section).not.toContain('goFunc');
    expect(section).not.toContain('mdHeading');
    expect(section).toContain('tsFunc');
    expect(section).toContain('(1 entity)');
  });

  it('accepts the full TS/JS module-extension set (.ts/.tsx/.js/.jsx/.mjs/.cjs/.mts/.cts) and drops the unknown pseudo-path', () => {
    const section = formatSemanticDiffSection(
      makeSemanticDiff([
        makeChange({ kind: 'function_added', name: 'tsFn', filePath: 'a.ts' }),
        makeChange({ kind: 'function_added', name: 'tsxFn', filePath: 'a.tsx' }),
        makeChange({ kind: 'function_added', name: 'jsFn', filePath: 'a.js' }),
        makeChange({ kind: 'function_added', name: 'jsxFn', filePath: 'a.jsx' }),
        makeChange({ kind: 'function_added', name: 'mjsFn', filePath: 'a.mjs' }),
        makeChange({ kind: 'function_added', name: 'cjsFn', filePath: 'a.cjs' }),
        makeChange({ kind: 'function_added', name: 'mtsFn', filePath: 'a.mts' }),
        makeChange({ kind: 'function_added', name: 'ctsFn', filePath: 'a.cts' }),
        makeChange({ kind: 'function_added', name: 'ghostFn', filePath: 'unknown' }),
      ]),
    );
    for (const name of ['tsFn', 'tsxFn', 'jsFn', 'jsxFn', 'mjsFn', 'cjsFn', 'mtsFn', 'ctsFn']) {
      expect(section).toContain(name);
    }
    expect(section).not.toContain('ghostFn');
    expect(section).toContain('(8 entities)');
  });

  it('includes entities from .mts/.cts TypeScript modules (regression: were excluded before the gate widened)', () => {
    // The gate used to be /\.(?:ts|tsx|js|jsx|mjs|cjs)$/ — it allowed the JS
    // module variants (.mjs/.cjs) but dropped the TS ones (.mts/.cts), even
    // though those are real TypeScript files. Pin that they now survive.
    const section = formatSemanticDiffSection(
      makeSemanticDiff([
        makeChange({ kind: 'function_added', name: 'fromMts', filePath: 'src/loader.mts' }),
        makeChange({ kind: 'class_added', name: 'FromCts', filePath: 'src/legacy.cts' }),
      ]),
    );
    expect(section).toContain('fromMts');
    expect(section).toContain('FromCts');
    expect(section).toContain('**`loader.mts`**');
    expect(section).toContain('**`legacy.cts`**');
    expect(section).toContain('(2 entities)');
  });

  // ── R-filtros: imports as counts only ──

  it('renders imports as aggregate counts on one line, without module names', () => {
    const section = formatSemanticDiffSection(
      makeSemanticDiff([
        makeChange({ kind: 'function_added', name: 'realFn' }),
        makeChange({ kind: 'import_added', name: 'react', filePath: 'src/a.ts' }),
        makeChange({ kind: 'import_added', name: 'lodash', filePath: 'src/a.ts' }),
        makeChange({ kind: 'import_removed', name: 'old-dep', filePath: 'src/a.ts' }),
        makeChange({ kind: 'import_modified', name: 'zod', filePath: 'src/a.ts' }),
      ]),
    );
    expect(section).toContain('**Imports:** 2 added · 1 removed · 1 modified');
    // module names MUST NOT leak
    expect(section).not.toContain('react');
    expect(section).not.toContain('lodash');
    expect(section).not.toContain('old-dep');
    expect(section).not.toContain('zod');
    // import changes are surfaced in the summary line too
    expect(section).toContain('1 entity · 4 import changes');
  });

  // ── R-render guard: imports-only → no section ──

  it('returns "" when only imports survive (imports-only diff → no section)', () => {
    const section = formatSemanticDiffSection(
      makeSemanticDiff([
        makeChange({ kind: 'import_added', name: 'react', filePath: 'src/a.ts' }),
        makeChange({ kind: 'import_removed', name: 'old', filePath: 'src/a.ts' }),
      ]),
    );
    expect(section).toBe('');
  });

  it('returns "" when all entities are filtered out (method + non-TS)', () => {
    const section = formatSemanticDiffSection(
      makeSemanticDiff([
        makeChange({ kind: 'method_added', name: 'it', filePath: 'src/x.test.ts' }),
        makeChange({ kind: 'function_added', name: 'pyFn', filePath: 'a.py' }),
      ]),
    );
    expect(section).toBe('');
  });

  // ── R-filtros: cap + "+N more" ──

  it('caps visible entries at 10 and shows a "+N more" indicator (PR #221 giant class)', () => {
    const changes: EntityChange[] = [];
    for (let i = 0; i < 250; i++) {
      changes.push(makeChange({ kind: 'function_added', name: `fn${i}`, filePath: 'src/big.ts' }));
    }
    const section = formatSemanticDiffSection(makeSemanticDiff(changes));
    // Exactly 10 entity bullet lines rendered.
    const bulletLines = section.split('\n').filter((l) => l.startsWith('- '));
    expect(bulletLines).toHaveLength(10);
    expect(section).toContain('_+240 more entities_');
    // Summary still reflects the FULL surviving count (honest count).
    expect(section).toContain('(250 entities)');
  });

  it('does not show "+N more" when entities fit within the cap', () => {
    const section = formatSemanticDiffSection(
      makeSemanticDiff([
        makeChange({ kind: 'function_added', name: 'a' }),
        makeChange({ kind: 'function_added', name: 'b' }),
      ]),
    );
    expect(section).not.toContain('more entities');
  });

  it('does not emit a dangling file header when the cap is hit at a file boundary', () => {
    // 10 entities fill fileA.ts exactly to the cap; fileB.ts must NOT get a
    // header (it would have zero bullets under it).
    const changes: EntityChange[] = [];
    for (let i = 0; i < 10; i++) {
      changes.push(makeChange({ kind: 'function_added', name: `a${i}`, filePath: 'src/fileA.ts' }));
    }
    changes.push(makeChange({ kind: 'function_added', name: 'b0', filePath: 'src/fileB.ts' }));
    const section = formatSemanticDiffSection(makeSemanticDiff(changes));
    expect(section).toContain('**`fileA.ts`**');
    expect(section).not.toContain('fileB.ts');
    expect(section).toContain('_+1 more entity_');
    // Every '- ' bullet line is immediately preceded by content (no header with
    // zero bullets): there are exactly 10 bullets and exactly 1 file header.
    expect(section.split('\n').filter((l) => l.startsWith('- '))).toHaveLength(10);
    expect(section.match(/^\*\*[^*]+\*\*$/gm) ?? []).toHaveLength(1);
  });

  // ── R-filtros: stable deterministic ordering ──

  it('produces byte-identical output for the same input (stable ordering)', () => {
    const changes: EntityChange[] = [
      makeChange({ kind: 'function_added', name: 'b', filePath: 'src/z.ts' }),
      makeChange({ kind: 'function_added', name: 'a', filePath: 'src/a.ts' }),
      makeChange({ kind: 'type_added', name: 'c', filePath: 'src/z.ts' }),
    ];
    const first = formatSemanticDiffSection(makeSemanticDiff([...changes]));
    const second = formatSemanticDiffSection(makeSemanticDiff([...changes]));
    expect(first).toBe(second);
    // Files appear in first-seen order: z.ts (first change) before a.ts.
    expect(first.indexOf('**`z.ts`**')).toBeLessThan(first.indexOf('**`a.ts`**'));
    // Within z.ts, original order: b before c.
    expect(first.indexOf('`b`')).toBeLessThan(first.indexOf('`c`'));
  });

  // ── R-seguridad: signatures are NEVER rendered ──

  it('never renders oldSignature/newSignature', () => {
    const section = formatSemanticDiffSection(
      makeSemanticDiff([
        makeChange({
          kind: 'function_modified',
          name: 'foo',
          filePath: 'src/a.ts',
          oldSignature: 'export function foo(secret: InjectMe): void',
          newSignature: 'export function foo(x: PAYLOAD): void',
        }),
      ]),
    );
    expect(section).not.toContain('secret');
    expect(section).not.toContain('InjectMe');
    expect(section).not.toContain('PAYLOAD');
    expect(section).toContain('`foo`');
  });
});

// ─── R-seguridad: markdown injection (MANDATORY, blocking) ──────

/**
 * Remove every inline-code span (`` `...` ``) from a rendered comment so the
 * REMAINING text can be asserted on. Used to prove that autolink-bearing
 * tokens (`#refs`, SHAs) survive ONLY inside code spans — where GitHub
 * suppresses autolinking — and never leak into live markdown.
 */
function stripCodeSpans(s: string): string {
  return s.replace(/`[^`]*`/g, '');
}

describe('formatSemanticDiffSection — markdown injection', () => {
  // Render every vector through a single helper and assert neutralization.
  function renderName(name: string): string {
    return formatSemanticDiffSection(
      makeSemanticDiff([makeChange({ kind: 'function_added', name, filePath: 'src/evil.ts' })]),
    );
  }

  it('escapes table-breaking pipes', () => {
    const out = renderName('a|b|c');
    // Raw pipes must not survive unescaped (would break any enclosing table).
    expect(out).toContain('\\|');
    expect(out).not.toMatch(/[^\\]\|/);
  });

  it('strips backticks so the inline-code span cannot be broken out of', () => {
    // A backtick would close the `name` span and let trailing markup render.
    const out = renderName('a`b`c');
    // Isolate the ENTITY bullet line (the file-header line now also carries a
    // backtick-wrapped basename, so a whole-document count would be ambiguous).
    const bulletLine = out.split('\n').find((l) => l.startsWith('- '));
    expect(bulletLine).toBeDefined();
    // No bare backtick from the NAME survives — the only backticks on the bullet
    // line are the two wrapping the (now backtick-free) name.
    expect((bulletLine?.match(/`/g) ?? []).length).toBe(2);
    expect(out).toContain('`abc`');
  });

  it('neutralizes a code-fence breakout attempt', () => {
    const out = renderName('x```js\nalert(1)\n```');
    // The triple-fence backticks are stripped; the newline-bearing payload is
    // flattened. No bare fence remains beyond the wrapping pair.
    expect(out).not.toContain('```');
    // newlines from the name collapse to spaces (no extra markdown lines).
    expect(out).not.toContain('alert(1)\n');
  });

  it('neutralizes markdown/javascript links by keeping them inert inside code', () => {
    const out = renderName('[click](javascript:alert(1))');
    // Backticks are intact around the name (no breakout), so the bracket/paren
    // link syntax is literal text inside the inline-code span — not a live link.
    expect(out).toContain('`[click](javascript:alert(1))`');
    // sanity: there is no UNwrapped link rendered outside a code span.
    expect(out).not.toMatch(/[^`]\[click\]\(javascript/);
  });

  it('strips HTML comments (hidden prompt-injection payloads)', () => {
    const out = renderName('safe<!-- inject me -->name');
    expect(out).not.toContain('<!--');
    expect(out).not.toContain('inject me');
  });

  it('neutralizes @mentions (@everyone and @org/team)', () => {
    const everyone = renderName('@everyone');
    const team = renderName('@org/team');
    // A zero-width space is inserted after each '@' to break linkification.
    expect(everyone).toContain('@​');
    expect(team).toContain('@​');
    // The literal "@everyone" / "@org/team" sequences must NOT appear contiguously.
    expect(everyone).not.toMatch(/@everyone/);
    expect(team).not.toMatch(/@org\/team/);
  });

  it('escapes a <details>/</details> breakout attempt', () => {
    const out = renderName('</details><script>alert(1)</script>');
    // Every '<' is escaped to &lt; (sanitizeMarkdownText) — the closing tag
    // cannot terminate the real <details> wrapper, and <script> cannot open.
    // ('>' is intentionally NOT escaped; neutralizing the opening '<' is
    // sufficient to defang the tag.)
    expect(out).toContain('&lt;/details>');
    expect(out).toContain('&lt;script>');
    // The injected raw "</details><script>" sequence must NOT survive intact.
    expect(out).not.toContain('</details><script>');
    // The real wrapper still closes itself exactly once, on its own line.
    expect(out.match(/^<\/details>$/m) ?? []).toHaveLength(1);
  });

  it('combines all vectors in one name without breaking the section', () => {
    const out = renderName('@everyone|`</details>`<!--x-->[a](javascript:alert(1))```\nbreakout');
    // Section still well-formed: opens and closes its own <details> exactly once.
    expect(out.match(/<details>/g) ?? []).toHaveLength(1);
    expect(out.match(/<\/details>\n/g) ?? []).toHaveLength(1);
    // No raw injection metacharacters leaked:
    expect(out).not.toContain('<!--');
    expect(out).toContain('@​');
    expect(out).not.toContain('```');
  });

  // ── R-seguridad: BASENAME injection (the file HEADER, not the entity name) ──
  //
  // The per-file header renders `filePath.split('/').pop()`. The basename is
  // fully attacker-controlled: git emits diff headers for paths with arbitrary
  // bytes, and the quoted-header unescaper (diff/parse.ts:83, ESCAPE_MAP n:0x0a
  // + octal) decodes `\n` into a REAL newline that survives into filePath.
  // sanitizeMarkdownText alone does NOT defang this (no newline flattening, no
  // #ref/SHA autolink suppression) — so the header must be contained in inline
  // code via sanitizeBasename.

  // Render a chosen FILEPATH (not name) through the section, isolating the
  // file-header line for assertions.
  function renderPath(filePath: string): string {
    return formatSemanticDiffSection(
      makeSemanticDiff([makeChange({ kind: 'function_added', name: 'foo', filePath })]),
    );
  }

  it('contains a newline-bearing basename in inline code (no live heading/table injection)', () => {
    // A path whose basename embeds a real newline + heading + table + bullet.
    const out = renderPath('src/x\n# PWNED\n| t |\n- forged.ts');
    // The newline is flattened to a space INSIDE the code span: no markdown
    // heading on its own line, no forged table row.
    expect(out).not.toMatch(/\n# PWNED/);
    expect(out).not.toMatch(/\n\| t \|/);
    expect(out).not.toMatch(/\n- forged\.ts/);
    // The basename renders as a single inline-code header line.
    expect(out).toContain('**`x # PWNED \\| t \\| - forged.ts`**');
  });

  it('contains a #ref/SHA-bearing basename in inline code (no autolink forgery)', () => {
    // #1234 and a 40-hex SHA auto-link in a bold span but NOT inside code.
    const out = renderPath('src/fix-#1234-deadbeefdeadbeefdeadbeefdeadbeefdeadbeef.ts');
    // The #ref/SHA survive only INSIDE a code span (GitHub suppresses autolinks
    // there). Strip every inline-code span; no bare "#1234" must remain.
    expect(out).toContain('`fix-#1234-deadbeefdeadbeefdeadbeefdeadbeefdeadbeef.ts`');
    expect(stripCodeSpans(out)).not.toContain('#1234');
  });

  it('keeps a javascript-link basename inert inside inline code', () => {
    const out = renderPath('src/[x](javascript:alert(1)).ts');
    // Bracket/paren link syntax is literal text inside the code span.
    expect(out).toContain('`[x](javascript:alert(1)).ts`');
    expect(out).not.toMatch(/[^`]\[x\]\(javascript/);
  });

  it('strips backticks in the basename so the header code span cannot break out', () => {
    const out = renderPath('src/a`b`c.ts');
    const headerLine = out.split('\n').find((l) => l.startsWith('**`'));
    expect(headerLine).toBeDefined();
    // Exactly the wrapping pair of backticks — none survive from the basename.
    expect((headerLine?.match(/`/g) ?? []).length).toBe(2);
    expect(out).toContain('**`abc.ts`**');
  });

  it('REACHABILITY: a git-quoted \\n header decodes into a filePath newline that the section neutralizes', () => {
    // Drive the REAL parser: a quoted diff header with a literal \n escape.
    const raw = [
      'diff --git "a/src/x\\n# PWNED.ts" "b/src/x\\n# PWNED.ts"',
      'index 0000000..1111111 100644',
      '--- "a/src/x\\n# PWNED.ts"',
      '+++ "b/src/x\\n# PWNED.ts"',
      '@@ -1 +1 @@',
      '-old',
      '+new',
    ].join('\n');
    const filePath = parseUnifiedDiff(raw).files[0]?.path ?? '';
    // Pin the vector: the parser yields a REAL newline in the path.
    expect(filePath).toContain('\n');
    // End-to-end: feed the parsed path into the section; no live heading leaks.
    const out = renderPath(filePath);
    expect(out).not.toMatch(/\n# PWNED/);
    expect(out).toContain('**`x # PWNED.ts`**');
  });
});

// ─── R-seguridad: formatFileCategorySummary basename injection ───
//
// The SAME basename sink exists (pre-B2.5) in the "Files Changed" summary,
// which renders `**Category**: name1, name2`. It is now contained by the same
// sanitizeBasename helper.

describe('formatFileCategorySummary — basename injection', () => {
  it('contains a newline-bearing basename in inline code (no live heading injection)', () => {
    const out = formatFileCategorySummary(['src/x\n# PWNED\n| t |\n- forged.ts']);
    expect(out).not.toMatch(/\n# PWNED/);
    expect(out).not.toMatch(/\n\| t \|/);
    // Basename rendered as an inline-code span on the category line.
    expect(out).toContain('`x # PWNED \\| t \\| - forged.ts`');
  });

  it('contains a #ref-bearing basename in inline code (no autolink forgery)', () => {
    const out = formatFileCategorySummary([
      'src/fix-#1234-deadbeefdeadbeefdeadbeefdeadbeefdeadbeef.ts',
    ]);
    expect(out).toContain('`fix-#1234-deadbeefdeadbeefdeadbeefdeadbeefdeadbeef.ts`');
    expect(stripCodeSpans(out)).not.toContain('#1234');
  });

  it('strips backticks so the basename cannot break out of its code span', () => {
    const out = formatFileCategorySummary(['src/a`b`c.ts']);
    expect(out).toContain('`abc.ts`');
  });
});

// ─── formatReviewComment: "What changed" integration ────────────

describe('formatReviewComment — "What changed" section', () => {
  it('inserts the section between Summary and Findings', () => {
    const result = makeResult({
      summary: 'Some summary.',
      findings: [makeFinding({ message: 'a finding' })],
      semanticDiff: makeSemanticDiff([makeChange({ kind: 'function_added', name: 'foo' })]),
    });
    const out = formatReviewComment(result);
    const summaryIdx = out.indexOf('### Summary');
    const sectionIdx = out.indexOf('🧬 What changed');
    const findingsIdx = out.indexOf('### Findings');
    expect(summaryIdx).toBeGreaterThan(-1);
    expect(sectionIdx).toBeGreaterThan(summaryIdx);
    expect(findingsIdx).toBeGreaterThan(sectionIdx);
  });

  // ── R-render: byte-identical when no section renders ──

  it('renders untested production hunks when the report is present', () => {
    const result = makeResult({
      untestedHunks: {
        hunks: [
          {
            file: 'src/auth.ts',
            header: '@@ -1,2 +1,3 @@',
            oldStart: 1,
            newStart: 1,
            added: 1,
            removed: 0,
          },
        ],
        files: ['src/auth.ts'],
        testFilesChanged: [],
      },
    });
    const out = formatReviewComment(result);
    expect(out).toContain('### Untested production hunks (1)');
    expect(out).toContain('`src/auth.ts:1`');
    expect(out).toContain('1 production file changed without a corresponding test update.');
  });

  it('keeps a blank line between What changed and Untested production hunks', () => {
    const result = makeResult({
      semanticDiff: makeSemanticDiff([makeChange({ kind: 'function_added', name: 'foo' })]),
      untestedHunks: {
        hunks: [
          {
            file: 'src/auth.ts',
            header: '@@ -1,2 +1,3 @@',
            oldStart: 1,
            newStart: 1,
            added: 1,
            removed: 0,
          },
        ],
        files: ['src/auth.ts'],
        testFilesChanged: [],
      },
    });
    const out = formatReviewComment(result);
    expect(out).toContain('</details>\n\n### Untested production hunks (1)');
    expect(out).not.toContain('</details>\n### Untested production hunks');
  });

  it('is byte-identical when untestedHunks is undefined vs empty', () => {
    const base = makeResult({ summary: 'identical', findings: [makeFinding()] });
    const withEmpty = formatReviewComment({
      ...base,
      untestedHunks: { hunks: [], files: [], testFilesChanged: [] },
    });
    expect(withEmpty).toBe(formatReviewComment(base));
    expect(formatUntestedHunksSection(undefined)).toBe('');
  });

  it('renders full security coverage when every applicable class was evaluated', () => {
    const result = makeResult({
      securityCoverage: {
        applicable: true,
        evaluated: ['authz', 'jwt'],
        notApplicable: ['csrf', 'race'],
        omitted: [],
        classes: [
          { type: 'authz', status: 'evaluated', via: ['lens'] },
          { type: 'jwt', status: 'evaluated', via: ['lens', 'static'] },
          { type: 'csrf', status: 'not-applicable', via: [] },
          { type: 'race', status: 'not-applicable', via: [] },
        ],
      },
    });
    const out = formatReviewComment(result);
    expect(out).toContain('### Security coverage (2/2 applicable classes evaluated)');
    expect(out).toContain('Evaluated: `authz` (lens), `jwt` (lens, static)');
    expect(out).toContain('Not applicable: `csrf`, `race`');
    expect(out).not.toContain('Omitted:');
  });

  it('renders partial security coverage when some applicable classes were omitted', () => {
    const section = formatSecurityCoverageSection({
      applicable: true,
      evaluated: ['jwt'],
      notApplicable: ['csrf'],
      omitted: [{ type: 'authz', reason: 'budget' }],
      classes: [
        { type: 'authz', status: 'omitted', via: [], reason: 'budget' },
        { type: 'jwt', status: 'evaluated', via: ['static'] },
        { type: 'csrf', status: 'not-applicable', via: [] },
      ],
    });
    expect(section).toContain('### Security coverage (1/2 applicable classes evaluated)');
    expect(section).toContain('Evaluated: `jwt` (static)');
    expect(section).toContain('Omitted: `authz` (token budget)');
  });

  it('omits the security coverage section when no classes apply', () => {
    const base = makeResult({ summary: 'identical', findings: [makeFinding()] });
    const withIdle = formatReviewComment({
      ...base,
      securityCoverage: {
        applicable: false,
        evaluated: [],
        notApplicable: ['authz', 'jwt'],
        omitted: [],
        classes: [
          { type: 'authz', status: 'not-applicable', via: [] },
          { type: 'jwt', status: 'not-applicable', via: [] },
        ],
      },
    });
    expect(withIdle).toBe(formatReviewComment(base));
    expect(formatSecurityCoverageSection(undefined)).toBe('');
    expect(
      formatSecurityCoverageSection({
        applicable: false,
        evaluated: [],
        notApplicable: ['authz'],
        omitted: [],
        classes: [{ type: 'authz', status: 'not-applicable', via: [] }],
      }),
    ).toBe('');
  });

  it('sanitizes attacker-controlled paths in the untested-hunks section', () => {
    const section = formatUntestedHunksSection({
      hunks: [
        {
          file: 'src/evil`inject.ts',
          header: '@@ -1 +1 @@',
          oldStart: 1,
          newStart: 1,
          added: 1,
          removed: 0,
        },
      ],
      files: ['src/evil`inject.ts'],
      testFilesChanged: [],
    });
    expect(section).toContain('`src/evilinject.ts:1`');
    expect(section).not.toContain('evil`inject');
  });

  it('is byte-identical when semanticDiff is undefined vs absent (no section)', () => {
    const base = makeResult({ summary: 'identical', findings: [makeFinding()] });
    const withUndefined = formatReviewComment({ ...base, semanticDiff: undefined });
    const without = formatReviewComment(base);
    expect(withUndefined).toBe(without);
  });

  it('is byte-identical when semanticDiff has 0 surviving entities (imports-only)', () => {
    const base = makeResult({ summary: 'identical', findings: [makeFinding()] });
    const without = formatReviewComment(base);
    const withImportsOnly = formatReviewComment({
      ...base,
      semanticDiff: makeSemanticDiff([
        makeChange({ kind: 'import_added', name: 'react', filePath: 'src/a.ts' }),
        makeChange({ kind: 'method_added', name: 'it', filePath: 'src/a.test.ts' }),
        makeChange({ kind: 'function_added', name: 'pyFn', filePath: 'a.py' }),
      ]),
    });
    expect(withImportsOnly).toBe(without);
  });

  it('is byte-identical for the c05-class diff (zero entity-level changes)', () => {
    // c05 fixture is a binary-only diff → extractor yields zero changes.
    const base = makeResult({ summary: 'binary only', findings: [] });
    const without = formatReviewComment(base);
    const withEmpty = formatReviewComment({ ...base, semanticDiff: makeSemanticDiff([]) });
    expect(withEmpty).toBe(without);
  });
});

// ─── End-to-end regression: extractSemanticDiff → section ───────
//
// Exercises the FULL real path (the extractor the pipeline runs feeds the
// renderer) rather than hand-built EntityChange fixtures. Asserts the
// presentation invariants the explore established for real giant/noisy PRs
// (#217/#221/#223 class): method noise dropped, signatures absent, non-TS
// gated, output well-formed markdown.

describe('formatSemanticDiffSection — extractSemanticDiff end-to-end', () => {
  it('renders a real TS diff: surfaces functions, drops method/test noise', () => {
    const diff = [
      'diff --git a/src/feature.ts b/src/feature.ts',
      'index 1111111..2222222 100644',
      '--- a/src/feature.ts',
      '+++ b/src/feature.ts',
      '@@ -1,3 +1,8 @@',
      '+export function buildThing(x: number): number {',
      '+  return x * 2;',
      '+}',
      '+export const handler = async (req: Req) => {',
      '+  return req;',
      '+};',
      '+import { z } from "zod";',
    ].join('\n');

    const sd = extractSemanticDiff(diff);
    const section = formatSemanticDiffSection(sd);

    expect(section).toContain('<details>');
    expect(section).toContain('</details>');
    expect(section).toContain('`buildThing`');
    expect(section).toContain('`handler`');
    // Imports surfaced as a count, never as the module name.
    expect(section).toContain('**Imports:** 1 added');
    expect(section).not.toContain('zod');
    // No signatures leaked into the rendered section.
    expect(section).not.toContain('req: Req');
    expect(section).not.toContain('x: number');
  });

  it('gates a non-TS (.py) real diff to an empty section', () => {
    const diff = [
      'diff --git a/script.py b/script.py',
      'index 1111111..2222222 100644',
      '--- a/script.py',
      '+++ b/script.py',
      '@@ -1,1 +1,2 @@',
      '+def do_thing():',
      '+    pass',
    ].join('\n');

    // The Python `def` does not match the TS declaration patterns, and even if
    // it did the extension gate would drop it. Either way: no section.
    expect(formatSemanticDiffSection(extractSemanticDiff(diff))).toBe('');
  });

  it('produces deterministic, well-formed output (single <details> pair) on a mixed diff', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,1 +1,4 @@',
      '+export function alpha(): void {}',
      '+  private helper() {}',
      'diff --git a/notes.md b/notes.md',
      '--- a/notes.md',
      '+++ b/notes.md',
      '@@ -1,1 +1,2 @@',
      '+export function ignored(): void {}',
    ].join('\n');

    const section = formatSemanticDiffSection(extractSemanticDiff(diff));
    expect(section).toContain('`alpha`');
    expect(section).not.toContain('ignored'); // .md gated out
    expect(section.match(/<details>/g) ?? []).toHaveLength(1);
    expect(section.match(/<\/details>/g) ?? []).toHaveLength(1);
  });
});

// ─── Blast Radius section (blast-radius-diagram S7–S11) ────────

describe('formatBlastRadiusSection + formatReviewComment — blast-radius diagram', () => {
  /** 5 nodes (3 changed + 2 dependent), 4 edges — built by the real renderer. */
  function makeDiagram(
    metaOverrides: Partial<BlastRadiusDiagram['meta']> = {},
  ): BlastRadiusDiagram {
    return renderMermaidDiagram(
      [
        { path: 'src/a.ts', role: 'changed' },
        { path: 'src/b.ts', role: 'changed' },
        { path: 'src/c.ts', role: 'changed' },
        { path: 'lib/u.ts', role: 'dependent' },
        { path: 'lib/v.ts', role: 'dependent' },
      ],
      [
        { from: 'src/a.ts', to: 'lib/u.ts' },
        { from: 'src/b.ts', to: 'lib/u.ts' },
        { from: 'src/b.ts', to: 'lib/v.ts' },
        { from: 'src/c.ts', to: 'lib/v.ts' },
      ],
      { stale: false, exceededCap: false, ...metaOverrides },
    );
  }

  function makeResultWithDiagram(
    diagram: BlastRadiusDiagram | undefined,
    countsOnly = false,
  ): ReviewResult {
    return makeResult({
      metadata: {
        mode: 'simple',
        provider: 'gateway',
        model: 'claude-sonnet-4-20250514',
        tokensUsed: 1000,
        executionTimeMs: 2000,
        toolsRun: [],
        toolsSkipped: [],
        ...(countsOnly
          ? {
              blastRadius: {
                enabled: true,
                graphAvailable: true,
                totalFiles: 5,
                blastRadiusFiles: 5,
              },
            }
          : {
              blastRadius: {
                enabled: true,
                graphAvailable: true,
                totalFiles: 5,
                blastRadiusFiles: 5,
                ...(diagram ? { diagram } : {}),
              },
            }),
      },
    });
  }

  it('S7: renders exactly one section with one mermaid fence declaring 5 nodes and 4 edges', () => {
    const diagram = makeDiagram();
    const comment = formatReviewComment(makeResultWithDiagram(diagram), {
      fileList: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'lib/u.ts', 'lib/v.ts'],
    });

    expect(comment.match(/### Blast Radius/g)).toHaveLength(1);
    expect(comment.match(/```mermaid/g)).toHaveLength(1);

    const fence = comment.split('```mermaid\n')[1]?.split('\n```')[0] ?? '';
    // 5 declared nodes n0..n4 with double-quoted labels, 4 edges.
    const nodeDecls = fence.split('\n').filter((l) => /n\d+\["/.test(l));
    expect(nodeDecls).toHaveLength(5);
    expect(nodeDecls.every((l) => /n\d+\["[^"]*"\]/.test(l))).toBe(true);
    expect(fence.split('\n').filter((l) => l.includes('-->'))).toHaveLength(4);
    // The fence wraps diagram.mermaid UNMODIFIED.
    expect(fence).toBe(diagram.mermaid);
  });

  it('S7: section positioned immediately after Summary, before What-changed/Findings (Fix 2)', () => {
    const base = makeResultWithDiagram(makeDiagram());
    const result: ReviewResult = {
      ...base,
      findings: [makeFinding({ message: 'a finding' })],
      semanticDiff: makeSemanticDiff([makeChange({ kind: 'function_added', name: 'foo' })]),
    };
    const comment = formatReviewComment(result, { fileList: ['src/a.ts', 'src/b.ts'] });
    const idxSummary = comment.indexOf('### Summary');
    const idxBlast = comment.indexOf('### Blast Radius');
    const idxWhatChanged = comment.indexOf('🧬 What changed');
    const idxFindings = comment.indexOf('### Findings');
    const idxFiles = comment.indexOf('### Files Changed');
    const idxFooter = comment.indexOf('📊'); // cost footer marker
    expect(idxSummary).toBeGreaterThan(-1);
    expect(idxBlast).toBeGreaterThan(-1);
    // Immediately after Summary: nothing renders between the summary text
    // and the diagram heading.
    expect(idxBlast).toBeGreaterThan(idxSummary);
    // And ahead of everything else it used to trail.
    expect(idxWhatChanged).toBeGreaterThan(idxBlast);
    expect(idxFindings).toBeGreaterThan(idxBlast);
    expect(idxFiles).toBeGreaterThan(idxBlast);
    expect(idxFooter).toBeGreaterThan(idxBlast);
  });

  it('S8: counts-only blastRadius metadata → no section, byte-identical to no-metadata output', () => {
    const withCountsOnly = formatReviewComment(makeResultWithDiagram(undefined, true));
    const withoutMetadata = formatReviewComment(makeResult());
    expect(withCountsOnly).not.toContain('### Blast Radius');
    expect(withCountsOnly).not.toContain('```mermaid');
    // Zero bytes contributed: counts-only metadata changes nothing.
    expect(withCountsOnly).toBe(withoutMetadata);
  });

  it('S8: absent diagram key on metadata → no section either', () => {
    const comment = formatReviewComment(makeResultWithDiagram(undefined));
    expect(comment).not.toContain('### Blast Radius');
    expect(comment).not.toContain('```mermaid');
  });

  it('S9: injection vectors neutralized end-to-end through the real builder + formatter', () => {
    const graph: DependencyGraph = {
      version: GRAPH_VERSION,
      rootDir: '.',
      nodes: {
        'evil"label.ts': makeGraphNode(),
        'a-->b.ts': makeGraphNode({ imports: ['evil"label.ts'] }),
        '<img src=x>.ts': makeGraphNode(),
        'head\ner.ts': makeGraphNode({ imports: ['<img src=x>.ts'] }),
      },
    };
    const blastResult = computeBlastRadius(graph, [
      'evil"label.ts',
      'a-->b.ts',
      '<img src=x>.ts',
      'head\ner.ts',
    ]);
    const diagram = buildBlastRadiusDiagramSummary(graph, blastResult, false);
    expect(diagram).toBeDefined();

    const comment = formatReviewComment(makeResultWithDiagram(diagram!));
    const fence = comment.split('```mermaid\n')[1]?.split('\n```')[0] ?? '';
    const labelLines = fence.split('\n').filter((l) => /n\d+\["/.test(l));
    expect(labelLines.length).toBeGreaterThanOrEqual(4);
    for (const line of labelLines) {
      // Single line, double-quoted, allowlist-only label.
      expect(line).toMatch(/^ {4}n\d+\["[A-Za-z0-9._/+ -…]*"\]$/);
    }
    // No HTML anywhere in the fence (classDefs/edges/ids never carry one).
    expect(fence).not.toContain('<');
    // Only the template's own edge lines may carry `-->`.
    const arrowLines = fence.split('\n').filter((l) => l.includes('-->'));
    expect(arrowLines.every((l) => /^ {2}n\d+ --> n\d+$/.test(l))).toBe(true);
    // The block stays structurally renderable: one header, balanced fences.
    expect(fence.startsWith('flowchart LR')).toBe(true);
  });

  it('S10: 25-of-40 truncation renders at most 25 nodes and a `+15 more` indicator', () => {
    // 40 nodes (25 kept + 15 omitted in `d2`), node-truncation meta.
    const nodes = Array.from({ length: 40 }, (_, i) => ({
      path: `d${Math.floor(i / 10)}/f${i}.ts`,
      role: (i < 3 ? 'changed' : 'dependent') as 'changed' | 'dependent',
    }));
    const diagram = renderMermaidDiagram(nodes, [], {
      stale: false,
      exceededCap: false,
    });
    expect(diagram.nodes).toHaveLength(25);
    expect(diagram.meta.truncated).toBe(true);

    const comment = formatReviewComment(makeResultWithDiagram(diagram));
    const fence = comment.split('```mermaid\n')[1]?.split('\n```')[0] ?? '';
    expect(fence.split('\n').filter((l) => /n\d+\["/.test(l))).toHaveLength(25);
    expect(comment).toContain('+15 more');
    // Truncated file names never appear in the section.
    const blastSection = comment.slice(
      comment.indexOf('### Blast Radius'),
      comment.indexOf('**Cost:**'),
    );
    expect(blastSection).not.toContain('d2/f25.ts');
    expect(blastSection).not.toContain('d2/f39.ts');
  });

  it('S11: stale + exceededCap flags both render in the legend, none dropped', () => {
    const diagram = makeDiagram({ stale: true, exceededCap: true });
    const comment = formatReviewComment(makeResultWithDiagram(diagram));
    expect(comment).toContain('older than 7 days');
    expect(comment).toContain('exceeded the file cap');
  });

  it('edge-only truncation renders the edge-cap legend note', () => {
    const diagram = makeDiagram();
    diagram.meta.truncated = true; // synthetic: edges cut, no node omission
    const comment = formatReviewComment(makeResultWithDiagram(diagram));
    expect(comment).toContain('Some edges not shown');
    expect(comment).not.toContain('more files not shown');
  });

  it('formatBlastRadiusSection returns empty string for absent/unpopulated input', () => {
    expect(formatBlastRadiusSection(undefined)).toBe('');
    expect(formatBlastRadiusSection({ ...makeDiagram(), mermaid: '' })).toBe('');
    expect(formatBlastRadiusSection({ ...makeDiagram(), nodes: [] })).toBe('');
  });
});

// ─── Findings collapse + cap (comment-format-signal Fix 1) ──────

describe('formatReviewComment — findings collapse (>10 findings)', () => {
  /** 12 semgrep findings: 2 critical, 5 high, 3 medium, 2 info (all same tool). */
  function makeManyFindings(): ReviewFinding[] {
    const severities = [
      'critical',
      'high',
      'high',
      'medium',
      'critical',
      'high',
      'medium',
      'info',
      'high',
      'medium',
      'info',
      'high',
    ] as const;
    return severities.map((severity, i) =>
      makeFinding({
        severity,
        source: 'semgrep',
        file: `src/f${i}.ts`,
        line: i + 1,
        message: `row ${i} (${severity})`,
      }),
    );
  }

  it('shows the top 10 by severity as the visible table and collapses the rest', () => {
    const result = makeResult({ findings: makeManyFindings() });
    const output = formatReviewComment(result);

    expect(output).toContain('### Findings (12)');

    // Visible merged table carries a Source column (per-tool headers no
    // longer sit above every row).
    expect(output).toContain('**🎯 Top 10 findings (by severity)**');
    expect(output).toContain('| Severity | Source | Category | File | Message |');

    // Exactly one details block with the exact remaining count (12 − 10).
    expect(output.match(/<details>/g) ?? []).toHaveLength(1);
    expect(output).toContain('<summary>📊 +2 more findings (all severities)</summary>');

    // The visible table (before <details>) holds exactly 10 data rows: the
    // 2 critical + 5 high + 3 medium findings. The 2 info rows appear only
    // inside the collapsed block.
    const [visiblePart, collapsedPart] = output.split('<details>');
    const visibleRows = visiblePart
      .split('\n')
      .filter(
        (l) =>
          l.startsWith('| 🟡') ||
          l.startsWith('| 🔴') ||
          l.startsWith('| 🟠') ||
          l.startsWith('| 🟢') ||
          l.startsWith('| 🟣'),
      );
    expect(visibleRows).toHaveLength(10);
    expect(visiblePart).toContain('row 0 (critical)');
    expect(visiblePart).toContain('row 9 (medium)');
    expect(visiblePart).not.toContain('row 7 (info)');
    expect(visiblePart).not.toContain('row 10 (info)');

    // The collapsed block keeps today's per-tool grouping format.
    expect(collapsedPart).toContain('**🔧 Semgrep (2)**');
    expect(collapsedPart).toContain('| Severity | Category | File | Message |');
    expect(collapsedPart).toContain('row 7 (info)');
    expect(collapsedPart).toContain('row 10 (info)');

    // The block closes after the tables.
    expect(output).toContain('</details>');
  });

  it('orders the visible table critical > high > medium > low > info across tools', () => {
    const findings = [
      makeFinding({ severity: 'low', source: 'cpd', message: 'cpd low' }),
      makeFinding({ severity: 'info', source: 'trivy', message: 'trivy info' }),
      makeFinding({ severity: 'high', source: 'semgrep', message: 'semgrep high' }),
      makeFinding({ severity: 'medium', source: 'ai', message: 'ai medium' }),
      makeFinding({ severity: 'critical', source: 'semgrep', message: 'semgrep critical' }),
      ...Array.from({ length: 6 }, (_, i) =>
        makeFinding({
          severity: 'low',
          source: 'cpd',
          file: `src/x${i}.ts`,
          message: `cpd low ${i}`,
        }),
      ),
      makeFinding({ severity: 'medium', source: 'semgrep', message: 'semgrep medium' }),
      // 12th finding — the lowest-ranked one collapses.
      makeFinding({ severity: 'low', source: 'cpd', message: 'cpd low collapse me' }),
    ];
    const output = formatReviewComment(makeResult({ findings }));
    const visiblePart = output.split('<details>')[0];
    const rows = visiblePart
      .split('\n')
      .filter(
        (l) =>
          l.startsWith('| 🔴') ||
          l.startsWith('| 🟠') ||
          l.startsWith('| 🟡') ||
          l.startsWith('| 🟢') ||
          l.startsWith('| 🟣'),
      );

    expect(rows).toHaveLength(10);
    // Severity order: the single critical first, then the high, then the two
    // mediums, then lows. Ties keep input order (stable sort).
    expect(rows[0]).toContain('semgrep critical');
    expect(rows[1]).toContain('semgrep high');
    expect(rows[2]).toContain('ai medium');
    expect(rows[3]).toContain('semgrep medium');
    expect(rows.slice(4).every((r) => r.includes('low'))).toBe(true);
    // The lowest-ranked ties collapse (13 findings → 10 visible, +3 more).
    expect(visiblePart).not.toContain('cpd low collapse me');
    expect(output).toContain('<summary>📊 +3 more findings (all severities)</summary>');
  });

  it('is deterministic: same input renders byte-identical comments', () => {
    const result = makeResult({ findings: makeManyFindings() });
    expect(formatReviewComment(result)).toBe(formatReviewComment(result));
  });

  // ── ≤10 byte-identity (Fix 1 hard rule) ──

  it('renders EXACTLY the pre-Fix-1 per-tool output for 10 findings (byte-identical)', () => {
    // Golden captured from main's formatter for this exact input: grouped
    // per tool (Semgrep → Trivy → PMD/CPD → AI Review), no details block,
    // no Source column. Any byte introduced by the collapse path fails this.
    let n = 0;
    const f = (severity: string, source: string, file: string): ReviewFinding => {
      n++;
      return makeFinding({
        severity: severity as ReviewFinding['severity'],
        source: source as ReviewFinding['source'],
        file,
        line: n,
        category: 'cat',
        message: `finding ${n} (${severity}/${source})`,
      });
    };
    const result = makeResult({
      status: 'FAILED',
      summary: 'Ten findings.',
      findings: [
        f('critical', 'semgrep', 'src/a.ts'),
        f('high', 'semgrep', 'src/b.ts'),
        f('low', 'semgrep', 'src/c.ts'),
        f('medium', 'trivy', 'Dockerfile'),
        f('info', 'trivy', 'Dockerfile'),
        f('low', 'cpd', 'src/d.ts'),
        f('low', 'cpd', 'src/e.ts'),
        f('high', 'ai', 'src/f.ts'),
        f('medium', 'ai', 'src/g.ts'),
        f('medium', 'ai', 'src/h.ts'),
      ],
      metadata: {
        mode: 'standard',
        provider: 'gateway',
        model: 'gpt-4o',
        tokensUsed: 5000,
        executionTimeMs: 1000,
        toolsRun: ['semgrep', 'trivy', 'cpd'],
        toolsSkipped: [],
      },
    });

    expect(formatReviewComment(result)).toBe(`<!-- ghagga-review -->
## 🤖 GHAGGA Code Review

**Status:** ❌ FAILED
**Mode:** standard | **Model:** gpt-4o | **Time:** 1.0s

### Summary
Ten findings.

### Findings (10)

**🔧 Semgrep (3)**
| Severity | Category | File | Message |
|----------|----------|------|----------|
| 🔴 critical | cat | src/a.ts:1 | finding 1 (critical/semgrep) \`id:a2daf1d950d3\` |
| 🟠 high | cat | src/b.ts:2 | finding 2 (high/semgrep) \`id:3a704d6c6771\` |
| 🟢 low | cat | src/c.ts:3 | finding 3 (low/semgrep) \`id:d86cda7fd098\` |

**🔧 Trivy (2)**
| Severity | Category | File | Message |
|----------|----------|------|----------|
| 🟡 medium | cat | Dockerfile:4 | finding 4 (medium/trivy) \`id:126931fff249\` |
| 🟣 info | cat | Dockerfile:5 | finding 5 (info/trivy) \`id:e96fdba1988f\` |

**🔧 PMD/CPD (2)**
| Severity | Category | File | Message |
|----------|----------|------|----------|
| 🟢 low | cat | src/d.ts:6 | finding 6 (low/cpd) \`id:0e9744e862d5\` |
| 🟢 low | cat | src/e.ts:7 | finding 7 (low/cpd) \`id:aa8fb44b6537\` |

**🤖 AI Review (3)**
| Severity | Category | File | Message |
|----------|----------|------|----------|
| 🟠 high | cat | src/f.ts:8 | finding 8 (high/ai) \`id:78939aa289c4\` |
| 🟡 medium | cat | src/g.ts:9 | finding 9 (medium/ai) \`id:395dde6c5ad5\` |
| 🟡 medium | cat | src/h.ts:10 | finding 10 (medium/ai) \`id:7630cb57f51e\` |

### Static Analysis
✅ Tools run: semgrep, trivy, cpd


<sub>📊 5K tokens (in 4K / out 2K, estimated 70/30) · $0.0238 · \`gpt-4o\`</sub>
---
*Powered by [GHAGGA](https://github.com/JNZader/ghagga) — AI Code Review*`);
  });

  it('is byte-identical to main when every Fix 1-4 trigger is absent (no collapse, no diagram, no summary headings, unmeasured footer)', () => {
    // Hard-rule pin: features absent → the comment is byte-identical to the
    // pre-change formatter. Golden captured from main for this input.
    const result = makeResult({
      status: 'NEEDS_HUMAN_REVIEW',
      summary: 'Found one potential issue in the diff.',
      findings: [
        makeFinding({
          severity: 'medium',
          category: 'best-practice',
          file: 'src/app.ts',
          line: 1,
          message: 'Avoid console.log in production code.',
        }),
      ],
      metadata: {
        mode: 'simple',
        provider: 'gateway',
        model: 'claude-sonnet-4',
        tokensUsed: 13000,
        executionTimeMs: 4200,
        toolsRun: [],
        toolsSkipped: [],
      },
    });

    expect(
      formatReviewComment(result, {
        fileStats: { additions: 1, deletions: 0 },
        fileList: ['src/app.ts'],
        prAuthor: 'octocat',
      }),
    ).toBe(`<!-- ghagga-review -->
## 🤖 GHAGGA Code Review

**Status:** ⚠️ NEEDS_HUMAN_REVIEW
**Mode:** simple | **Model:** claude-sonnet-4 | **Time:** 4.2s
🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩 +1 / -0 (net +1)

### Summary
Found one potential issue in the diff.

### Findings (1)

**🤖 AI Review (1)**
| Severity | Category | File | Message |
|----------|----------|------|----------|
| 🟡 medium | best-practice | src/app.ts:1 | Avoid console.log in production code. \`id:a55844ef6bd3\` |

### Files Changed (1)
🔧 **Core**: \`app.ts\`


<sub>📊 13K tokens (in 9K / out 4K, estimated 70/30) · $0.0858 · \`claude-sonnet-4\`</sub>
---
*Powered by [GHAGGA](https://github.com/JNZader/ghagga) — AI Code Review* — @octocat`);
  });
});

// ─── Cost footer measured split for gap voices (review-output-compression T2.4) ──

describe('formatReviewComment cost footer — gap voices', () => {
  it('simple/diagnostic/fan-out results carrying outputTokensUsed render the measured split', () => {
    for (const mode of ['simple', 'diagnostic', 'fan-out'] as const) {
      const result = makeResult({
        metadata: {
          mode,
          provider: 'cli-bridge',
          model: 'claude-sonnet-4-20250514',
          tokensUsed: 10_000,
          inputTokensUsed: 7_000,
          outputTokensUsed: 3_000,
          executionTimeMs: 1000,
          toolsRun: [],
          toolsSkipped: [],
        },
      });
      const output = formatReviewComment(result);
      expect(output).toContain('in 7K / out 3K');
      expect(output).not.toContain('estimated 70/30');
      expect(output).not.toContain('~');
    }
  });

  it('gateway gap-voice result (no split metadata) keeps the heuristic with estimated labeling', () => {
    const result = makeResult({
      metadata: {
        mode: 'simple',
        provider: 'gateway',
        model: 'claude-sonnet-4-20250514',
        tokensUsed: 10_000,
        executionTimeMs: 1000,
        toolsRun: [],
        toolsSkipped: [],
      },
    });
    const output = formatReviewComment(result);
    expect(output).toContain('in 7K / out 3K, estimated 70/30');
  });
});

// ─── AI summary heading demotion (comment-format-signal Fix 3) ──

describe('demoteMarkdownHeadings', () => {
  // 4R REL-001: this test was deleted by a T2.4 collateral hunk — restored.
  // It pins the exact PR #479 defect (## inside ### Summary nesting wrong).
  it('demotes ## to ### (the PR #479 defect)', () => {
    expect(demoteMarkdownHeadings('## Review Findings\n\nAll good.')).toBe(
      '### Review Findings\n\nAll good.',
    );
  });

  it('demotes # to ##', () => {
    expect(demoteMarkdownHeadings('# Title\nbody')).toBe('## Title\nbody');
  });

  it('demotes ### to ####', () => {
    expect(demoteMarkdownHeadings('### Details\nbody')).toBe('#### Details\nbody');
  });

  it('caps at ####: h4/h5/h6 headings stay unchanged', () => {
    expect(demoteMarkdownHeadings('#### stays\n##### deeper\n###### deepest')).toBe(
      '#### stays\n##### deeper\n###### deepest',
    );
  });

  it('leaves heading-free text unchanged', () => {
    expect(demoteMarkdownHeadings('plain text\n\n- bullet\n| a | b |')).toBe(
      'plain text\n\n- bullet\n| a | b |',
    );
  });

  it('returns empty/whitespace strings unchanged', () => {
    expect(demoteMarkdownHeadings('')).toBe('');
    expect(demoteMarkdownHeadings('   ')).toBe('   ');
  });

  it('does not treat "#nospace" or hash runs without a space as headings', () => {
    expect(demoteMarkdownHeadings('#5 issue ref\n#nospace')).toBe('#5 issue ref\n#nospace');
  });

  it('demotes indented headings (up to 3 spaces) preserving the indent', () => {
    expect(demoteMarkdownHeadings('  ## indented')).toBe('  ### indented');
    // 4+ spaces is an indented code block, not a heading — untouched.
    expect(demoteMarkdownHeadings('    ## code block')).toBe('    ## code block');
  });

  it('does NOT demote heading-like text inside code fences', () => {
    const text = '## before\n```bash\n## not a heading\n# comment\n```\n## after';
    expect(demoteMarkdownHeadings(text)).toBe(
      '### before\n```bash\n## not a heading\n# comment\n```\n### after',
    );
  });

  it('handles tilde fences and does not let a ``` line close a ~~~ fence', () => {
    const text = '~~~\n## inside tilde fence\n```\nstill inside\n~~~\n## after';
    expect(demoteMarkdownHeadings(text)).toBe(
      '~~~\n## inside tilde fence\n```\nstill inside\n~~~\n### after',
    );
  });

  it('treats an unclosed fence as protecting the remainder (no demotion after it)', () => {
    expect(demoteMarkdownHeadings('```\n## stays literal')).toBe('```\n## stays literal');
  });

  it('does not demote an h1 empty heading into h0 (bare # becomes ##)', () => {
    expect(demoteMarkdownHeadings('#')).toBe('##');
  });
});

describe('formatReviewComment — summary heading demotion (Fix 3)', () => {
  it('nests a ## summary heading as ### under the comment’s ### Summary section', () => {
    const result = makeResult({
      summary: '## Review Findings\n\nNo critical issues.',
    });
    const output = formatReviewComment(result);
    expect(output).toContain('### Summary\n### Review Findings\n\nNo critical issues.');
    // The h2 that used to escape the section is gone.
    expect(output).not.toContain('\n## Review Findings');
  });

  it('is byte-identical for a heading-free summary (no demotion side effects)', () => {
    const plain = formatReviewComment(makeResult({ summary: 'Plain summary. No headings.' }));
    expect(plain).toContain('### Summary\nPlain summary. No headings.\n');
    // Deterministic: same input, same bytes.
    expect(formatReviewComment(makeResult({ summary: 'Plain summary. No headings.' }))).toBe(plain);
  });

  it('demotes after sanitization without breaking on sanitized content', () => {
    const result = makeResult({
      summary: '## Verdict <script>@user\n\nSee `## not a fence` inline.',
    });
    const output = formatReviewComment(result);
    // Heading demoted; < escaped; mention neutralized (zero-width space
    // after @ — match only up to the @).
    expect(output).toContain('### Verdict &lt;script>@');
    // Inline code span content is NOT a heading — untouched.
    expect(output).toContain('`## not a fence`');
  });
});

describe('formatReviewComment — reachability and exploitability columns', () => {
  it('adds the columns for a security-lens finding and leaves other reviews unchanged', () => {
    const plain = formatReviewComment(
      makeResult({
        findings: [makeFinding({ severity: 'high', message: 'No axes' })],
      }),
    );
    expect(plain).not.toContain('Reachability');
    expect(plain).toContain('| Severity | Category | File | Message |');

    const classified = formatReviewComment(
      makeResult({
        findings: [
          makeFinding({
            severity: 'critical',
            category: 'security',
            file: 'src/auth.ts',
            line: 12,
            message: 'SQL injection',
            reachability: 'external',
            lensExploitability: 'trivial',
          }),
        ],
      }),
    );
    expect(classified).toContain(
      '| Severity | Category | Reachability | Exploitability | File | Message |',
    );
    expect(classified).toContain('| external | trivial |');
  });

  it('reuses the Trivy exploitability label when the security-lens axis is absent', () => {
    const output = formatReviewComment(
      makeResult({
        findings: [
          makeFinding({
            severity: 'high',
            category: 'dependency-vulnerability',
            file: 'package-lock.json',
            line: 4,
            message: 'CVE-2024-0001 in lodash',
            source: 'trivy',
            exploitability: 'not-exploitable',
          }),
        ],
      }),
    );
    expect(output).toContain('| — | not-exploitable |');
    expect(output).not.toContain('trivial');
  });
});

describe('formatReviewComment — refuted findings', () => {
  it('moves refuted findings into a collapsed block with the reason', () => {
    const output = formatReviewComment(
      makeResult({
        findings: [
          makeFinding({ severity: 'high', file: 'src/open.ts', line: 2, message: 'Still open' }),
          makeFinding({
            severity: 'critical',
            file: 'src/old.ts',
            line: 9,
            message: 'Already handled',
            ledgerStatus: 'refuted',
            refuteReason: 'mitigated',
          }),
        ],
      }),
    );
    expect(output).toContain('### Findings (1)');
    expect(output).toContain('Still open');
    expect(output).not.toContain('| 🔴 critical | security | src/old.ts:9 |');
    expect(output).toContain('<summary>Refuted findings (1)</summary>');
    expect(output).toContain('src/old.ts:9');
    expect(output).toContain('mitigated');
  });

  it('omits the refuted block when nothing was refuted', () => {
    const output = formatReviewComment(
      makeResult({ findings: [makeFinding({ message: 'Only open' })] }),
    );
    expect(output).not.toContain('Refuted findings');
  });
});

describe('formatReviewComment — fixed since last review', () => {
  it('renders a section for findings that disappeared and omits it when empty', () => {
    const result = makeResult({
      findings: [makeFinding({ file: 'src/still.ts', line: 2, message: 'still open' })],
    });
    const withFixed = formatReviewComment(result, {
      fixedSince: [
        makeFinding({
          severity: 'high',
          file: 'src/gone.ts',
          line: 9,
          category: 'security',
          message: 'Removed the unsafe call',
        }),
      ],
    });
    expect(withFixed).toContain('### Fixed since last review (1)');
    expect(withFixed).toContain('src/gone.ts:9');
    expect(withFixed).toContain('Removed the unsafe call');
    expect(withFixed.indexOf('### Findings')).toBeLessThan(
      withFixed.indexOf('### Fixed since last review'),
    );

    const unchanged = formatReviewComment(result);
    const explicitEmpty = formatReviewComment(result, { fixedSince: [] });
    expect(explicitEmpty).toBe(unchanged);
    expect(unchanged).not.toContain('Fixed since last review');
  });
});
