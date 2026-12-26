/**
 * Stack-scoped negative memory for security reviews.
 *
 * When a security finding is dismissed, rejected, or refuted, this module
 * stores a compact `negative_pattern` observation keyed by stack,
 * vulnerability class, and rule/pattern. Later reviews of the same stack
 * retrieve only matching patterns and inject a short prompt block so the
 * security reviewer does not repeat the same false positive unless the
 * current diff shows distinct exploitability evidence.
 *
 * Persistence uses the existing MemoryStorage observation API so SQLite,
 * PostgreSQL, and Engram keep working without a schema change.
 */

import { createHash } from 'node:crypto';
import {
  FINDING_LEDGER_STATUS,
  type MemoryObservationDetail,
  type MemoryObservationRow,
  type MemoryStorage,
  type ReviewFinding,
  type ReviewResult,
} from '../types.js';
import { estimateTokens } from '../utils/context-levels.js';
import { detectStacks, refineStacksFromText } from '../utils/stack-detect.js';
import { stripPrivateData } from './privacy.js';

// ─── Constants ──────────────────────────────────────────────────

/** Observation type used for stack-scoped dismissed security patterns. */
export const NEGATIVE_PATTERN_OBSERVATION_TYPE = 'negative_pattern';

/** Marker written into every stored observation so search can identify it. */
export const NEGATIVE_PATTERN_KIND = 'negative_pattern';

/** Hard cap on patterns injected into a single review prompt. */
export const MAX_NEGATIVE_PATTERN_ENTRIES = 8;

/** Hard cap on the formatted prompt block, in estimated tokens. */
export const MAX_NEGATIVE_PATTERN_TOKENS = 400;

/** How many stored observations to inspect before stack filtering. */
const LIST_LIMIT = 50;

const SECURITY_CATEGORIES = new Set(['security', 'secrets', 'dependency-vulnerability']);

const MAX_REASON_LENGTH = 160;
const MAX_PATTERN_LENGTH = 120;

// ─── Types ──────────────────────────────────────────────────────

export type NegativePatternSource = 'dismissal' | 'feedback' | 'refutation';

/**
 * A dismissed security finding, keyed so later reviews of the same stack
 * can suppress the same false positive.
 */
export interface NegativePattern {
  /** Canonical stack key (`go`, `gin`, `react`, `vite`, `java`, `spring`, …). */
  stack: string;
  /** Vulnerability class (`injection`) or finding category (`security`). */
  vulnerabilityClass: string;
  /** Rule id or stable pattern key derived from the finding. */
  ruleId: string;
  /** Short normalized description of the dismissed pattern. */
  pattern: string;
  /** Brief reason the finding was discarded. */
  reason: string;
  source: NegativePatternSource;
}

export interface NegativePatternInput {
  finding?: ReviewFinding;
  stack?: string;
  stacks?: string[];
  vulnerabilityClass?: string;
  ruleId?: string;
  pattern?: string;
  reason?: string;
  source?: NegativePatternSource;
  file?: string;
  category?: string;
}

// ─── Helpers ────────────────────────────────────────────────────

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, ' ');
}

function slugify(value: string): string {
  const slug = normalizeToken(value)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return slug || 'pattern';
}

function clip(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

function hashKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/** True when the finding is a security issue (AI category or static class). */
export function isSecurityFinding(finding: ReviewFinding): boolean {
  const category = finding.category.trim().toLowerCase();
  return SECURITY_CATEGORIES.has(category) || finding.vulnerabilityType != null;
}

/**
 * True when a prior review, dismissal, or filter discarded this security
 * finding and it should become a negative pattern.
 */
export function isDismissedSecurityFinding(finding: ReviewFinding): boolean {
  if (!isSecurityFinding(finding)) return false;
  return (
    finding.ledgerStatus === FINDING_LEDGER_STATUS.refuted ||
    finding.ledgerStatus === FINDING_LEDGER_STATUS['wont-fix'] ||
    finding.aiFiltered === true
  );
}

function stacksForFinding(finding: ReviewFinding, prStacks: string[]): string[] {
  const fileStacks = refineStacksFromText(detectStacks([finding.file]), finding.file);
  if (fileStacks.length === 0) return uniqueStacks(prStacks);
  if (prStacks.length === 0) return uniqueStacks(fileStacks);
  const overlap = fileStacks.filter((stack) => prStacks.includes(stack));
  return uniqueStacks(overlap.length > 0 ? overlap : fileStacks);
}

function uniqueStacks(stacks: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const stack of stacks) {
    const key = normalizeToken(stack);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(key);
  }
  return result;
}

