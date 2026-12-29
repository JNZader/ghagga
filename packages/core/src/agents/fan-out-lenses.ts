/**
 * Fan-out lenses review agent.
 *
 * Launches N specialized review "lenses" in parallel, each with
 * a focused system prompt. After all lenses complete, findings
 * are merged: deduplicated by file+line, severity takes the
 * highest when conflicts exist.
 *
 * Default lenses:
 *   - security        — injection, auth, data exposure
 *   - performance     — complexity, memory, N+1
 *   - error-handling  — null safety, edge cases, exceptions
 *   - typing          — type safety, generics, strict mode
 *   - accessibility   — a11y attributes, ARIA, keyboard navigation
 *
 * When the generic `security` lens is requested, fan-out keeps it and
 * also runs typed vulnerability lenses that match the diff and stack.
 * The `llm` lens (`security-llm`) is conditional: it runs only when the
 * change touches LLM, RAG, MCP, or related AI code.
 */

import {
  expandProductionLensNames,
  LENS_RESILIENCE,
  PRODUCTION_EVIDENCE_INSTRUCTION,
} from '../production/lenses.js';
import type { GenerateTextFn } from '../providers/generate-fn.js';
import {
  attachVulnerabilityType,
  mapFindingToVulnerabilityType,
} from '../security/map-static-vulnerability.js';
import { expandSecurityLensNames } from '../security/select-vulnerability-lenses.js';
import { SECURITY_VULNERABILITY_LENSES } from '../security/vulnerability-lenses.js';
import { vulnerabilityTypeFromLensName } from '../security/vulnerability-types.js';
import type {
  FindingSeverity,
  LLMProvider,
  ProgressCallback,
  ReviewFinding,
  ReviewLevel,
  ReviewResult,
  ReviewStatus,
} from '../types.js';
import { FINDING_LEDGER_STATUS } from '../types.js';
import { runWithConcurrency } from '../utils/concurrency.js';
import {
  buildGraphNeighborhoodSection,
  buildMemoryContext,
  buildReviewLevelInstruction,
  COMPACT_CALIBRATION,
  DISALLOWED_SECURITY_EXCUSES,
  OUTPUT_STYLE_CALIBRATION,
  REVIEW_CALIBRATION,
  STATIC_ANALYSIS_UNTRUSTED_LABEL,
  UNTRUSTED_CONTENT_POLICY,
  wrapUntrusted,
  wrapUntrustedDiff,
} from './prompts.js';
import { parseFindingsBlock } from './simple.js';
import { getDeadVoiceReason } from './voice-validation.js';

// ─── Lens Definition ───────────────────────────────────────────

/**
 * A review lens: a focused perspective for code review.
 * Each lens gets its own system prompt that constrains the LLM
 * to only analyze from that perspective.
 */
export interface ReviewLens {
  /** Unique identifier (e.g., "security", "performance") */
  name: string;

  /** Human-readable label (e.g., "Security Audit") */
  label: string;

  /** Focused system prompt for this lens */
  system: string;
}

/**
 * Result of validating and loading lenses from a directory.
 * `valid` contains successfully loaded lenses; `errors` lists any files that failed validation.
 */
export interface LensValidationResult {
  valid: ReviewLens[];
  errors: Array<{ file: string; reason: string }>;
}

// ─── Default Lenses ────────────────────────────────────────────

export const LENS_SECURITY: ReviewLens = {
  name: 'security',
  label: 'Security',
  system: `You are a security-focused code reviewer. Analyze ONLY security aspects of the code changes.

Focus exclusively on:
- SQL injection, XSS, CSRF vulnerabilities
- Authentication and authorization flaws
- Sensitive data exposure (API keys, tokens, PII in logs)
- Insecure cryptographic patterns
- Path traversal and file inclusion risks
- Dependency vulnerabilities

Ignore: performance, style, naming, error handling (other lenses cover those).

Format your response EXACTLY as:

STATUS: [PASSED or FAILED]
SUMMARY: [1-2 sentence security assessment]
FINDINGS:
- SEVERITY: [critical|high|medium|low|info]
  CATEGORY: security
  FILE: [file path]
  LINE: [line number or "N/A"]
  MESSAGE: [clear description of the security issue]
  SUGGESTION: [specific security fix]
  REACHABILITY: [external|internal|unreachable]
  EXPLOITABILITY: [trivial|moderate|difficult|theoretical]
  SOURCE: [file:line]
  PATH: [file:line]
  MISSING_GUARD: [file:line]
  SINK: [file:line]

REACHABILITY: external = an untrusted caller can reach the issue across a trust boundary; internal = only an already-authenticated principal inside the boundary can reach it; unreachable = no plausible caller.
EXPLOITABILITY: trivial = no special conditions; moderate = a common precondition; difficult = rare conditions or a bug chain; theoretical = no practical path.
SOURCE, PATH, MISSING_GUARD, and SINK are required on every security finding. Each value is a file path, a colon, and a line number (for example src/handler.ts:40). SOURCE is where untrusted data enters, PATH is a hop it travels, MISSING_GUARD is the check that should exist, SINK is where the data becomes dangerous.
Always include the two axes and all four trace lines on every security finding.

FAILED if: Any critical or high security issues. PASSED otherwise.
Report ONLY security findings you are 90%+ confident about.

${DISALLOWED_SECURITY_EXCUSES}`,
};

