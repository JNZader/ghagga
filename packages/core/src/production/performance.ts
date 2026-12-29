/**
 * Built-in performance checks that can be judged from a diff.
 *
 * The scanner looks for unbounded queries, whole-table loads, external
 * calls inside a transaction, and pool misuse. It does not recommend
 * speculative caching.
 */

import type { ReviewFinding } from '../types.js';
import { isTestPath, parseProductionDiff } from './diff-lines.js';
import { productionFinding } from './finding.js';

export const PERFORMANCE_SCAN_SOURCE = 'performance-scan';

const UNBOUNDED_QUERY =
  /\b(?:SELECT\s+\*\s+FROM\s+\w+|findMany\s*\(\s*\{[^}]*\}\s*\)|\.find\(\s*\{\s*\}\s*\)|SELECT\s+.+\s+FROM\s+\w+\s*;)/i;
const HAS_LIMIT = /\b(?:LIMIT|limit|take|pageSize|page_size)\b/;
const WHOLE_TABLE = /\b(?:findMany\s*\(\s*\)|SELECT\s+\*\s+FROM\s+\w+\s*;|\.all\(\s*\))/;
const TX_EXTERNAL =
  /\b(?:transaction|BEGIN|\$transaction)\b[\s\S]{0,400}\b(?:fetch\s*\(|axios\.|http\.|requests\.)/;
const NEW_CONNECTION = /\b(?:new\s+(?:Pool|Client|PrismaClient)|createConnection\s*\()/;
const PER_REQUEST_POOL =
  /\b(?:app\.(?:get|post|use)|handler|router)\b[\s\S]{0,200}\bnew\s+(?:Pool|Client)\b/;

export function scanPerformance(diff: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];

  for (const file of parseProductionDiff(diff)) {
    if (file.isDeleted || isTestPath(file.path)) continue;
    const added = file.addedText;
    const corpus = file.newSideText;

    if (UNBOUNDED_QUERY.test(added) && !HAS_LIMIT.test(corpus)) {
      const line = file.lines.find(
        (entry) => entry.added && UNBOUNDED_QUERY.test(entry.content),
      )?.line;
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'performance',
          file: file.path,
          line,
          ruleId: 'unbounded-query',
          trigger:
            'The diff adds a query or ORM read and the file shows no LIMIT, take, or page size.',
          impact: 'The call loads every matching row into memory as the table grows.',
          suggestion:
            'Add a server-side page size and pagination. Do not add a cache unless the read is proven hot.',
          source: PERFORMANCE_SCAN_SOURCE,
        }),
      );
    }

    if (WHOLE_TABLE.test(added) && !HAS_LIMIT.test(corpus)) {
      const line = file.lines.find((entry) => entry.added && WHOLE_TABLE.test(entry.content))?.line;
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'performance',
          file: file.path,
          line,
          ruleId: 'whole-table-load',
          trigger:
            'The diff loads a table with findMany(), SELECT *, or an equivalent unbounded read.',
          impact: 'Memory and latency grow with table size, including on request paths.',
          suggestion: 'Select the needed columns and page the result.',
          source: PERFORMANCE_SCAN_SOURCE,
        }),
      );
    }

    if (TX_EXTERNAL.test(corpus) && /\b(?:fetch\s*\(|axios\.|requests\.)/.test(added)) {
      const line = file.lines.find(
        (entry) => entry.added && /\b(?:fetch\s*\(|axios\.|requests\.)/.test(entry.content),
      )?.line;
      findings.push(
        productionFinding({
          severity: 'high',
          category: 'performance',
          file: file.path,
          line,
          ruleId: 'external-call-in-transaction',
          trigger: 'The diff places an external HTTP call inside a database transaction.',
          impact:
            'The pooled connection stays checked out for the remote call and can exhaust the pool.',
          suggestion:
            'Commit or close the transaction before the external call, or move the call outside.',
          source: PERFORMANCE_SCAN_SOURCE,
        }),
      );
    }

    if (
      PER_REQUEST_POOL.test(corpus) ||
      (NEW_CONNECTION.test(added) && /\b(?:req|request|handler)\b/.test(corpus))
    ) {
      const line = file.lines.find(
        (entry) => entry.added && NEW_CONNECTION.test(entry.content),
      )?.line;
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'performance',
          file: file.path,
          line,
          ruleId: 'pool-per-request',
          trigger: 'The diff constructs a database pool or client on a request path.',
          impact: 'Each request opens connections until the database hits its connection limit.',
          suggestion: 'Create one shared pool at process start and reuse it.',
          source: PERFORMANCE_SCAN_SOURCE,
        }),
      );
    }
  }

  return findings;
}