function vulnerabilityClassOf(finding: ReviewFinding): string {
  return finding.vulnerabilityType ?? (normalizeToken(finding.category) || 'security');
}

function ruleIdOf(finding: ReviewFinding, vulnerabilityClass: string): string {
  return `${vulnerabilityClass}:${slugify(finding.message)}`;
}

function reasonOf(finding: ReviewFinding, fallback: string): string {
  return clip(
    stripPrivateData(finding.refuteReason ?? finding.filterReason ?? fallback),
    MAX_REASON_LENGTH,
  );
}

function topicKeyFor(pattern: NegativePattern): string {
  return [
    NEGATIVE_PATTERN_KIND,
    pattern.stack,
    pattern.vulnerabilityClass,
    hashKey(`${pattern.ruleId}\n${pattern.pattern}`),
  ].join(':');
}

function serializePattern(pattern: NegativePattern): string {
  return [
    `kind: ${NEGATIVE_PATTERN_KIND}`,
    `stack: ${pattern.stack}`,
    `vulnerabilityClass: ${pattern.vulnerabilityClass}`,
    `ruleId: ${pattern.ruleId}`,
    `pattern: ${pattern.pattern}`,
    `reason: ${pattern.reason}`,
    `source: ${pattern.source}`,
  ].join('\n');
}

function readField(content: string, field: string): string | undefined {
  const match = content.match(new RegExp(`^${field}:\\s*(.+)$`, 'im'));
  return match?.[1]?.trim();
}

/**
 * Parse a stored observation back into a NegativePattern.
 * Returns null when the row is not a well-formed negative pattern.
 */
export function parseNegativePattern(
  row: Pick<MemoryObservationRow, 'type' | 'title' | 'content'> | MemoryObservationDetail,
): NegativePattern | null {
  if (
    row.type !== NEGATIVE_PATTERN_OBSERVATION_TYPE &&
    !row.content.includes(NEGATIVE_PATTERN_KIND)
  ) {
    return null;
  }

  const stack = readField(row.content, 'stack');
  const vulnerabilityClass = readField(row.content, 'vulnerabilityClass');
  const ruleId = readField(row.content, 'ruleId');
  const pattern = readField(row.content, 'pattern');
  const reason = readField(row.content, 'reason') ?? 'previously dismissed';
  const sourceRaw = readField(row.content, 'source');
  const source: NegativePatternSource =
    sourceRaw === 'dismissal' || sourceRaw === 'feedback' || sourceRaw === 'refutation'
      ? sourceRaw
      : 'refutation';

  if (!stack || !vulnerabilityClass || !ruleId || !pattern) return null;

  return {
    stack: normalizeToken(stack),
    vulnerabilityClass: normalizeToken(vulnerabilityClass),
    ruleId,
    pattern,
    reason,
    source,
  };
}

function patternIdentity(pattern: NegativePattern): string {
  return `${pattern.stack}\0${pattern.vulnerabilityClass}\0${pattern.ruleId}\0${pattern.pattern}`;
}

// ─── Extraction ─────────────────────────────────────────────────

/**
 * Build negative patterns from a dismissed / refuted security finding.
 * One pattern is emitted per stack so later retrieval can isolate stacks.
 */
export function extractNegativePatterns(
  finding: ReviewFinding,
  prStacks: string[],
  source: NegativePatternSource = 'refutation',
): NegativePattern[] {
  if (!isDismissedSecurityFinding(finding) && source === 'refutation') {
    return [];
  }
  if (!isSecurityFinding(finding)) return [];

  const stacks = stacksForFinding(finding, prStacks);
  if (stacks.length === 0) return [];

  const vulnerabilityClass = vulnerabilityClassOf(finding);
  const patternText = clip(stripPrivateData(finding.message), MAX_PATTERN_LENGTH);
  const ruleId = ruleIdOf(finding, vulnerabilityClass);
  const reason = reasonOf(
    finding,
    source === 'dismissal'
      ? 'dismissed by reviewer'
      : source === 'feedback'
        ? 'rejected in feedback'
        : 'refuted in a prior review',
  );

  return stacks.map((stack) => ({
    stack,
    vulnerabilityClass,
    ruleId,
    pattern: patternText,
    reason,
    source,
  }));
}