export const LENS_PERFORMANCE: ReviewLens = {
  name: 'performance',
  label: 'Performance',
  system: `You are a performance-focused code reviewer. Analyze ONLY performance aspects of the code changes.

Focus exclusively on:
- Unbounded queries and missing pagination
- Loading whole tables or result sets into memory
- External calls inside a database transaction
- Connection-pool misuse (a new pool or client per request)
- N+1 query patterns and excessive DB calls
- Memory leaks (unclosed resources, growing collections, missing cleanup)

Ignore: security, style, naming, error handling (other lenses cover those).
Do not recommend speculative caching. A missing cache is not a finding.

Format your response EXACTLY as:

STATUS: [PASSED or FAILED]
SUMMARY: [1-2 sentence performance assessment]
FINDINGS:
- SEVERITY: [critical|high|medium|low|info]
  CATEGORY: performance
  FILE: [file path]
  LINE: [line number or "N/A"]
  MESSAGE: [clear description of the performance issue]
  SUGGESTION: [specific performance improvement]
  TRIGGER: [condition that makes the issue real]
  IMPACT: [concrete production effect]

FAILED if: Any critical or high performance issues. PASSED otherwise.
Report ONLY performance findings you are 90%+ confident about.
${PRODUCTION_EVIDENCE_INSTRUCTION}`,
};

export const LENS_ERROR_HANDLING: ReviewLens = {
  name: 'error-handling',
  label: 'Error Handling',
  system: `You are an error-handling-focused code reviewer. Analyze ONLY error handling aspects of the code changes.

Focus exclusively on:
- Null/undefined safety — unchecked access, missing optional chaining
- Missing try/catch around fallible operations
- Swallowed errors (empty catch blocks, ignored rejections)
- Error propagation correctness (re-throwing with context)
- Input validation gaps
- Edge cases and boundary conditions
- Logic bugs: name the violated invariant and suggest a test that would fail

Ignore: security, performance, style, naming (other lenses cover those).

Format your response EXACTLY as:

STATUS: [PASSED or FAILED]
SUMMARY: [1-2 sentence error handling assessment]
FINDINGS:
- SEVERITY: [critical|high|medium|low|info]
  CATEGORY: error-handling
  FILE: [file path]
  LINE: [line number or "N/A"]
  MESSAGE: [clear description of the error handling issue]
  SUGGESTION: [specific error handling fix]
  TRIGGER: [condition that makes the issue real]
  IMPACT: [concrete production effect]
  INVARIANT: [property that must always hold, for logic bugs]
  TEST: [test case that would cover the invariant]

FAILED if: Any critical or high error handling issues. PASSED otherwise.
Report ONLY error handling findings you are 90%+ confident about.`,
};

export const LENS_TYPING: ReviewLens = {
  name: 'typing',
  label: 'Typing',
  system: `You are a type-safety-focused code reviewer. Analyze ONLY type safety aspects of the code changes.

Focus exclusively on:
- Type assertions (as) that bypass safety
- Missing or overly broad types (any, unknown without narrowing)
- Generic constraints that are too loose or too tight
- Interface/type mismatches between modules
- Unsafe type coercion
- Missing discriminated unions or exhaustive checks

Ignore: security, performance, style, error handling (other lenses cover those).

Format your response EXACTLY as:

STATUS: [PASSED or FAILED]
SUMMARY: [1-2 sentence type safety assessment]
FINDINGS:
- SEVERITY: [critical|high|medium|low|info]
  CATEGORY: typing
  FILE: [file path]
  LINE: [line number or "N/A"]
  MESSAGE: [clear description of the typing issue]
  SUGGESTION: [specific type safety fix]

FAILED if: Any critical or high typing issues. PASSED otherwise.
Report ONLY typing findings you are 90%+ confident about.`,
};

export const LENS_ACCESSIBILITY: ReviewLens = {
  name: 'accessibility',
  label: 'Accessibility',
  system: `You are an accessibility-focused code reviewer. Analyze ONLY accessibility aspects of the code changes.

Focus exclusively on:
- Missing ARIA attributes on interactive elements
- Incorrect role assignments
- Missing alt text on images
- Keyboard navigation gaps (missing tabIndex, key handlers)
- Color contrast and visual accessibility
- Screen reader compatibility issues
- Focus management problems

Ignore: security, performance, style, error handling (other lenses cover those).
If the code has no UI/frontend components, return STATUS: PASSED with empty FINDINGS.

Format your response EXACTLY as:

STATUS: [PASSED or FAILED]
SUMMARY: [1-2 sentence accessibility assessment]
FINDINGS:
- SEVERITY: [critical|high|medium|low|info]
  CATEGORY: accessibility
  FILE: [file path]
  LINE: [line number or "N/A"]
  MESSAGE: [clear description of the accessibility issue]
  SUGGESTION: [specific accessibility fix]

FAILED if: Any critical or high accessibility issues. PASSED otherwise.
Report ONLY accessibility findings you are 90%+ confident about.`,
};

/** All built-in lenses, in order. */
export const DEFAULT_LENSES: ReviewLens[] = [
  LENS_SECURITY,
  LENS_PERFORMANCE,
  LENS_ERROR_HANDLING,
  LENS_TYPING,
  LENS_ACCESSIBILITY,
];

// ─── Lens Registry ─────────────────────────────────────────────

const lensMap = new Map<string, ReviewLens>();

/** Register a custom lens (overwrites if name already exists). */
export function registerLens(lens: ReviewLens): void {
  lensMap.set(lens.name, lens);
}

/** Built-in lenses including typed security lenses. */
const BUILTIN_LENSES: ReviewLens[] = [
  ...DEFAULT_LENSES,
  LENS_RESILIENCE,
  ...SECURITY_VULNERABILITY_LENSES,
];

