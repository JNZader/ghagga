/**
 * Post-patch re-review of security suggestions.
 *
 * Before a security finding is published, each suggested fix is checked
 * to confirm it actually mitigates the reported vector, does not introduce
 * a known unsafe pattern, and stays structurally coherent with the original
 * block. A suggestion that fails is replaced with a human-review marker.
 * The original finding is kept.
 *
 * The deterministic checker always runs. When recursive review is enabled,
 * an optional LLM hook can reject a suggestion the deterministic pass kept.
 * Failures never throw: the review continues with the findings unchanged
 * only if the checker itself crashes.
 */

import type { GenerateTextFn } from '../providers/generate-fn.js';
import type { ReviewFinding, VulnerabilityType } from '../types.js';
import { runWithConcurrency } from '../utils/concurrency.js';
import { isVulnerabilityType } from './vulnerability-types.js';

/** Prefix written onto a suggestion that failed re-review. */
export const HUMAN_REVIEW_SUGGESTION_PREFIX = 'Needs human review:';

export const HUMAN_REVIEW_SUGGESTION =
  'Needs human review: the suggested security fix did not pass re-review. Do not apply it as-is.';

export type SecuritySuggestionVerdict = 'accepted' | 'rejected';

export interface SecuritySuggestionCheck {
  verdict: SecuritySuggestionVerdict;
  reasons: string[];
}

export interface SecuritySuggestionCheckInput {
  finding: ReviewFinding;
  suggestion?: string;
  /** Optional original vulnerable block used for structural comparison. */
  originalBlock?: string;
}

const SECURITY_CATEGORIES = new Set(['security', 'secrets', 'dependency-vulnerability']);

