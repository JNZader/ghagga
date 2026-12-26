/**
 * Deterministic sibling-variant search for confirmed security findings.
 *
 * After evidence and refutation filters, a high or critical security
 * finding can seed a scan of the remaining diff hunks. Signatures come
 * from the seed's sink, helper, dangerous pattern, or static rule — never
 * from an extra model call. Matches are capped so a noisy pattern cannot
 * flood the review.
 */

import type { CodeIntelResult } from '../code-intel/types.js';
import { parseUnifiedDiff } from '../diff/parse.js';
import type { DiffHunk } from '../diff/types.js';
import { FINDING_LEDGER_STATUS, type ReviewFinding, type VulnerabilityType } from '../types.js';
import { mapFindingToVulnerabilityType } from './map-static-vulnerability.js';
import { isSecurityLensName } from './vulnerability-types.js';

/** Default cap on sibling variants appended to one review. */
export const DEFAULT_MAX_SECURITY_VARIANTS = 8;

/** Source stamp for findings produced by this module. */
export const VARIANT_SEARCH_SOURCE = 'variant-search';

const TEST_PATH = /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[^/]+$/i;

const CALL_RE = /\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*\(/g;
const BACKTICK_RE = /`([^`\n]{2,80})`/g;
const RULE_PREFIX_RE = /^([A-Za-z][\w./:-]{2,80})\s*:/;
const IDENT_RE = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

const DANGEROUS_SINKS = new Set([
  'eval',
  'Function',
  'exec',
  'execSync',
  'execFile',
  'execFileSync',
  'spawn',
  'spawnSync',
  'system',
  'popen',
  'execl',
  'execlp',
  'innerHTML',
  'outerHTML',
  'insertAdjacentHTML',
  'dangerouslySetInnerHTML',
  'document.write',
  'pickle.loads',
  'yaml.load',
  'yaml.unsafe_load',
  'unserialize',
  'child_process',
  'os.system',
  'subprocess.call',
  'subprocess.Popen',
  'subprocess.check_output',
  'Runtime.exec',
]);

const DANGEROUS_TOKENS = new Set([
  ...DANGEROUS_SINKS,
  'innerHTML',
  'outerHTML',
  'dangerouslySetInnerHTML',
]);

const GENERIC_NAMES = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'function',
  'return',
  'const',
  'let',
  'var',
  'new',
  'typeof',
  'void',
  'await',
  'async',
  'map',
  'filter',
  'reduce',
  'forEach',
  'then',
  'log',
  'info',
  'warn',
  'error',
  'debug',
  'get',
  'set',
  'run',
  'call',
  'apply',
  'bind',
  'push',
  'pop',
  'slice',
  'split',
  'join',
  'parse',
  'stringify',
  'require',
  'import',
  'export',
  'default',
  'from',
  'type',
  'string',
  'number',
  'boolean',
  'object',
  'array',
  'promise',
  'json',
  'data',
  'user',
  'input',
  'value',
  'result',
  'query',
  'request',
  'response',
  'params',
  'body',
  'console',
  'process',
  'window',
  'document',
  'module',
  'exports',
  'length',
  'toString',
  'valueOf',
  'constructor',
  'helper',
  'index',
  'main',
  'init',
  'start',
  'handle',
  'handler',
  'render',
  'create',
  'update',
  'delete',
  'find',
  'read',
  'write',
  'open',
  'close',
  'send',
  'fetch',
]);

const RULE_SINK_HINTS: Array<{ pattern: RegExp; sinks: string[] }> = [
  { pattern: /eval/i, sinks: ['eval'] },
  { pattern: /innerhtml|xss|html-inject/i, sinks: ['innerHTML', 'dangerouslySetInnerHTML'] },
  {
    pattern: /command-injection|subprocess-shell|os-command/i,
    sinks: ['exec', 'execSync', 'spawn', 'system', 'popen'],
  },
  { pattern: /pickle|insecure-deserialize/i, sinks: ['pickle.loads', 'yaml.load', 'unserialize'] },
  { pattern: /child[-_]?process/i, sinks: ['exec', 'execSync', 'spawn'] },
];

export type VariantSignatureKind = 'sink' | 'helper' | 'pattern' | 'rule';

export interface VariantSignature {
  kind: VariantSignatureKind;
  value: string;
  match: 'call' | 'token';
}

export interface DiffScanLine {
  file: string;
  line: number;
  content: string;
  added: boolean;
}

export interface VariantSearchInput {
  findings: readonly ReviewFinding[];
  diff: string;
  maxVariants?: number;
  codeIntelResults?: readonly CodeIntelResult[];
}

interface SeedContext {
  finding: ReviewFinding;
  signatures: VariantSignature[];
  vulnerabilityType?: VulnerabilityType;
  seedLabel: string;
}

function isHighOrCritical(finding: ReviewFinding): boolean {
  return finding.severity === 'critical' || finding.severity === 'high';
}

function findingText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function findingCategory(finding: ReviewFinding): string {
  return findingText(finding.category).trim().toLowerCase();
}

function isSecurityFinding(finding: ReviewFinding): boolean {
  const category = findingCategory(finding);
  if (category === 'dependency-vulnerability') return false;
  if (category === 'security' || category === 'secrets') return true;
  if (finding.vulnerabilityType) return true;
  if (finding.lens && isSecurityLensName(finding.lens)) return true;
  return false;
}

function isConfirmedSeed(finding: ReviewFinding): boolean {
  if (!isHighOrCritical(finding)) return false;
  if (!isSecurityFinding(finding)) return false;
  if (finding.ledgerStatus === FINDING_LEDGER_STATUS.refuted) return false;
  if (finding.aiFiltered === true) return false;
  if (finding.source === VARIANT_SEARCH_SOURCE) return false;
  return true;
}

function locationKey(file: string, line: number | undefined): string {
  return `${file}:${typeof line === 'number' ? line : ''}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function leafName(value: string): string {
  const parts = value.split('.');
  return parts[parts.length - 1] ?? value;
}