/** Get a lens by name. Falls back to built-in lenses. */
export function getLens(name: string): ReviewLens | undefined {
  return lensMap.get(name) ?? BUILTIN_LENSES.find((l) => l.name === name);
}

/** Get all registered + built-in lenses (registered take precedence). */
export function getAllLenses(): ReviewLens[] {
  const merged = new Map<string, ReviewLens>();
  for (const lens of BUILTIN_LENSES) merged.set(lens.name, lens);
  for (const [name, lens] of lensMap) merged.set(name, lens);
  return Array.from(merged.values());
}

/** Reset custom registrations (for testing). */
export function resetLensRegistry(): void {
  lensMap.clear();
}

// ─── Lens Validation & Loading ────────────────────────────────

/** Maximum allowed length for a lens system prompt. */
const MAX_SYSTEM_LENGTH = 4000;

/** Pattern for valid lens names: alphanumeric, hyphens, underscores. */
const LENS_NAME_PATTERN = /^[a-z0-9][a-z0-9_-]*$/i;

/**
 * Validate raw data as a ReviewLens definition.
 *
 * Checks:
 * - `name` is a non-empty string matching alphanumeric + hyphens pattern
 * - `label` is a non-empty string
 * - `system` is a non-empty string with max 4000 characters
 *
 * @param data - Unknown data to validate (typically parsed JSON)
 * @returns The validated ReviewLens if valid, or null with reason string
 */
export function validateLens(
  data: unknown,
): { lens: ReviewLens; error: null } | { lens: null; error: string } {
  if (data == null || typeof data !== 'object') {
    return { lens: null, error: 'Lens definition must be a JSON object' };
  }

  const obj = data as Record<string, unknown>;

  // Validate name
  if (typeof obj.name !== 'string' || obj.name.trim().length === 0) {
    return { lens: null, error: 'Missing or invalid "name" field (must be a non-empty string)' };
  }
  if (!LENS_NAME_PATTERN.test(obj.name)) {
    return {
      lens: null,
      error: `Invalid "name" "${obj.name}" — must match ${LENS_NAME_PATTERN.source}`,
    };
  }

  // Validate label
  if (typeof obj.label !== 'string' || obj.label.trim().length === 0) {
    return { lens: null, error: 'Missing or invalid "label" field (must be a non-empty string)' };
  }

  // Validate system
  if (typeof obj.system !== 'string' || obj.system.trim().length === 0) {
    return { lens: null, error: 'Missing or invalid "system" field (must be a non-empty string)' };
  }
  if (obj.system.length > MAX_SYSTEM_LENGTH) {
    return {
      lens: null,
      error: `"system" prompt exceeds ${MAX_SYSTEM_LENGTH} characters (got ${obj.system.length})`,
    };
  }

  return {
    lens: { name: obj.name, label: obj.label, system: obj.system },
    error: null,
  };
}

/**
 * Load and validate lens definitions from a directory.
 *
 * Reads all `*.json` files from the given directory, validates each as a ReviewLens,
 * registers valid lenses via `registerLens()`, and collects errors for invalid files.
 * Invalid files are skipped with a warning — they do not crash the pipeline.
 *
 * @param dirPath - Absolute path to the lens definitions directory
 * @param onProgress - Optional progress callback for warnings
 * @returns LensValidationResult with valid lenses and any errors
 */