const SQL_SINK =
  /(?:(?:SELECT|INSERT|UPDATE|DELETE|DROP)\b[\s\S]{0,80}(?:\$\{|\+\s*[A-Za-z_]|['"`]\s*\+)|(?:query|execute|executemany|raw)\s*\(\s*(?:[`'"][^`'"]*[`'"]\s*\+|`[^`]*\$\{))/i;

const SQL_MITIGATION =
  /\b(?:parameteri[sz]ed|prepared statements?|bound parameters?|bind(?:ing)?(?:\s+parameters?)?|placeholders?)\b|\$\d+|\?|:[A-Za-z_][\w]*/i;

const SQL_POSITIVE_BINDING =
  /(?:\$\d+|\?|:[A-Za-z_][\w]*|%\s*s|\b(?:parameteri[sz]ed|prepared statements?|bound parameters?|bind(?:ing)?)\b|\.(?:query|execute|executemany)\s*\([^)]+,\s*(?:\[|\())/i;

const SHELL_SINK =
  /(?:\b(?:exec|execSync|spawn|spawnSync|execFileSync)\s*\(\s*(?:[`'"][^`'"]*[`'"]\s*\+|`[^`]*\$\{)|child_process[\s\S]{0,40}(?:exec|spawn)\s*\()/i;

const SHELL_MITIGATION =
  /\b(?:execFile|spawn)\s*\(\s*['"][^'"]+['"]\s*,\s*\[|\ballow-?list|\bargument array\b|\bwithout a shell\b/i;

const EVAL_SINK = /\b(?:eval|Function)\s*\(|\bnew\s+Function\s*\(/;

const EVAL_MITIGATION = /\b(?:JSON\.parse|safe(?:ly)? parse|do not eval|without eval)\b/i;

const XSS_SINK = /\b(?:innerHTML|outerHTML|dangerouslySetInnerHTML|document\.write|v-html)\b/;

const XSS_MITIGATION = /\b(?:textContent|innerText|escape(?:Html)?|sanitiz(?:e|er)|DOMPurify)\b/i;

const TLS_DISABLED =
  /rejectUnauthorized\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0|strictSSL\s*:\s*false|InsecureSkipVerify\s*:\s*true/i;

const AUTH_DISABLED =
  /\b(?:verify|requireAuth|authentication)\s*[:=]\s*false\b|\balgorithms?\s*:\s*\[\s*['"]none['"]|\bignoreExpiration\s*:\s*true\b|\bjwt\.decode\s*\(/i;

const AUTH_MITIGATION =
  /\b(?:jwt\.verify|verify(?:\s+the)?\s+(?:token|signature)|algorithms?\s*:\s*\[|requireAuth|authori[sz]e)\b/i;

const GENERIC_MITIGATION =
  /\b(?:sanitiz|validat|escap|allow-?list|parameteri[sz]|prepared statement|bound parameter|authori[sz]|authenticat|least privilege)\w*/i;

const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)(?:[+*]|\{\d+,?\d*\})/;

const REGEX_LITERAL_RE = /\/(?:\\.|\[(?:\\.|[^\]])*\]|[^/\\\n])+\/[gimsuy]*/g;
const NEW_REGEXP_RE = /new\s+RegExp\s*\(\s*(['"`])([\s\S]*?)\1/g;

/** Max concurrent LLM suggestion re-review calls. */
export const SUGGESTION_REREVIEW_CONCURRENCY = 3;

/** Max security suggestions sent to the optional LLM verifier. */
export const SUGGESTION_REREVIEW_LLM_CAP = 20;

interface AntiPattern {
  id: string;
  pattern: RegExp;
}

const NEW_ANTI_PATTERNS: AntiPattern[] = [
  { id: 'eval', pattern: EVAL_SINK },
  { id: 'sql-interpolation', pattern: SQL_SINK },
  { id: 'shell-interpolation', pattern: SHELL_SINK },
  { id: 'tls-verification-disabled', pattern: TLS_DISABLED },
  { id: 'auth-verification-disabled', pattern: AUTH_DISABLED },
  { id: 'vulnerable-regex', pattern: NESTED_QUANTIFIER },
  { id: 'unsafe-html-sink', pattern: XSS_SINK },
];

interface VectorSpec {
  id: string;
  sink: RegExp;
  mitigation: RegExp;
}

const INJECTION_VECTORS: VectorSpec[] = [
  { id: 'sql-injection', sink: SQL_SINK, mitigation: SQL_MITIGATION },
  { id: 'command-injection', sink: SHELL_SINK, mitigation: SHELL_MITIGATION },
  { id: 'eval', sink: EVAL_SINK, mitigation: EVAL_MITIGATION },
  { id: 'xss', sink: XSS_SINK, mitigation: XSS_MITIGATION },
];

/** True when a suggestion is already the human-review marker. */
export function isHumanReviewSuggestion(suggestion: string | undefined): boolean {
  return typeof suggestion === 'string' && suggestion.startsWith(HUMAN_REVIEW_SUGGESTION_PREFIX);
}

/** True when the finding is a security issue that can carry a suggested fix. */
export function isSecuritySuggestionFinding(finding: ReviewFinding): boolean {
  const category = finding.category?.trim().toLowerCase() ?? '';
  if (SECURITY_CATEGORIES.has(category)) return true;
  if (finding.vulnerabilityType && isVulnerabilityType(finding.vulnerabilityType)) return true;
  const lens = finding.lens?.trim().toLowerCase() ?? '';
  return lens === 'security' || lens.startsWith('security-');
}

function looksLikeCode(text: string): boolean {
  return /[{};=]|=>|\b(?:const|let|var|function|return|import)\b/.test(text);
}

function extractSuggestionBody(suggestion: string): string {
  const fenced = /```(?:suggestion)?\n([\s\S]*?)```/.exec(suggestion);
  return (fenced?.[1] ?? suggestion).trim();
}

function originalBlockFromFinding(finding: ReviewFinding, explicit?: string): string | undefined {
  if (explicit && explicit.trim().length > 0) return explicit;
  if (finding.evidence && looksLikeCode(finding.evidence)) return finding.evidence;
  return undefined;
}

function classifyVectors(finding: ReviewFinding): VectorSpec[] {
  const text = `${finding.message}\n${finding.evidence ?? ''}\n${finding.vulnerabilityType ?? ''}`;
  const matched = INJECTION_VECTORS.filter(
    (vector) =>
      vector.sink.test(text) ||
      new RegExp(`\\b${vector.id.replace('-', '[- ]?')}\\b`, 'i').test(text),
  );
  if (matched.length > 0) return matched;

  const type = finding.vulnerabilityType;
  if (type === 'injection') return INJECTION_VECTORS;
  if (type === 'jwt' || type === 'authz') {
    return [{ id: type, sink: AUTH_DISABLED, mitigation: AUTH_MITIGATION }];
  }
  if (type === 'ssrf') {
    return [
      {
        id: 'ssrf',
        sink: /\b(?:fetch|axios|http\.get|request)\s*\(\s*(?:[`'"][^`'"]*[`'"]\s*\+|`[^`]*\$\{|[A-Za-z_]\w*)/i,
        mitigation: /\b(?:allow-?list|validate(?:d)? url|URL\(|hostname)\b/i,
      },
    ];
  }
  return [];
}

function findingMentions(finding: ReviewFinding, pattern: RegExp): boolean {
  return pattern.test(`${finding.message}\n${finding.evidence ?? ''}\n${finding.suggestion ?? ''}`);
}

function unbalancedDelimiters(text: string): boolean {
  const pairs: Array<[string, string]> = [
    ['(', ')'],
    ['[', ']'],
    ['{', '}'],
  ];
  for (const [open, close] of pairs) {
    let depth = 0;
    for (const char of text) {
      if (char === open) depth += 1;
      if (char === close) depth -= 1;
      if (depth < 0) return true;
    }
    if (depth !== 0) return true;
  }
  return false;
}

function unclosedQuotes(text: string): boolean {
  let quote: '"' | "'" | '`' | null = null;
  let escaped = false;
  for (const char of text) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === '\\' && quote !== null) {
      escaped = true;
      continue;
    }
    if (quote === null && (char === '"' || char === "'" || char === '`')) {
      quote = char;
      continue;
    }
    if (quote !== null && char === quote) quote = null;
  }
  return quote !== null;
}

function identifiers(text: string): Set<string> {
  return new Set(
    (text.match(/\b[A-Za-z_][A-Za-z0-9_]{2,}\b/g) ?? []).map((id) => id.toLowerCase()),
  );
}

function structurallyCoherent(suggestion: string, originalBlock: string | undefined): string[] {
  const reasons: string[] = [];
  if (suggestion.length === 0) {
    reasons.push('empty suggestion');
    return reasons;
  }
  if (looksLikeCode(suggestion)) {
    if (unbalancedDelimiters(suggestion)) reasons.push('unbalanced delimiters');
    if (unclosedQuotes(suggestion)) reasons.push('unclosed string or template literal');
  }
  if (originalBlock && originalBlock.trim() === suggestion.trim()) {
    reasons.push('suggestion repeats the original vulnerable block');
  }
  if (originalBlock && looksLikeCode(originalBlock) && looksLikeCode(suggestion)) {
    const originalIds = identifiers(originalBlock);
    const suggestedIds = identifiers(suggestion);
    let overlap = 0;
    for (const id of suggestedIds) {
      if (originalIds.has(id)) overlap += 1;
    }
    if (originalIds.size >= 3 && suggestedIds.size >= 3 && overlap === 0) {
      reasons.push('suggestion is structurally unrelated to the original block');
    }
  }
  return reasons;
}

function codeLikeSuggestionText(suggestion: string): string {
  if (looksLikeCode(suggestion)) {
    return suggestion
      .split('\n')
      .filter((line) => looksLikeCode(line) || /[{};=]|=>/.test(line))
      .join('\n');
  }
  return '';
}

function negatedSinkMention(suggestion: string, sink: RegExp): boolean {
  const negated =
    /\b(?:instead of|avoid|do not|don't|never|without|rather than|stop using)\b[\s\S]{0,40}/i;
  if (!negated.test(suggestion)) return false;
  const stripped = suggestion.replace(
    /\b(?:instead of|avoid|do not|don't|never|without|rather than|stop using)\b[\s\S]{0,60}/gi,
    ' ',
  );
  return !sink.test(stripped);
}

function regexBodies(suggestion: string): string[] {
  const bodies: string[] = [];
  REGEX_LITERAL_RE.lastIndex = 0;
  let match = REGEX_LITERAL_RE.exec(suggestion);
  while (match) {
    bodies.push(match[0] ?? '');
    match = REGEX_LITERAL_RE.exec(suggestion);
  }
  NEW_REGEXP_RE.lastIndex = 0;
  match = NEW_REGEXP_RE.exec(suggestion);
  while (match) {
    bodies.push(match[2] ?? '');
    match = NEW_REGEXP_RE.exec(suggestion);
  }
  return bodies;
}

function hasVulnerableRegex(suggestion: string): boolean {
  return regexBodies(suggestion).some((body) => NESTED_QUANTIFIER.test(body));
}

function mitigationReasons(finding: ReviewFinding, suggestion: string): string[] {
  const reasons: string[] = [];
  const vectors = classifyVectors(finding);
  const codeLike = looksLikeCode(suggestion);
  const codeText = codeLikeSuggestionText(suggestion);

  for (const vector of vectors) {
    const sinkHaystack = codeLike ? codeText || suggestion : suggestion;
    if (vector.sink.test(sinkHaystack) && !negatedSinkMention(suggestion, vector.sink)) {
      reasons.push(`suggestion still contains the ${vector.id} sink`);
    } else if (
      vector.id === 'sql-injection' &&
      codeLike &&
      !SQL_POSITIVE_BINDING.test(suggestion)
    ) {
      reasons.push('suggestion does not mitigate the sql-injection vector');
    } else if (
      codeLike &&
      !vector.mitigation.test(suggestion) &&
      vector.sink.test(finding.message)
    ) {
      // Code that dropped the sink is acceptable when the original message named it.
    } else if (
      !codeLike &&
      !vector.mitigation.test(suggestion) &&
      !GENERIC_MITIGATION.test(suggestion)
    ) {
      reasons.push(`suggestion does not mitigate the ${vector.id} vector`);
    }
  }

  if (vectors.length === 0 && finding.vulnerabilityType) {
    if (
      !codeLike &&
      !GENERIC_MITIGATION.test(suggestion) &&
      !typeMitigation(finding.vulnerabilityType, suggestion)
    ) {
      reasons.push(`suggestion does not mitigate the ${finding.vulnerabilityType} finding`);
    }
  }

  return reasons;
}

function typeMitigation(type: VulnerabilityType, suggestion: string): boolean {
  switch (type) {
    case 'jwt':
    case 'authz':
      return AUTH_MITIGATION.test(suggestion);
    case 'csrf':
      return /\b(?:csrf|origin check|same-?site)\b/i.test(suggestion);
    case 'secrets':
      return /\b(?:environment variable|secret manager|rotate|redact)\b/i.test(suggestion);
    case 'ssrf':
      return /\b(?:allow-?list|validate(?:d)? url)\b/i.test(suggestion);
    case 'upload':
      return /\b(?:content-?type|allow-?list|size limit|sanitize(?:d)? filename)\b/i.test(
        suggestion,
      );
    case 'llm':
      return /\b(?:sanitize|separate user message|schema|allow-?list|tenant|redact|parameteri[sz]e|approval|confirm|credential|secret|sandbox|context window|least privilege)\b/i.test(
        suggestion,
      );
    default:
      return GENERIC_MITIGATION.test(suggestion);
  }
}

function newAntiPatternReasons(finding: ReviewFinding, suggestion: string): string[] {
  const reasons: string[] = [];
  for (const anti of NEW_ANTI_PATTERNS) {
    if (anti.id === 'vulnerable-regex') {
      if (!hasVulnerableRegex(suggestion)) continue;
    } else if (!anti.pattern.test(codeLikeSuggestionText(suggestion) || suggestion)) {
      continue;
    }
    if (anti.id !== 'vulnerable-regex' && negatedSinkMention(suggestion, anti.pattern)) {
      continue;
    }
    // The original finding already named this sink: treat it as an incomplete
    // fix in mitigationReasons, unless the suggestion is introducing it on a
    // different class of finding.
    if (
      findingMentions(finding, anti.pattern) &&
      classifyVectors(finding).some((v) => v.sink === anti.pattern)
    ) {
      continue;
    }
    reasons.push(`suggestion introduces ${anti.id}`);
  }
  return reasons;
}

/**
 * Deterministic re-review of one security suggestion.
 * Non-security findings and empty suggestions are accepted unchanged.
 */
export function checkSecuritySuggestion(
  input: SecuritySuggestionCheckInput,
): SecuritySuggestionCheck {
  const finding = input.finding;
  if (finding.source === 'aisvs') {
    return { verdict: 'accepted', reasons: [] };
  }
  const raw = (input.suggestion ?? finding.suggestion ?? '').trim();
  if (!isSecuritySuggestionFinding(finding) || raw.length === 0 || isHumanReviewSuggestion(raw)) {
    return { verdict: 'accepted', reasons: [] };
  }

  const suggestion = extractSuggestionBody(raw);
  const originalBlock = originalBlockFromFinding(finding, input.originalBlock);
  const reasons = [
    ...mitigationReasons(finding, suggestion),
    ...newAntiPatternReasons(finding, suggestion),
    ...structurallyCoherent(suggestion, originalBlock),
  ];

  return {
    verdict: reasons.length === 0 ? 'accepted' : 'rejected',
    reasons,
  };
}

function degradeFinding(finding: ReviewFinding, reasons: string[]): ReviewFinding {
  const detail = reasons.length > 0 ? ` (${reasons.join('; ')})` : '';
  return {
    ...finding,
    suggestion: `${HUMAN_REVIEW_SUGGESTION}${detail}`,
  };
}

/**
 * Apply the deterministic checker to every security suggestion.
 * Failed suggestions are replaced with a human-review marker; findings stay.
 */
export function applySecuritySuggestionReReview(
  findings: readonly ReviewFinding[],
): ReviewFinding[] {
  return findings.map((finding) => {
    try {
      const check = checkSecuritySuggestion({ finding });
      if (check.verdict === 'accepted') return finding;
      return degradeFinding(finding, check.reasons);
    } catch {
      return finding;
    }
  });
}

const LLM_SYSTEM = `You re-review a suggested security fix before it is published.

Decide whether the suggestion:
1. removes or parameterizes the vulnerable vector in the original finding
2. avoids introducing a new unsafe pattern
3. is a coherent replacement for the original code

Reply EXACTLY as:
STATUS: PASSED
or
STATUS: FAILED
REASON: [one sentence]`;

function parseLlmVerdict(text: string): { failed: boolean; reason: string } {
  const failed = /^STATUS:\s*FAILED/im.test(text);
  const reasonMatch = /REASON:\s*(.+)/i.exec(text);
  return {
    failed,
    reason: reasonMatch?.[1]?.trim() || 'LLM re-review rejected the suggested security fix',
  };
}

/**
 * Optional LLM re-review. Runs only on security findings whose suggestion
 * survived the deterministic checker. A failed or unparsable call leaves
 * the finding unchanged so the review is never blocked.
 */
export async function reReviewSecuritySuggestionsWithLlm(
  findings: readonly ReviewFinding[],
  generateFn: GenerateTextFn,
): Promise<ReviewFinding[]> {
  const next: ReviewFinding[] = findings.map((finding) => finding);
  const pending: number[] = [];

  for (let index = 0; index < findings.length; index++) {
    const finding = findings[index];
    if (!finding) continue;
    try {
      if (
        !isSecuritySuggestionFinding(finding) ||
        !finding.suggestion ||
        isHumanReviewSuggestion(finding.suggestion)
      ) {
        continue;
      }

      const deterministic = checkSecuritySuggestion({ finding });
      if (deterministic.verdict === 'rejected') {
        next[index] = degradeFinding(finding, deterministic.reasons);
        continue;
      }
      pending.push(index);
    } catch {
      next[index] = finding;
    }
  }

  const capped = pending.slice(0, SUGGESTION_REREVIEW_LLM_CAP);
  const tasks = capped.map((index) => {
    return async () => {
      const finding = findings[index];
      if (!finding) return;
      try {
        const prompt = [
          `FILE: ${finding.file}`,
          `LINE: ${finding.line ?? 'N/A'}`,
          `MESSAGE: ${finding.message}`,
          `SUGGESTION:\n${finding.suggestion}`,
        ].join('\n');
        const result = await generateFn(LLM_SYSTEM, prompt);
        const parsed = parseLlmVerdict(result.text);
        next[index] = parsed.failed ? degradeFinding(finding, [parsed.reason]) : finding;
      } catch {
        next[index] = finding;
      }
    };
  });

  await runWithConcurrency(tasks, { concurrency: SUGGESTION_REREVIEW_CONCURRENCY });
  return next;
}

/**
 * When recursive review reports a regression caused by a security suggestion,
 * degrade that originating suggestion so the broken fix is not published.
 */
export function degradeSuggestionsForSecurityRegressions(
  findings: readonly ReviewFinding[],
  regressions: ReadonlyArray<{
    originatingSuggestion: { file: string; line: number | undefined; suggestion: string };
  }>,
): ReviewFinding[] {
  if (regressions.length === 0) return [...findings];
  return findings.map((finding) => {
    if (!isSecuritySuggestionFinding(finding) || !finding.suggestion) return finding;
    if (isHumanReviewSuggestion(finding.suggestion)) return finding;
    const hit = regressions.some((regression) => {
      const origin = regression.originatingSuggestion;
      return (
        origin.file === finding.file &&
        origin.suggestion === finding.suggestion &&
        (origin.line === undefined || finding.line === undefined || origin.line === finding.line)
      );
    });
    if (!hit) return finding;
    return degradeFinding(finding, ['recursive review reported a regression from this suggestion']);
  });
}
