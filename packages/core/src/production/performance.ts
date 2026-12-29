/**
 * Built-in performance checks that can be judged from a diff.
 *
 * SELECT rules require an unfiltered read. Pool construction is reported
 * only when the added line is indented inside a request handler. Speculative
 * caching is not recommended.
 */

import type { ReviewFinding } from '../types.js';
import { isTestPath, parseProductionDiff } from './diff-lines.js';
import { productionFinding } from './finding.js';

export const PERFORMANCE_SCAN_SOURCE = 'performance-scan';

const SELECT_STAR = /\bSELECT\s+\*\s+FROM\s+[A-Za-z_][\w.]*/i;
const HAS_WHERE = /\bWHERE\b/i;
const HAS_LIMIT = /\b(?:LIMIT|limit|take|pageSize|page_size)\b/;
const FIND_MANY_EMPTY = /\bfindMany\s*\(\s*\)/;
const TX_EXTERNAL =
  /\b(?:transaction|BEGIN|\$transaction)\b[\s\S]{0,400}\b(?:fetch\s*\(|axios\.|requests\.)/;
const NEW_POOL = /\bnew\s+(?:Pool|Client)\s*\(/;
const HANDLER = /\b(?:function\s+handler|handler\s*\(|app\.(?:get|post|use)\s*\(|router\.)/;

function isUnfilteredSelect(line: string): boolean {
  return SELECT_STAR.test(line) && !HAS_WHERE.test(line) && !HAS_LIMIT.test(line);
}

export function scanPerformance(diff: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];

  for (const file of parseProductionDiff(diff)) {
    if (file.isDeleted || isTestPath(file.path)) continue;
    const added = file.addedText;
    const corpus = file.newSideText;

    const unboundedLine = file.lines.find(
      (entry) => entry.added && isUnfilteredSelect(entry.content),
    );
    if (unboundedLine && !HAS_LIMIT.test(corpus)) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'performance',
          file: file.path,
          line: unboundedLine.line,
          ruleId: 'unbounded-query',
          trigger: 'The diff adds SELECT * with no WHERE filter and no LIMIT.',
          impact: 'The call loads every row into memory as the table grows.',
          suggestion:
            'Filter the read and add a server-side page size. Do not add a cache unless the read is proven hot.',
          source: PERFORMANCE_SCAN_SOURCE,
        }),
      );
    }

    const wholeTable = file.lines.find(
      (entry) => entry.added && FIND_MANY_EMPTY.test(entry.content),
    );
    if (wholeTable && !HAS_LIMIT.test(corpus)) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'performance',
          file: file.path,
          line: wholeTable.line,
          ruleId: 'whole-table-load',
          trigger: 'The diff calls findMany() with no take or page size.',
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
      if (line) {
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
    }

    const poolLine = file.lines.find(
      (entry) => entry.added && NEW_POOL.test(entry.content) && /^\s+/.test(entry.content),
    );
    if (poolLine && HANDLER.test(corpus)) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'performance',
          file: file.path,
          line: poolLine.line,
          ruleId: 'pool-per-request',
          trigger: 'The diff constructs a database pool or client inside a request handler.',
          impact: 'Each request opens connections until the database hits its connection limit.',
          suggestion: 'Create one shared pool at process start and reuse it.',
          source: PERFORMANCE_SCAN_SOURCE,
        }),
      );
    }
  }

  return findings;
}