export async function loadLensesFromDir(
  dirPath: string,
  onProgress?: ProgressCallback,
): Promise<LensValidationResult> {
  const { existsSync, readdirSync, readFileSync } = await import('node:fs');
  const { join, basename } = await import('node:path');

  const emit = onProgress ?? (() => {});
  const result: LensValidationResult = { valid: [], errors: [] };

  if (!existsSync(dirPath)) {
    return result; // Directory doesn't exist — not an error, just no custom lenses
  }

  let files: string[];
  try {
    files = readdirSync(dirPath).filter((f) => f.endsWith('.json'));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit({ step: 'lens-loader', message: `Failed to read lens directory: ${msg}` });
    return result;
  }

  for (const file of files) {
    const filePath = join(dirPath, file);
    try {
      const raw = readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw) as unknown;
      const validation = validateLens(parsed);

      if (validation.lens) {
        registerLens(validation.lens);
        result.valid.push(validation.lens);
      } else {
        result.errors.push({ file: basename(file), reason: validation.error });
        emit({
          step: 'lens-loader',
          message: `Skipping invalid lens "${basename(file)}": ${validation.error}`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      result.errors.push({ file: basename(file), reason: `JSON parse error: ${msg}` });
      emit({
        step: 'lens-loader',
        message: `Skipping invalid lens "${basename(file)}": JSON parse error`,
      });
    }
  }

  if (result.valid.length > 0) {
    emit({
      step: 'lens-loader',
      message: `Loaded ${result.valid.length} custom lens(es): ${result.valid.map((l) => l.name).join(', ')}`,
    });
  }

  return result;
}

// ─── Severity Ranking ──────────────────────────────────────────

const SEVERITY_RANK: Record<FindingSeverity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};

// ─── Input Types ───────────────────────────────────────────────

export interface FanOutReviewInput {
  diff: string;
  provider: LLMProvider;
  model: string;
  apiKey: string;
  staticContext: string;
  memoryContext: string | null;
  stackHints: string;
  reviewLevel: ReviewLevel;
  onProgress?: ProgressCallback;

  /** Lens names to use (resolved via registry). Default: first 3 from DEFAULT_LENSES. */
  lenses?: string[];

  /** Max concurrent lens calls. Default: 3. */
  concurrency?: number;

  /** Delay in ms between batches. Default: 0. */
  delayMs?: number;

  /**
   * Backend-agnostic generation functions for lenses (round-robin).
   * When provided, each lens uses generateFns[index % generateFns.length],
   * unless pinLensesToFirst is true (every lens uses generateFns[0]).
   * When omitted, pipeline creates them from provider/model/apiKey.
   */
  generateFns?: GenerateTextFn[];

  /**
   * When true, every resolved lens uses generateFns[0] instead of round-robin.
   * Default undefined/false keeps current round-robin assignment.
   * Fails closed if generateFns is missing or empty.
   */
  pinLensesToFirst?: boolean;

  /**
   * Opt-in count of unlensed whole-diff contrarian voices.
   * When set, must be an integer >= 1, requires pinLensesToFirst === true,
   * and generateFns.length >= 1 + N. Contrarian i uses generateFns[1 + i].
   */
  contrarianCount?: number;

  /**
   * Opt-in batched 2-of-K refuters over the closed critical ledger.
   * When set, must be an integer >= 2, requires pinLensesToFirst === true,
   * and generateFns.length >= 1 + (contrarianCount or 0) + refuterCount.
   * Refuter i uses generateFns[1 + (contrarianCount or 0) + i].
   */
  refuterCount?: number;

  /** Optional SOLID/boundary checklist context for structured review. */
  checklistContext?: string;

  /**
   * Stack-scoped dismissed security patterns. Injected into the
   * pre-publication refuter so it can drop known false positives
   * unless the candidate shows distinct exploitability evidence.
   */
  negativePatternsPrompt?: string;

  /**
   * Formatted (unfenced) graph-neighborhood text (graph-context-retrieval).
   * Every lens receives the SAME shared capped string — ''/absent → no
   * section, prompts byte-identical to baseline.
   */
  graphNeighborhoodContext?: string;

  /**
   * Append the OUTPUT_STYLE_CALIBRATION appendix (review-output-compression)
   * to every LENS system. Default undefined/true = ON; explicit false =
   * prompts byte-identical to the pre-change baseline. Contrarian and
   * refuter systems NEVER receive the appendix in either state.
   */
  compressOutput?: boolean;
}

/** Unlensed whole-diff voice. Not a specialty lens and not SIMPLE_REVIEW_SYSTEM. */
const CONTRARIAN_SYSTEM = `You are an unlensed whole-diff code reviewer. You have no specialty lens.

Report only real defects you are confident about. Do not invent issues.

Format your response EXACTLY as:

STATUS: [PASSED or FAILED]
SUMMARY: [1-2 sentence assessment]
FINDINGS:
- SEVERITY: [critical|high|medium|low|info]
  CATEGORY: contrarian
  FILE: [file path]
  LINE: [line number or "N/A"]
  MESSAGE: [clear description of the defect]
  SUGGESTION: [specific fix]

FAILED if: Any critical or high issues. PASSED otherwise.`;

/** Batched closed-list refuter. Not a lens and not SIMPLE_REVIEW_SYSTEM. */
const REFUTER_SYSTEM = `You are a batched finding refuter. You are not a review lens.

You receive a closed candidate list of critical and high findings. Do not add findings. Do not invent ids.
For each candidate id, emit exactly one verdict: stands or refute.
A missing or malformed verdict is treated as stands.
Refute only for one of these reasons: duplicate, mitigated, speculative, test-only, dead code, unreachable.
A refute without one of those reasons is treated as stands.

Format each verdict on its own line as:
<id>: stands
<id>: refute duplicate
<id>: refute mitigated
<id>: refute speculative
<id>: refute test-only
<id>: refute dead code
<id>: refute unreachable`;

/**
 * Parse per-id refuter verdicts from model text.
 * Only explicit `refute` or `stands` lines count. Unknown ids are kept in the
 * map for the caller to ignore. Missing candidate ids have no map entry.
 */
export const REFUTE_REASONS = [
  'duplicate',
  'mitigated',
  'speculative',
  'test-only',
  'dead code',
  'unreachable',
] as const;
export type RefuteReason = (typeof REFUTE_REASONS)[number];

export function parseRefuterVerdicts(text: string): Map<string, 'refute' | 'stands'> {
  const verdicts = new Map<string, 'refute' | 'stands'>();
  const pattern = /^\s*([A-Za-z0-9][A-Za-z0-9_-]*)\s*:\s*(refute|stands)\b/gim;
  for (const match of text.matchAll(pattern)) {
    const id = match[1];
    const verdict = match[2]?.toLowerCase();
    if (!id || (verdict !== 'refute' && verdict !== 'stands')) continue;
    verdicts.set(id, verdict);
  }
  return verdicts;
}

/** Checklist reason attached to an explicit `refute <reason>` line. A bare `refute` has no entry. */
export function parseRefuterReasons(text: string): Map<string, RefuteReason> {
  const reasons = new Map<string, RefuteReason>();
  const pattern =
    /^\s*([A-Za-z0-9][A-Za-z0-9_-]*)\s*:\s*refute\s+(duplicate|mitigated|speculative|test-only|dead code|unreachable)\b/gim;
  for (const match of text.matchAll(pattern)) {
    const id = match[1];
    const reason = match[2]?.toLowerCase() as RefuteReason | undefined;
    if (!id || !reason || !(REFUTE_REASONS as readonly string[]).includes(reason)) continue;
    reasons.set(id, reason);
  }
  return reasons;
}

// ─── Merge Logic ───────────────────────────────────────────────

/**
 * Deduplicate findings by file+line, taking the highest severity
 * when the same location is flagged by multiple lenses.
 *
 * Findings without a line number are keyed by file+message hash
 * to avoid false deduplication.
 */
export function mergeFindings(
  allFindings: import('../types.js').ReviewFinding[],
): import('../types.js').ReviewFinding[] {
  const deduped = new Map<string, import('../types.js').ReviewFinding>();

  for (const finding of allFindings) {
    // Key: file + line + vulnerability class (or message for line-less findings).
    // Distinct classes on the same line must both survive the merge.
    const vuln = finding.vulnerabilityType ?? '';
    const key =
      finding.line != null
        ? `${finding.file}:${finding.line}:${vuln}`
        : `${finding.file}::${finding.message}::${vuln}`;

    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, finding);
    } else {
      // Take the highest severity
      const existingRank = SEVERITY_RANK[existing.severity] ?? 0;
      const newRank = SEVERITY_RANK[finding.severity] ?? 0;
      if (newRank > existingRank) {
        deduped.set(key, finding);
      }
    }
  }

  // Sort by severity (highest first), then by file
  return Array.from(deduped.values()).sort((a, b) => {
    const sevDiff = (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0);
    if (sevDiff !== 0) return sevDiff;
    return a.file.localeCompare(b.file);
  });
}