function isGenericName(value: string): boolean {
  return GENERIC_NAMES.has(value) || GENERIC_NAMES.has(leafName(value));
}

function isDangerous(value: string): boolean {
  return DANGEROUS_TOKENS.has(value) || DANGEROUS_TOKENS.has(leafName(value));
}

/**
 * Walk a unified diff and collect new-side lines with 1-based numbers.
 * Deleted files and binary sections contribute nothing.
 */
export function collectDiffScanLines(diff: string): DiffScanLine[] {
  const parsed = parseUnifiedDiff(diff);
  const lines: DiffScanLine[] = [];
  for (const file of parsed.files) {
    if (file.isDeleted || file.isBinary) continue;
    const path = file.path;
    for (const hunk of file.hunks) {
      collectHunkLines(path, hunk, lines);
    }
  }
  return lines;
}

function collectHunkLines(file: string, hunk: DiffHunk, out: DiffScanLine[]): void {
  let newLine = hunk.newStart;
  for (const hunkLine of hunk.lines) {
    if (hunkLine.prefix === '\\') continue;
    if (hunkLine.prefix === '-') continue;
    out.push({
      file,
      line: newLine,
      content: hunkLine.content,
      added: hunkLine.prefix === '+',
    });
    newLine += 1;
  }
}

function lineAt(
  lines: readonly DiffScanLine[],
  file: string,
  line: number | undefined,
): DiffScanLine | undefined {
  if (typeof line !== 'number') return undefined;
  return lines.find((entry) => entry.file === file && entry.line === line);
}

function addSignature(
  signatures: VariantSignature[],
  seen: Set<string>,
  signature: VariantSignature,
): void {
  const value = signature.value.trim();
  if (!value) return;
  if (!IDENT_RE.test(value) && !DANGEROUS_TOKENS.has(value)) return;
  if (!isDangerous(value) && isGenericName(value)) return;
  if (!isDangerous(value) && !value.includes('.') && leafName(value).length < 4) return;
  const key = `${signature.match}:${value}`;
  if (seen.has(key)) return;
  seen.add(key);
  signatures.push({ ...signature, value });
}

function extractCalls(text: string): string[] {
  const calls: string[] = [];
  CALL_RE.lastIndex = 0;
  let match = CALL_RE.exec(text);
  while (match) {
    if (match[1]) calls.push(match[1]);
    match = CALL_RE.exec(text);
  }
  return calls;
}

function extractDangerousTokens(text: string): string[] {
  const found: string[] = [];
  for (const token of DANGEROUS_TOKENS) {
    const re = new RegExp(`\\b${escapeRegExp(token)}\\b`);
    if (re.test(text)) found.push(token);
  }
  return found;
}

function signaturesFromCode(text: string, kind: VariantSignatureKind): VariantSignature[] {
  const signatures: VariantSignature[] = [];
  const seen = new Set<string>();
  for (const call of extractCalls(text)) {
    addSignature(signatures, seen, {
      kind: isDangerous(call) ? 'sink' : kind,
      value: call,
      match: 'call',
    });
  }
  for (const token of extractDangerousTokens(text)) {
    addSignature(signatures, seen, {
      kind: 'sink',
      value: token,
      match: 'token',
    });
  }
  return signatures;
}