/**
 * Build negative patterns from an explicit dismissal or rejected feedback
 * record that may not carry a full ReviewFinding.
 */
export function extractNegativePatternsFromDismissal(
  input: NegativePatternInput,
): NegativePattern[] {
  if (input.finding) {
    return extractNegativePatterns(
      {
        ...input.finding,
        ledgerStatus: input.finding.ledgerStatus ?? FINDING_LEDGER_STATUS.refuted,
      },
      input.stacks ?? (input.stack ? [input.stack] : []),
      input.source ?? 'dismissal',
    );
  }

  const category = normalizeToken(input.category ?? input.vulnerabilityClass ?? '');
  if (category && !SECURITY_CATEGORIES.has(category) && !input.vulnerabilityClass) {
    return [];
  }

  const fileStacks = input.file ? refineStacksFromText(detectStacks([input.file]), input.file) : [];
  const stacks = uniqueStacks([
    ...(input.stacks ?? []),
    ...(input.stack ? [input.stack] : []),
    ...fileStacks,
  ]);
  if (stacks.length === 0) return [];

  const vulnerabilityClass = normalizeToken(input.vulnerabilityClass ?? category ?? 'security');
  const pattern = clip(stripPrivateData(input.pattern ?? vulnerabilityClass), MAX_PATTERN_LENGTH);
  const ruleId = input.ruleId ?? `${vulnerabilityClass}:${slugify(pattern)}`;
  const reason = clip(stripPrivateData(input.reason ?? 'dismissed by reviewer'), MAX_REASON_LENGTH);
  const source = input.source ?? 'dismissal';

  return stacks.map((stack) => ({
    stack,
    vulnerabilityClass,
    ruleId,
    pattern,
    reason,
    source,
  }));
}

// ─── Persistence ────────────────────────────────────────────────

/**
 * Persist one negative pattern through the shared MemoryStorage API.
 * Uses a stable topicKey so the same stack/class/rule upserts in place.
 */
export async function persistNegativePattern(
  storage: MemoryStorage,
  project: string,
  pattern: NegativePattern,
): Promise<void> {
  const sanitized: NegativePattern = {
    ...pattern,
    stack: normalizeToken(pattern.stack),
    vulnerabilityClass: normalizeToken(pattern.vulnerabilityClass),
    pattern: clip(stripPrivateData(pattern.pattern), MAX_PATTERN_LENGTH),
    reason: clip(stripPrivateData(pattern.reason), MAX_REASON_LENGTH),
  };

  await storage.saveObservation({
    project,
    type: NEGATIVE_PATTERN_OBSERVATION_TYPE,
    title: `[NEGATIVE_PATTERN] [${sanitized.stack}] ${sanitized.vulnerabilityClass}: ${sanitized.ruleId}`,
    content: serializePattern(sanitized),
    topicKey: topicKeyFor(sanitized),
    filePaths: [],
    severity: 'info',
  });
}

/**
 * Extract and persist negative patterns from a completed review.
 * Captures security findings that were refuted, marked wont-fix, or
 * filtered as likely false positives. Never throws.
 */
export async function persistNegativePatternsFromReview(
  storage: MemoryStorage,
  project: string,
  stacks: string[],
  result: ReviewResult,
): Promise<void> {
  try {
    if (!storage) return;

    const extracted = result.findings.flatMap((finding) =>
      extractNegativePatterns(finding, stacks, 'refutation'),
    );
    if (extracted.length === 0) return;

    const seen = new Set<string>();
    for (const pattern of extracted) {
      const key = patternIdentity(pattern);
      if (seen.has(key)) continue;
      seen.add(key);
      await persistNegativePattern(storage, project, pattern);
    }
  } catch (error) {
    console.warn(
      '[ghagga] Failed to persist negative security patterns (non-fatal):',
      error instanceof Error ? error.message : String(error),
    );
  }
}

