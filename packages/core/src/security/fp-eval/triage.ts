/**
 * Deterministic triage for static security findings.
 *
 * Each rule looks at the added file text and refutes findings whose surrounding
 * guards show the change is safe. Findings are marked refuted; they are not
 * deleted, matching the pre-publish filter.
 */

import { FINDING_LEDGER_STATUS, type ReviewFinding } from '../../types.js';
import type { DiffFileSlice } from './types.js';

const TEST_PATH = /(?:^|\/)(?:__tests__|tests?|mocks?|fixtures?)\/|\.(?:test|spec)\.[^/]+$/i;
const PLACEHOLDER_SECRET =
  /(?:EXAMPLE|DUMMY|PLACEHOLDER|FAKE|SAMPLE|CHANGEME|NOT[-_]?A[-_]?REAL|YOUR[_-]?[A-Z0-9_]+)/i;
const ENV_SECRET = /\b(?:process\.env|os\.environ|os\.Getenv|ENV\[)\b/;
const SHA_PIN = /@[0-9a-f]{40}\b/i;
const SQL_PLACEHOLDER = /(?:\$\d+|\?|:[A-Za-z_][\w]*|%s)/;
const SQL_CONCAT = /(?:['"`]\s*\+|\+\s*['"`]|\$\{|['"]\s*%\s*(?:\(|[A-Za-z_])|f['"]|\.format\s*\()/;
const SQL_PARAMS_ARG = /(?:query|execute|executemany|Query|Exec)\s*\([^)]+,\s*(?:\[|\(|[A-Za-z_])/;
const STRING_LITERAL_CALL =
  /\b(?:fetch|axios(?:\.\w+)?|requests\.(?:get|post|request)|httpx?\.(?:get|post|request)|urllib\.request\.urlopen|http\.Get)\s*\(\s*['"]/i;
const URL_ALLOWLIST =
  /\b(?:ALLOWED_HOSTS|allowedHosts|allowlist|allowList|ALLOWED_ORIGINS)\b|\.hostname\b|\.host\b/;
const HTML_GUARD = /\b(?:escapeHtml|escapeHTML|sanitizeHtml|DOMPurify|textContent|html\.escape)\b/;
const PATH_CANONICAL =
  /\b(?:path\.resolve|path\.normalize|filepath\.Clean|realpath|os\.path\.realpath)\b/;
const PATH_PREFIX =
  /\b(?:startsWith|startswith|HasPrefix|commonpath|path\.relative)\b|\.startsWith\(/;
const PATH_BASENAME = /\b(?:path\.basename|filepath\.Base|os\.path\.basename)\b/;
const PUBLIC_ROUTE =
  /['"`]\/(?:health|ready|live|status|metrics|public)(?:\/[^'"`]*)?['"`]|public read-only|listPublic/i;
const MUTATING_ROUTE = /\b(?:app|router)\.(?:post|put|patch|delete)\s*\(/i;
const OWNERSHIP_GUARD =
  /\b(?:ownerId|tenantId|orgId)\b[\s\S]{0,80}(?:===|!==)|(?:===|!==)[\s\S]{0,80}\b(?:ownerId|tenantId|orgId|req\.user)/;
const QUERY_SCOPED_OWNER =
  /\bwhere\s*:\s*\{[^}]*\b(?:ownerId|tenantId|orgId)\b[^}]*\}|\bwhere\s*:\s*\{[^}]*\bid\s*:[^}]*\b(?:ownerId|tenantId|orgId)\b/;
const RBAC_GUARD =
  /\b(?:requirePermission|requireRole|authorize|checkPermission|canAccess|assertOwner|ensureOwner|ensureTenant|hasPermission)\b|\bpolicy\.(?:enforce|can)\b/;

const GUARD_WINDOW = 8;

function sliceFor(
  finding: ReviewFinding,
  slices: readonly DiffFileSlice[],
): DiffFileSlice | undefined {
  return slices.find((slice) => slice.file === finding.file);
}

/** Text around the finding line so an unrelated guard cannot refute a distant sink. */
function scopedText(finding: ReviewFinding, slice: DiffFileSlice): string {
  const findingLine = finding.line;
  if (typeof findingLine !== 'number') return slice.addedText;
  const nearby = slice.addedLines.filter(
    (entry) => Math.abs(entry.line - findingLine) <= GUARD_WINDOW,
  );
  if (nearby.length === 0) return finding.evidence ?? '';
  return nearby.map((entry) => entry.text).join('\n');
}

function refute(finding: ReviewFinding, reason: string): ReviewFinding {
  return {
    ...finding,
    ledgerStatus: FINDING_LEDGER_STATUS.refuted,
    refuteReason: reason,
  };
}

function sqlIsSafe(finding: ReviewFinding, slice: DiffFileSlice): boolean {
  const text = scopedText(finding, slice);
  if (SQL_CONCAT.test(text)) return false;
  if (SQL_PLACEHOLDER.test(text) && SQL_PARAMS_ARG.test(text)) return true;
  // Constant SQL with no interpolation is not an injection sink.
  return !SQL_CONCAT.test(text) && !/\$\{/.test(text);
}

function ssrfIsSafe(finding: ReviewFinding, slice: DiffFileSlice): boolean {
  const line = finding.evidence ?? '';
  if (STRING_LITERAL_CALL.test(line)) return true;
  return URL_ALLOWLIST.test(scopedText(finding, slice));
}

function secretIsSafe(finding: ReviewFinding, slice: DiffFileSlice): boolean {
  if (TEST_PATH.test(slice.file)) return true;
  const text = `${finding.evidence ?? ''}\n${scopedText(finding, slice)}`;
  if (PLACEHOLDER_SECRET.test(text)) return true;
  if (ENV_SECRET.test(text)) return true;
  if (SHA_PIN.test(text)) return true;
  return false;
}

function xssIsSafe(finding: ReviewFinding, slice: DiffFileSlice): boolean {
  return HTML_GUARD.test(scopedText(finding, slice));
}

function pathIsSafe(finding: ReviewFinding, slice: DiffFileSlice): boolean {
  const text = scopedText(finding, slice);
  if (PATH_BASENAME.test(text)) return true;
  return PATH_CANONICAL.test(text) && PATH_PREFIX.test(text);
}

function actionIsSafe(finding: ReviewFinding): boolean {
  return SHA_PIN.test(finding.evidence ?? '');
}

function routeIsSafe(finding: ReviewFinding, slice: DiffFileSlice): boolean {
  const text = scopedText(finding, slice);
  if (MUTATING_ROUTE.test(text)) return false;
  return PUBLIC_ROUTE.test(text);
}

function authzIsSafe(finding: ReviewFinding, slice: DiffFileSlice): boolean {
  const text = scopedText(finding, slice);
  return OWNERSHIP_GUARD.test(text) || QUERY_SCOPED_OWNER.test(text) || RBAC_GUARD.test(text);
}

function isSafe(finding: ReviewFinding, slice: DiffFileSlice): string | undefined {
  switch (finding.id) {
    case 'sql-injection':
      return sqlIsSafe(finding, slice) ? 'mitigated' : undefined;
    case 'ssrf':
      return ssrfIsSafe(finding, slice) ? 'mitigated' : undefined;
    case 'hardcoded-secret':
      return secretIsSafe(finding, slice) ? 'mitigated' : undefined;
    case 'xss':
      return xssIsSafe(finding, slice) ? 'mitigated' : undefined;
    case 'path-traversal':
      return pathIsSafe(finding, slice) ? 'mitigated' : undefined;
    case 'unpinned-action':
      return actionIsSafe(finding) ? 'mitigated' : undefined;
    case 'unauthenticated-route':
      return routeIsSafe(finding, slice) ? 'mitigated' : undefined;
    case 'authz':
      return authzIsSafe(finding, slice) ? 'mitigated' : undefined;
    default:
      return undefined;
  }
}

/** Refute findings whose file-level guards show the change is safe. */
export function triageFindings(
  findings: readonly ReviewFinding[],
  slices: readonly DiffFileSlice[],
): ReviewFinding[] {
  return findings.map((finding) => {
    if (finding.ledgerStatus === FINDING_LEDGER_STATUS.refuted) return finding;
    const slice = sliceFor(finding, slices);
    if (!slice) return finding;
    const reason = isSafe(finding, slice);
    return reason ? refute(finding, reason) : finding;
  });
}
