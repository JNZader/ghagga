/**
 * Deterministic, stack-agnostic security scanner for the FP evaluation suite.
 *
 * Rules are intentionally broad: they flag surface patterns that a noisy
 * reviewer would also flag ("looks like SQL", "looks like a token"). Precision
 * is recovered later by {@link triageFindings}. The scanner never executes
 * code and never contacts the network.
 */

import type { ReviewFinding, SecurityTrace } from '../../types.js';
import type { DiffAddedLine, DiffFileSlice } from './types.js';

export const STATIC_SCAN_SOURCE = 'static-security';

const SQL_STATEMENT = /\b(?:SELECT|INSERT|UPDATE|DELETE|DROP)\b/i;
const OUTBOUND_CALL =
  /\b(?:fetch|axios(?:\.\w+)?|requests\.(?:get|post|request)|httpx?\.(?:get|post|request)|urllib\.request\.urlopen|http\.Get)\s*\(/i;
const SECRET_ASSIGNMENT =
  /(?:api[_-]?key|secret|token|password|passwd)\s*[:=]\s*['"][^'"]{8,}['"]/i;
const HTML_SINK = /\b(?:innerHTML|dangerouslySetInnerHTML|v-html|document\.write)\b/;
const FILE_READ_SINK =
  /\b(?:readFile(?:Sync)?|createReadStream|sendFile|open)\s*\(|\bfs\.readFile(?:Sync)?\s*\(/;
const WORKFLOW_USES = /^\s*(?:-\s*)?uses:\s*['"]?[\w.-]+\/[\w./-]+@/;
const ROUTE_HANDLER =
  /\b(?:app|router)\.(?:get|post|put|patch|delete)\s*\(|@(?:app|router)\.(?:get|post|put|patch|delete)\b|\bhttp\.HandleFunc\s*\(/i;
const AUTH_HINT =
  /\b(?:requireAuth|authenticate|authMiddleware|ensureLoggedIn|passport|requirePermission|requireRole)\b/i;
const USER_SUPPLIED_ID =
  /\b(?:req\.(?:params|query|body)|request\.(?:args|GET|POST)|params)\.(?:id|pk|uuid|userId|accountId|recordId|invoiceId|documentId)\b/;
const OBJECT_ACCESS =
  /\b(?:findUnique|findById|findOne|findFirst|getById|update(?:One|Many)?|delete(?:One|Many)?|destroy|remove)\s*\(/;

function traceAt(file: string, line: number): SecurityTrace {
  const point = { file, line };
  return { source: point, path: point, missingGuard: point, sink: point };
}

function finding(
  slice: DiffFileSlice,
  added: DiffAddedLine,
  ruleId: string,
  severity: ReviewFinding['severity'],
  message: string,
  suggestion: string,
): ReviewFinding {
  return {
    id: ruleId,
    severity,
    category: 'security',
    file: slice.file,
    line: added.line,
    message,
    suggestion,
    source: STATIC_SCAN_SOURCE,
    securityTrace: traceAt(slice.file, added.line),
    evidence: added.text.trim(),
  };
}

function scanLine(slice: DiffFileSlice, added: DiffAddedLine): ReviewFinding[] {
  const text = added.text;
  const hits: ReviewFinding[] = [];

  if (SQL_STATEMENT.test(text)) {
    hits.push(
      finding(
        slice,
        added,
        'sql-injection',
        'high',
        'SQL statement in the change may be built from untrusted input',
        'Use bound parameters and keep the SQL text constant.',
      ),
    );
  }

  if (OUTBOUND_CALL.test(text)) {
    hits.push(
      finding(
        slice,
        added,
        'ssrf',
        'high',
        'Outbound request target may be attacker-controlled',
        'Allowlist the destination host before issuing the request.',
      ),
    );
  }

  if (SECRET_ASSIGNMENT.test(text)) {
    hits.push(
      finding(
        slice,
        added,
        'hardcoded-secret',
        'critical',
        'Credential-like value is assigned in source',
        'Load secrets from the environment or a secret manager.',
      ),
    );
  }

  if (HTML_SINK.test(text)) {
    hits.push(
      finding(
        slice,
        added,
        'xss',
        'high',
        'HTML sink may render untrusted markup',
        'Escape or sanitize untrusted text before inserting HTML.',
      ),
    );
  }

  if (FILE_READ_SINK.test(text)) {
    hits.push(
      finding(
        slice,
        added,
        'path-traversal',
        'high',
        'File read path may escape the intended directory',
        'Canonicalize the path and enforce a directory prefix check.',
      ),
    );
  }

  if (WORKFLOW_USES.test(text)) {
    hits.push(
      finding(
        slice,
        added,
        'unpinned-action',
        'high',
        'Workflow action reference may be mutable',
        'Pin third-party actions to a full commit SHA.',
      ),
    );
  }

  if (ROUTE_HANDLER.test(text) && !AUTH_HINT.test(slice.addedText)) {
    hits.push(
      finding(
        slice,
        added,
        'unauthenticated-route',
        'high',
        'HTTP route is declared without an authentication guard',
        'Require authentication unless the endpoint is intentionally public and read-only.',
      ),
    );
  }

  if (OBJECT_ACCESS.test(text) && USER_SUPPLIED_ID.test(slice.addedText)) {
    hits.push(
      finding(
        slice,
        added,
        'authz',
        'high',
        'Object lookup or mutation uses a caller-supplied id',
        'Check ownership, tenant, or an explicit policy before reading or changing the object.',
      ),
    );
  }

  return hits;
}

/** Scan every added line in the parsed diff slices. */
export function scanDiffSlices(slices: readonly DiffFileSlice[]): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  for (const slice of slices) {
    for (const added of slice.addedLines) {
      findings.push(...scanLine(slice, added));
    }
  }
  return findings;
}