/**
 * Stamp a first-class per-finding ledger onto fan-out results.
 * Does not mutate inputs; returns new objects.
 */
export function stampFindingLedger(findings: ReviewFinding[]): ReviewFinding[] {
  const counters = new Map<string, number>();

  return findings.map((finding) => {
    const lens = finding.category || 'unknown';
    const next = (counters.get(lens) ?? 0) + 1;
    counters.set(lens, next);
    const location =
      typeof finding.line === 'number' ? `${finding.file}:${finding.line}` : finding.file;

    return {
      ...finding,
      id: `${lens}-${String(next).padStart(3, '0')}`,
      lens,
      location,
      ledgerStatus: FINDING_LEDGER_STATUS.open,
      evidence: finding.message,
    };
  });
}

// ─── Main Function ─────────────────────────────────────────────

/**
 * Run a fan-out (multi-lens) code review.
 *
 * 1. Resolve which lenses to use (default: first 3)
 * 2. Launch all lenses in parallel with bounded concurrency
 * 3. Parse each response for STATUS/SUMMARY/FINDINGS
 * 4. Merge findings: deduplicate by file+line, take highest severity
 * 5. Determine overall status from merged findings
 *
 * @param input - Review input with diff, provider config, and lenses
 * @returns ReviewResult with merged findings from all lenses
 */