function signaturesFromMessage(message: string): VariantSignature[] {
  const signatures: VariantSignature[] = [];
  const seen = new Set<string>();
  BACKTICK_RE.lastIndex = 0;
  let tick = BACKTICK_RE.exec(message);
  while (tick) {
    const raw = tick[1]?.trim() ?? '';
    const wantsCall = raw.includes('(');
    const call = raw.replace(/\(\s*\)$/, '');
    if (IDENT_RE.test(call) || DANGEROUS_TOKENS.has(call)) {
      addSignature(signatures, seen, {
        kind: isDangerous(call) ? 'sink' : 'helper',
        value: call,
        match: wantsCall || isDangerous(call) ? 'call' : 'token',
      });
    }
    tick = BACKTICK_RE.exec(message);
  }
  for (const token of extractDangerousTokens(message)) {
    addSignature(signatures, seen, { kind: 'pattern', value: token, match: 'token' });
  }
  for (const call of extractCalls(message)) {
    addSignature(signatures, seen, {
      kind: isDangerous(call) ? 'sink' : 'helper',
      value: call,
      match: 'call',
    });
  }
  return signatures;
}

function extractRuleId(finding: ReviewFinding): string | undefined {
  const fromMessage = RULE_PREFIX_RE.exec(findingText(finding.message))?.[1];
  if (fromMessage && /[./_-]/.test(fromMessage)) return fromMessage;
  if (finding.source !== 'ai' && finding.id && /[./_-]/.test(finding.id)) return finding.id;
  return undefined;
}

function signaturesFromRule(ruleId: string): VariantSignature[] {
  const signatures: VariantSignature[] = [];
  const seen = new Set<string>();
  for (const hint of RULE_SINK_HINTS) {
    if (!hint.pattern.test(ruleId)) continue;
    for (const sink of hint.sinks) {
      addSignature(signatures, seen, { kind: 'rule', value: sink, match: 'token' });
    }
  }
  return signatures;
}

function signaturesFromCodeIntel(
  finding: ReviewFinding,
  seedText: string,
  results: readonly CodeIntelResult[] | undefined,
): VariantSignature[] {
  if (!results || results.length === 0) return [];
  const signatures: VariantSignature[] = [];
  const seen = new Set<string>();
  for (const result of results) {
    if (result.file !== findingText(finding.file)) continue;
    for (const callee of result.callees) {
      if (!seedText.includes(callee.symbol)) continue;
      addSignature(signatures, seen, {
        kind: 'helper',
        value: callee.symbol,
        match: 'call',
      });
    }
  }
  return signatures;
}

/**
 * Extract scan signatures from a confirmed finding and the diff lines
 * around its location and sink. Returns an empty list when nothing
 * specific enough is present.
 */
export function extractVariantSignatures(
  finding: ReviewFinding,
  lines: readonly DiffScanLine[],
  codeIntelResults?: readonly CodeIntelResult[],
): VariantSignature[] {
  const signatures: VariantSignature[] = [];
  const seen = new Set<string>();
  const seedLine = lineAt(lines, findingText(finding.file), finding.line);
  const sink = finding.securityTrace?.sink;
  const sinkLine = sink ? lineAt(lines, sink.file, sink.line) : undefined;

  const pushAll = (items: VariantSignature[]) => {
    for (const item of items) addSignature(signatures, seen, item);
  };

  if (sinkLine) pushAll(signaturesFromCode(sinkLine.content, 'sink'));
  if (seedLine) pushAll(signaturesFromCode(seedLine.content, 'helper'));
  pushAll(
    signaturesFromMessage(`${findingText(finding.message)}\n${findingText(finding.suggestion)}`),
  );

  const ruleId = extractRuleId(finding);
  if (ruleId) pushAll(signaturesFromRule(ruleId));

  const seedText = `${seedLine?.content ?? ''}\n${sinkLine?.content ?? ''}`;
  pushAll(signaturesFromCodeIntel(finding, seedText, codeIntelResults));

  return signatures;
}

function relatedFiles(
  seedFile: string,
  results: readonly CodeIntelResult[] | undefined,
): Set<string> {
  const related = new Set<string>();
  if (!results) return related;
  for (const result of results) {
    if (result.file === seedFile) {
      for (const caller of result.callers) related.add(caller.file);
      for (const callee of result.callees) related.add(callee.file);
    }
    const touchesSeed =
      result.callers.some((ref) => ref.file === seedFile) ||
      result.callees.some((ref) => ref.file === seedFile);
    if (touchesSeed) related.add(result.file);
  }
  related.delete(seedFile);
  return related;
}