// ─── Retrieval ──────────────────────────────────────────────────

async function loadStoredPatterns(
  storage: MemoryStorage,
  project: string,
): Promise<NegativePattern[]> {
  const parsed: NegativePattern[] = [];
  const seen = new Set<string>();

  const consider = (
    row: Pick<MemoryObservationRow, 'type' | 'title' | 'content'> | MemoryObservationDetail,
  ) => {
    const pattern = parseNegativePattern(row);
    if (!pattern) return;
    const key = patternIdentity(pattern);
    if (seen.has(key)) return;
    seen.add(key);
    parsed.push(pattern);
  };

  if (typeof storage.listObservations === 'function') {
    try {
      const listed = await storage.listObservations({
        project,
        type: NEGATIVE_PATTERN_OBSERVATION_TYPE,
        limit: LIST_LIMIT,
      });
      if (Array.isArray(listed)) {
        for (const row of listed) consider(row);
      }
    } catch {
      // Incomplete test doubles and degraded backends fall through to search.
    }
  }

  if (parsed.length === 0 && typeof storage.searchObservations === 'function') {
    try {
      const found = await storage.searchObservations(project, NEGATIVE_PATTERN_KIND, {
        limit: LIST_LIMIT,
        type: NEGATIVE_PATTERN_OBSERVATION_TYPE,
      });
      if (Array.isArray(found)) {
        for (const row of found) consider(row);
      }
    } catch {
      // Search is optional once listing already failed or returned nothing.
    }
  }

  return parsed;
}

/**
 * Retrieve negative patterns that belong to the stacks detected on the
 * current PR. Patterns from a different stack are dropped.
 */
export async function searchNegativePatternsForStacks(
  storage: MemoryStorage,
  project: string,
  stacks: string[],
): Promise<NegativePattern[]> {
  try {
    if (!storage) return [];
    const wanted = new Set(uniqueStacks(stacks));
    if (wanted.size === 0) return [];

    const stored = await loadStoredPatterns(storage, project);
    return stored
      .filter((pattern) => wanted.has(pattern.stack))
      .slice(0, MAX_NEGATIVE_PATTERN_ENTRIES);
  } catch (error) {
    console.warn(
      '[ghagga] Negative pattern search failed (degrading gracefully):',
      error instanceof Error ? error.message : String(error),
    );
    return [];
  }
}

// ─── Prompt formatting ──────────────────────────────────────────

/**
 * Render stack-filtered negative patterns as a prompt block.
 * Enforces both the entry cap and the token cap so the security
 * reviewer prompt cannot grow without bound.
 */
export function formatNegativePatternContext(
  patterns: NegativePattern[],
  stacks: string[],
): string {
  if (patterns.length === 0) return '';

  const stackLabel = uniqueStacks(stacks).join(', ') || 'this stack';
  const header = [
    '## Previously dismissed security patterns for this stack',
    '',
    `These security patterns were discarded before on stack(s): ${stackLabel}.`,
    'They are known false positives for this stack. Do NOT report them again unless the current diff shows concrete, distinct exploitability evidence.',
    '',
  ];

  const selected: string[] = [];
  for (const pattern of patterns.slice(0, MAX_NEGATIVE_PATTERN_ENTRIES)) {
    const line = `- [${pattern.stack}] ${pattern.vulnerabilityClass} / ${pattern.ruleId}: ${pattern.pattern} (${pattern.reason})`;
    const candidate = [...header, ...selected, line, ''].join('\n');
    if (estimateTokens(candidate) > MAX_NEGATIVE_PATTERN_TOKENS) break;
    selected.push(line);
  }

  if (selected.length === 0) return '';
  return [...header, ...selected, ''].join('\n');
}

/**
 * Search + format in one call for pipeline injection.
 * Returns an empty string when nothing relevant is stored.
 */
export async function buildNegativePatternPrompt(
  storage: MemoryStorage,
  project: string,
  stacks: string[],
): Promise<string> {
  const patterns = await searchNegativePatternsForStacks(storage, project, stacks);
  return formatNegativePatternContext(patterns, stacks);
}