export async function runFanOutReview(input: FanOutReviewInput): Promise<ReviewResult> {
  const { diff, provider, model, staticContext, memoryContext, stackHints, reviewLevel } = input;
  const emit = input.onProgress ?? (() => {});

  // staticContext is attacker-influenceable tool/data output → fence as untrusted
  // DATA. Only the first lens receives full context (others get compact calibration).
  const fencedStaticContext = staticContext
    ? wrapUntrusted(STATIC_ANALYSIS_UNTRUSTED_LABEL, staticContext)
    : '';

  // ── Resolve lenses ──────────────────────────────────────────
  const requestedLensNames = input.lenses ?? DEFAULT_LENSES.slice(0, 3).map((l) => l.name);
  const lensNames = expandProductionLensNames(
    expandSecurityLensNames(requestedLensNames, { diff, stackHints }),
    diff,
  );
  const resolvedLenses: ReviewLens[] = [];
  for (const name of lensNames) {
    const lens = getLens(name);
    if (lens) {
      resolvedLenses.push(lens);
    } else {
      emit({
        step: 'fan-out-warning',
        message: `Unknown lens "${name}" — skipping`,
      });
    }
  }

  if (resolvedLenses.length === 0) {
    throw new Error('No valid lenses resolved for fan-out review');
  }

  // ── Resolve GenerateTextFn array ────────────────────────────
  const resolvedGenerateFns: GenerateTextFn[] = input.generateFns ?? [];

  if (input.pinLensesToFirst === true && resolvedGenerateFns.length === 0) {
    throw new Error('pinLensesToFirst requires a non-empty generateFns array');
  }

  const contrarianCount = input.contrarianCount;
  if (contrarianCount !== undefined) {
    if (!Number.isInteger(contrarianCount) || contrarianCount < 1) {
      throw new Error(`contrarianCount must be an integer >= 1, received: ${contrarianCount}`);
    }
    if (input.pinLensesToFirst !== true) {
      throw new Error('contrarianCount requires pinLensesToFirst === true');
    }
    if (resolvedGenerateFns.length < 1 + contrarianCount) {
      throw new Error(
        `contrarianCount ${contrarianCount} requires generateFns.length >= ${1 + contrarianCount}`,
      );
    }
  }

  const refuterCount = input.refuterCount;
  if (refuterCount !== undefined) {
    if (!Number.isInteger(refuterCount) || refuterCount < 2) {
      throw new Error(`refuterCount must be an integer >= 2, received: ${refuterCount}`);
    }
    if (input.pinLensesToFirst !== true) {
      throw new Error('refuterCount requires pinLensesToFirst === true');
    }
    const contrarianN =
      typeof contrarianCount === 'number' &&
      Number.isInteger(contrarianCount) &&
      contrarianCount >= 1
        ? contrarianCount
        : 0;
    if (resolvedGenerateFns.length < 1 + contrarianN + refuterCount) {
      throw new Error(
        `refuterCount ${refuterCount} requires generateFns.length >= ${1 + contrarianN + refuterCount}`,
      );
    }
  }

  const concurrency = input.concurrency ?? 3;
  const delayMs = input.delayMs ?? 0;

  const startTime = Date.now();

  emit({
    step: 'fan-out-start',
    message: `Launching ${resolvedLenses.length} review lenses (concurrency: ${concurrency})`,
    detail: resolvedLenses.map((l) => `  → ${l.label}`).join('\n'),
  });

  // Build the user prompt (same for all lenses, wrapped in untrusted-content delimiters)
  const userPrompt = `Review the following code changes:\n\n${wrapUntrustedDiff(diff)}`;

  // ── Step 1: Run lenses with bounded concurrency ─────────────
  const lensTasks = resolvedLenses.map((lens, index) => {
    return async () => {
      // Round-robin generateFn assignment unless pinLensesToFirst pins all to [0].
      const generateFn =
        resolvedGenerateFns.length > 0
          ? input.pinLensesToFirst === true
            ? (resolvedGenerateFns[0] as GenerateTextFn)
            : (resolvedGenerateFns[index % resolvedGenerateFns.length] as GenerateTextFn)
          : null;

      if (!generateFn) {
        throw new Error(`No generateFn available for lens "${lens.name}" at index ${index}`);
      }

      const isFirst = index === 0;
      const system = [
        lens.system,
        UNTRUSTED_CONTENT_POLICY,
        isFirst ? fencedStaticContext : '',
        isFirst ? buildMemoryContext(memoryContext) : '',
        isFirst ? stackHints : '',
        // graph-context-retrieval: EVERY lens gets the (capped, fenced)
        // neighborhood — situational awareness is not a first-lens privilege.
        buildGraphNeighborhoodSection(input.graphNeighborhoodContext ?? ''),
        input.checklistContext ?? '',
        buildReviewLevelInstruction(reviewLevel),
        isFirst ? REVIEW_CALIBRATION : COMPACT_CALIBRATION,
        // review-output-compression: LENSES get the appendix (default ON;
        // explicit false appends '' which `.filter(Boolean)` drops).
        // CONTRARIAN_SYSTEM and REFUTER_SYSTEM assemblies below are
        // deliberately untouched in both flag states — their output is
        // already maximally terse (design decision 1/6).
        input.compressOutput !== false ? OUTPUT_STYLE_CALIBRATION : '',
      ]
        .filter(Boolean)
        .join('\n');

      const result = await generateFn(system, userPrompt);

      // A fulfilled call can still be a dead voice (e.g. gateway returned
      // HTTP 200 whose text is a raw CLI error envelope). Route it into the
      // existing rejected/failure path instead of counting it as a lens pass.
      const deadReason = getDeadVoiceReason(result.text);
      if (deadReason) {
        throw new Error(`${lens.label} (${result.provider}/${result.model}): ${deadReason}`);
      }

      return {
        name: lens.name,
        label: lens.label,
        text: result.text,
        tokensUsed: result.tokensUsed,
        inputTokens: result.inputTokens,
        outputTokens: result.outputTokens,
        providerUsed: result.provider,
        modelUsed: result.model,
      };
    };
  });

  const results = await runWithConcurrency(lensTasks, { concurrency, delayMs });

  type VoiceCallResult = {
    name: string;
    label: string;
    text: string;
    tokensUsed: number;
    /** Measured split — undefined when the provider reports none. */
    inputTokens?: number;
    outputTokens?: number;
    providerUsed: string;
    modelUsed: string;
  };

  let contrarianResults: Array<
    { status: 'fulfilled'; value: VoiceCallResult } | { status: 'rejected'; reason: unknown }
  > = [];

  if (
    typeof contrarianCount === 'number' &&
    Number.isInteger(contrarianCount) &&
    contrarianCount >= 1
  ) {
    const contrarianTasks = Array.from({ length: contrarianCount }, (_, i) => {
      return async (): Promise<VoiceCallResult> => {
        const generateFn = resolvedGenerateFns[1 + i] as GenerateTextFn;
        const system = [CONTRARIAN_SYSTEM, UNTRUSTED_CONTENT_POLICY].join('\n');
        const result = await generateFn(system, userPrompt);

        const deadReason = getDeadVoiceReason(result.text);
        if (deadReason) {
          throw new Error(
            `Contrarian ${i + 1} (${result.provider}/${result.model}): ${deadReason}`,
          );
        }

        return {
          name: 'contrarian',
          label: `Contrarian ${i + 1}`,
          text: result.text,
          tokensUsed: result.tokensUsed,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          providerUsed: result.provider,
          modelUsed: result.model,
        };
      };
    });

    emit({
      step: 'fan-out-contrarian',
      message: `Launching ${contrarianCount} unlensed contrarian voice(s)`,
    });

    contrarianResults = await runWithConcurrency(contrarianTasks, { concurrency, delayMs });
  }

  // ── Step 2: Collect findings from all lenses ────────────────
  let totalTokens = 0;
  // review-output-compression T2.3: measured split aggregated across EVERY
  // generate call (lenses + contrarian + refuters); set on metadata only
  // when a voice actually reported one (workflow hasSplit semantics).
  // R2-N01: inputReported/outputReported track each side independently —
  // the metadata spread must expose ONLY reported sides, never a measured
  // zero for a side no voice reported.
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let inputReported = false;
  let outputReported = false;
  let splitReported = false;
  const allFindings: import('../types.js').ReviewFinding[] = [];
  const modelsUsed: string[] = [];
  const lensStatuses: ReviewStatus[] = [];

  for (let i = 0; i < results.length; i++) {
    const result = results[i];
    const lens = resolvedLenses[i];
    if (!result || !lens) continue;

    if (result.status === 'fulfilled') {
      totalTokens += result.value.tokensUsed;
      if (result.value.inputTokens !== undefined) {
        inputReported = true;
        splitReported = true;
        totalInputTokens += result.value.inputTokens;
      }
      if (result.value.outputTokens !== undefined) {
        outputReported = true;
        splitReported = true;
        totalOutputTokens += result.value.outputTokens;
      }
      modelsUsed.push(
        `${result.value.name}:${result.value.providerUsed}/${result.value.modelUsed}`,
      );

      // Parse the lens response for findings
      const findings = parseFindingsBlock(result.value.text);

      // Tag each finding with source=ai and the lens name for traceability.
      // Typed security lenses keep `category: 'security'` so existing
      // consumers stay compatible, and record the finer vulnerability type.
      const lensVulnType = vulnerabilityTypeFromLensName(lens.name);
      for (const finding of findings) {
        finding.source = 'ai';
        if (lensVulnType) {
          finding.category = 'security';
          finding.vulnerabilityType = lensVulnType;
        } else if (!finding.category.includes(lens.name)) {
          finding.category = `${lens.name}`;
        }
        if (finding.category === 'security' && !finding.vulnerabilityType) {
          const inferred = mapFindingToVulnerabilityType(finding);
          if (inferred) finding.vulnerabilityType = inferred;
        } else if (finding.vulnerabilityType) {
          Object.assign(finding, attachVulnerabilityType(finding));
        }
      }

      allFindings.push(...findings);

      // Track individual lens status
      const statusMatch = /STATUS:\s*(PASSED|FAILED|NEEDS_HUMAN_REVIEW|SKIPPED|INCONCLUSIVE)/i.exec(
        result.value.text,
      );
      const lensStatus = (statusMatch?.[1]?.toUpperCase() ?? 'NEEDS_HUMAN_REVIEW') as ReviewStatus;
      lensStatuses.push(lensStatus);

      emit({
        step: `lens-${lens.name}`,
        message: `✓ ${lens.label} — ${findings.length} finding(s), ${result.value.tokensUsed} tokens`,
        detail: result.value.text,
      });
    } else {
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
      modelsUsed.push(`${lens.name}:FAILED`);
      emit({
        step: `lens-${lens.name}`,
        message: `✗ ${lens.label} — FAILED: ${reason}`,
      });
    }
  }

  for (let i = 0; i < contrarianResults.length; i++) {
    const result = contrarianResults[i];
    const voiceName = `contrarian-${i + 1}`;
    if (!result) continue;

    if (result.status === 'fulfilled') {
      totalTokens += result.value.tokensUsed;
      if (result.value.inputTokens !== undefined) {
        inputReported = true;
        splitReported = true;
        totalInputTokens += result.value.inputTokens;
      }
      if (result.value.outputTokens !== undefined) {
        outputReported = true;
        splitReported = true;
        totalOutputTokens += result.value.outputTokens;
      }
      modelsUsed.push(`${voiceName}:${result.value.providerUsed}/${result.value.modelUsed}`);

      const findings = parseFindingsBlock(result.value.text);
      for (const finding of findings) {
        finding.source = 'ai';
        if (!finding.category.includes('contrarian')) {
          finding.category = 'contrarian';
        }
      }
      allFindings.push(...findings);

      const statusMatch = /STATUS:\s*(PASSED|FAILED|NEEDS_HUMAN_REVIEW|SKIPPED|INCONCLUSIVE)/i.exec(
        result.value.text,
      );
      const voiceStatus = (statusMatch?.[1]?.toUpperCase() ?? 'NEEDS_HUMAN_REVIEW') as ReviewStatus;
      lensStatuses.push(voiceStatus);

      emit({
        step: voiceName,
        message: `✓ ${result.value.label} — ${findings.length} finding(s), ${result.value.tokensUsed} tokens`,
        detail: result.value.text,
      });
    } else {
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
      modelsUsed.push(`${voiceName}:FAILED`);
      emit({
        step: voiceName,
        message: `✗ Contrarian ${i + 1} — FAILED: ${reason}`,
      });
    }
  }

  emit({
    step: 'fan-out-merge',
    message: `Merging ${allFindings.length} findings from ${resolvedLenses.length} lenses...`,
  });

  // ── Step 3: Merge and deduplicate, then stamp the ledger ───
  let mergedFindings = stampFindingLedger(mergeFindings(allFindings));

  if (typeof refuterCount === 'number' && Number.isInteger(refuterCount) && refuterCount >= 2) {
    const candidates = mergedFindings.filter(
      (f) => (f.severity === 'critical' || f.severity === 'high') && f.id,
    );
    if (candidates.length > 0) {
      const contrarianN =
        typeof contrarianCount === 'number' &&
        Number.isInteger(contrarianCount) &&
        contrarianCount >= 1
          ? contrarianCount
          : 0;
      const refuterStart = 1 + contrarianN;
      const candidateBlock = candidates
        .map((c) =>
          [
            `- ID: ${c.id}`,
            `  LENS: ${c.lens ?? c.category}`,
            `  LOCATION: ${c.location ?? c.file}`,
            `  SEVERITY: ${c.severity}`,
            `  EVIDENCE: ${c.evidence ?? c.message}`,
          ].join('\n'),
        )
        .join('\n');
      const refuterUser = `${userPrompt}\n\nCANDIDATES:\n${candidateBlock}`;
      const refuterSystem = [
        REFUTER_SYSTEM,
        UNTRUSTED_CONTENT_POLICY,
        input.negativePatternsPrompt ?? '',
      ]
        .filter(Boolean)
        .join('\n');

      const refuteVotes = new Map<string, number>();
      const refuteReasons = new Map<string, RefuteReason>();
      for (const candidate of candidates) {
        if (candidate.id) refuteVotes.set(candidate.id, 0);
      }

      const refuterTasks = Array.from({ length: refuterCount }, (_, i) => {
        return async () => {
          const generateFn = resolvedGenerateFns[refuterStart + i] as GenerateTextFn;
          const result = await generateFn(refuterSystem, refuterUser);
          const deadReason = getDeadVoiceReason(result.text);
          if (deadReason) {
            throw new Error(`Refuter ${i + 1} (${result.provider}/${result.model}): ${deadReason}`);
          }
          return result;
        };
      });

      emit({
        step: 'fan-out-refuter',
        message: `Launching ${refuterCount} batched refuter voice(s) on ${candidates.length} critical or high finding(s)`,
      });

      const refuterResults = await runWithConcurrency(refuterTasks, { concurrency, delayMs });
      for (const result of refuterResults) {
        if (result.status !== 'fulfilled') continue;
        totalTokens += result.value.tokensUsed;
        if (result.value.inputTokens !== undefined) {
          inputReported = true;
          splitReported = true;
          totalInputTokens += result.value.inputTokens;
        }
        if (result.value.outputTokens !== undefined) {
          outputReported = true;
          splitReported = true;
          totalOutputTokens += result.value.outputTokens;
        }
        const verdicts = parseRefuterVerdicts(result.value.text);
        const reasons = parseRefuterReasons(result.value.text);
        for (const candidate of candidates) {
          if (!candidate.id) continue;
          const reason = reasons.get(candidate.id);
          // A bare "refute" with no checklist reason does not count. The
          // review still publishes; a missing reason is treated as stands.
          if (verdicts.get(candidate.id) === 'refute' && reason) {
            refuteVotes.set(candidate.id, (refuteVotes.get(candidate.id) ?? 0) + 1);
            if (!refuteReasons.has(candidate.id)) {
              refuteReasons.set(candidate.id, reason);
            }
          }
        }
      }

      mergedFindings = mergedFindings.map((finding) => {
        if ((finding.severity !== 'critical' && finding.severity !== 'high') || !finding.id) {
          return finding;
        }
        const votes = refuteVotes.get(finding.id) ?? 0;
        if (votes >= 2) {
          const reason = refuteReasons.get(finding.id);
          return {
            ...finding,
            ledgerStatus: FINDING_LEDGER_STATUS.refuted,
            ...(reason ? { refuteReason: reason } : {}),
          };
        }
        return finding;
      });
    }
  }

  // ── Step 4: Determine overall status ────────────────────────
  const hasCritical = mergedFindings.some(
    (f) => f.severity === 'critical' && f.ledgerStatus !== FINDING_LEDGER_STATUS.refuted,
  );
  const highCount = mergedFindings.filter(
    (f) => f.severity === 'high' && f.ledgerStatus !== FINDING_LEDGER_STATUS.refuted,
  ).length;
  const anyFailed = lensStatuses.includes('FAILED');

  let status: ReviewStatus;
  if (hasCritical || highCount >= 3) {
    status = 'FAILED';
  } else if (anyFailed || highCount > 0) {
    status = 'NEEDS_HUMAN_REVIEW';
  } else {
    status = 'PASSED';
  }

  const executionTimeMs = Date.now() - startTime;

  // Build lens summary
  const lensSummaryParts = resolvedLenses.map((lens, i) => {
    const result = results[i];
    if (result?.status !== 'fulfilled') return `${lens.label}: failed`;
    const lensStatus = lensStatuses[i] ?? 'unknown';
    return `${lens.label}: ${lensStatus}`;
  });

  const summary =
    mergedFindings.length > 0
      ? `Fan-out review with ${resolvedLenses.length} lenses found ${mergedFindings.length} unique finding(s). Lenses: ${lensSummaryParts.join(', ')}.`
      : `Fan-out review with ${resolvedLenses.length} lenses found no issues. Lenses: ${lensSummaryParts.join(', ')}.`;

  return {
    status,
    summary,
    findings: mergedFindings,
    staticAnalysis: {
      semgrep: { status: 'skipped', findings: [], executionTimeMs: 0 },
      trivy: { status: 'skipped', findings: [], executionTimeMs: 0 },
      cpd: { status: 'skipped', findings: [], executionTimeMs: 0 },
    },
    memoryContext,
    metadata: {
      mode: 'fan-out',
      provider: modelsUsed.length > 0 ? provider : 'none',
      model,
      tokensUsed: totalTokens,
      // R2-N01: spread only the reported sides — a one-sided split must not
      // write a measured zero for the side no voice reported.
      ...(splitReported
        ? {
            ...(inputReported ? { inputTokensUsed: totalInputTokens } : {}),
            ...(outputReported ? { outputTokensUsed: totalOutputTokens } : {}),
          }
        : {}),
      executionTimeMs,
      toolsRun: [],
      toolsSkipped: [],
      modelsUsed,
    },
  };
}