function signatureMatches(content: string, signature: VariantSignature): boolean {
  if (signature.match === 'call') {
    const re = new RegExp(`\\b${escapeRegExp(signature.value)}\\s*\\(`);
    if (re.test(content)) return true;
    if (isDangerous(signature.value)) {
      return new RegExp(`\\b${escapeRegExp(signature.value)}\\b`).test(content);
    }
    return false;
  }
  return new RegExp(`\\b${escapeRegExp(signature.value)}\\b`).test(content);
}

function vulnerabilityClassOf(finding: ReviewFinding): VulnerabilityType | undefined {
  if (finding.vulnerabilityType) return finding.vulnerabilityType;
  if (typeof finding.category !== 'string' || typeof finding.message !== 'string') {
    return undefined;
  }
  return mapFindingToVulnerabilityType(finding);
}

function seedLabelOf(finding: ReviewFinding): string {
  if (finding.id?.trim()) return finding.id.trim();
  const file = findingText(finding.file);
  if (typeof finding.line === 'number') return `${file}:${finding.line}`;
  return file;
}

function occupiedLocations(findings: readonly ReviewFinding[]): Set<string> {
  const occupied = new Set<string>();
  for (const finding of findings) {
    occupied.add(locationKey(findingText(finding.file), finding.line));
  }
  return occupied;
}

function buildVariantFinding(
  seed: SeedContext,
  line: DiffScanLine,
  signature: VariantSignature,
  index: number,
): ReviewFinding {
  const vuln = seed.vulnerabilityType ?? 'security';
  const id = `variant-${String(index).padStart(3, '0')}`;
  return {
    id,
    severity: seed.finding.severity,
    category: findingCategory(seed.finding) === 'secrets' ? 'secrets' : 'security',
    vulnerabilityType: seed.vulnerabilityType,
    file: line.file,
    line: line.line,
    location: `${line.file}:${line.line}`,
    message: `Variant of ${seed.seedLabel} (${vuln}): same ${signature.kind} \`${signature.value}\` also appears in this hunk.`,
    evidence: `Matched ${signature.kind} ${signature.value} from seed ${seed.seedLabel} (${vuln}).`,
    suggestion: seed.finding.suggestion,
    source: VARIANT_SEARCH_SOURCE,
    lens: seed.finding.lens,
    groupId: seed.finding.groupId ?? seed.finding.id ?? seed.seedLabel,
    ledgerStatus: FINDING_LEDGER_STATUS.open,
  };
}

function orderedScanLines(lines: readonly DiffScanLine[], related: Set<string>): DiffScanLine[] {
  if (related.size === 0) return [...lines];
  const preferred: DiffScanLine[] = [];
  const rest: DiffScanLine[] = [];
  for (const line of lines) {
    if (related.has(line.file)) preferred.push(line);
    else rest.push(line);
  }
  return [...preferred, ...rest];
}

function resolveMaxVariants(maxVariants: number | undefined): number {
  if (maxVariants === undefined) return DEFAULT_MAX_SECURITY_VARIANTS;
  if (!Number.isFinite(maxVariants)) return DEFAULT_MAX_SECURITY_VARIANTS;
  return Math.max(0, Math.floor(maxVariants));
}

/**
 * Append sibling variants of confirmed high/critical security findings.
 * The original findings array is preserved in order; variants follow.
 */
export function appendSecurityVariants(input: VariantSearchInput): ReviewFinding[] {
  const maxVariants = resolveMaxVariants(input.maxVariants);
  const original = [...input.findings];
  if (maxVariants === 0) return original;

  const lines = collectDiffScanLines(input.diff);
  if (lines.length === 0) return original;

  const occupied = occupiedLocations(original);
  const variants: ReviewFinding[] = [];

  for (const finding of original) {
    if (variants.length >= maxVariants) break;
    if (!isConfirmedSeed(finding)) continue;
    if (!findingText(finding.file)) continue;

    const signatures = extractVariantSignatures(finding, lines, input.codeIntelResults);
    if (signatures.length === 0) continue;

    const seed: SeedContext = {
      finding,
      signatures,
      vulnerabilityType: vulnerabilityClassOf(finding),
      seedLabel: seedLabelOf(finding),
    };
    const related = relatedFiles(findingText(finding.file), input.codeIntelResults);
    const scanLines = orderedScanLines(lines, related);

    for (const line of scanLines) {
      if (variants.length >= maxVariants) break;
      if (!line.added) continue;
      if (TEST_PATH.test(line.file)) continue;
      const key = locationKey(line.file, line.line);
      if (occupied.has(key)) continue;
      if (line.file === finding.file && line.line === finding.line) continue;

      const matched = signatures.find((signature) => signatureMatches(line.content, signature));
      if (!matched) continue;

      occupied.add(key);
      variants.push(buildVariantFinding(seed, line, matched, variants.length + 1));
    }
  }

  return variants.length === 0 ? original : [...original, ...variants];
}
