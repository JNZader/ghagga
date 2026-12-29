/**
 * Resilience checks and the conditional resilience lens trigger.
 *
 * The lens runs only when the diff touches network calls, queues, workers,
 * or similar integration points. Timeout detection looks at the whole
 * new-side file reconstructed from the diff, plus the on-disk file when
 * the review checkout has it, so a timeout configured outside the hunk
 * still counts.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ReviewFinding } from '../types.js';
import { isTestPath, type ProductionDiffFile, parseProductionDiff } from './diff-lines.js';
import { productionFinding } from './finding.js';

export const RESILIENCE_SCAN_SOURCE = 'resilience-scan';

const NETWORK_CALL =
  /\b(?:fetch\s*\(|axios\.|http\.Get\s*\(|http\.Client|requests\.(?:get|post|put|patch|delete)|httpx\.|got\s*\(|ky\s*\(|undici|grpc\.|Webhook)/;
const QUEUE_OR_WORKER =
  /\b(?:BullMQ|bullmq|Queue\s*\(|Worker\s*\(|consumer|prefetch|concurrency|p-limit|Promise\.all\s*\()/;
const RETRY_LOOP = /\b(?:retry|retries|attempts)\b/i;
const BACKOFF = /\b(?:backoff|exponential|jitter|Retry-After)\b/i;
const TIMEOUT =
  /\b(?:AbortSignal\.timeout|signal\s*:|timeout(?:Ms|MS)?\s*[:=]|context\.WithTimeout|WithDeadline|readTimeout|connectTimeout)/;
const UNBOUNDED_PARALLEL = /\bPromise\.all\s*\(\s*[A-Za-z_$][\w$]*\.map\s*\(/;
const UNBOUNDED_QUEUE = /\b(?:new\s+Queue|queue\s*=\s*\[\s*\]|channel\s+of)\b/;

export function isResilienceApplicable(diff: string): boolean {
  for (const file of parseProductionDiff(diff)) {
    if (file.isDeleted || isTestPath(file.path)) continue;
    if (NETWORK_CALL.test(file.addedText) || QUEUE_OR_WORKER.test(file.addedText)) return true;
  }
  return false;
}

function fileCorpus(file: ProductionDiffFile, repoDir?: string): string {
  const parts = [file.newSideText];
  if (repoDir) {
    const full = join(repoDir, file.path);
    if (existsSync(full)) {
      try {
        parts.push(readFileSync(full, 'utf8'));
      } catch {
        // Checkout read is best-effort; the diff reconstruction still applies.
      }
    }
  }
  return parts.join('\n');
}

function firstAddedMatch(file: ProductionDiffFile, pattern: RegExp): number | undefined {
  return file.lines.find((line) => line.added && pattern.test(line.content))?.line;
}

/** Scan added integration points. Timeouts outside the hunk clear the finding. */
export function scanResilience(diff: string, repoDir?: string): ReviewFinding[] {
  if (!isResilienceApplicable(diff)) return [];
  const findings: ReviewFinding[] = [];

  for (const file of parseProductionDiff(diff)) {
    if (file.isDeleted || isTestPath(file.path)) continue;
    const corpus = fileCorpus(file, repoDir);

    if (NETWORK_CALL.test(file.addedText) && !TIMEOUT.test(corpus)) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'resilience',
          file: file.path,
          line: firstAddedMatch(file, NETWORK_CALL),
          ruleId: 'missing-timeout',
          trigger:
            'The diff adds a network call and neither the hunk, the rest of the file, nor the checkout shows an effective timeout.',
          impact:
            'A slow dependency can hold the request, worker, or connection until the platform default, which is often minutes.',
          suggestion:
            'Set an overall timeout or deadline on the client. A bound configured on the shared client outside this hunk is enough.',
          source: RESILIENCE_SCAN_SOURCE,
        }),
      );
    }

    if (RETRY_LOOP.test(file.addedText) && !BACKOFF.test(corpus)) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'resilience',
          file: file.path,
          line: firstAddedMatch(file, RETRY_LOOP),
          ruleId: 'retry-without-backoff',
          trigger:
            'The diff adds retries and the file shows no backoff, jitter, or Retry-After handling.',
          impact: 'Immediate retries amplify load on a dependency that is already failing.',
          suggestion: 'Bound the attempts and add exponential backoff with jitter.',
          source: RESILIENCE_SCAN_SOURCE,
        }),
      );
    }

    if (
      RETRY_LOOP.test(file.addedText) &&
      /\b(?:POST|PUT|PATCH|DELETE|insert|create|charge|pay)\b/i.test(file.addedText) &&
      !/\bidempoten/i.test(corpus)
    ) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'resilience',
          file: file.path,
          line: firstAddedMatch(file, RETRY_LOOP),
          ruleId: 'retry-non-idempotent',
          trigger:
            'The diff retries a write and the file shows no idempotency key or equivalent guard.',
          impact: 'A timeout after the server accepted the write can duplicate the effect.',
          suggestion: 'Retry only idempotent operations, or send an idempotency key.',
          source: RESILIENCE_SCAN_SOURCE,
        }),
      );
    }

    if (
      UNBOUNDED_PARALLEL.test(file.addedText) &&
      !/\b(?:pLimit|p-limit|semaphore|concurrency)\b/i.test(corpus)
    ) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'resilience',
          file: file.path,
          line: firstAddedMatch(file, UNBOUNDED_PARALLEL),
          ruleId: 'unbounded-concurrency',
          trigger:
            'The diff maps an unbounded list through Promise.all with no concurrency limit in the file.',
          impact:
            'A large input opens one outbound call or task per item and can exhaust sockets or workers.',
          suggestion: 'Cap concurrency with a pool, semaphore, or p-limit.',
          source: RESILIENCE_SCAN_SOURCE,
        }),
      );
    }

    if (
      UNBOUNDED_QUEUE.test(file.addedText) &&
      !/\b(?:max(?:Len|Size|Queue)|limit|bounded)\b/i.test(corpus)
    ) {
      findings.push(
        productionFinding({
          severity: 'low',
          category: 'resilience',
          file: file.path,
          line: firstAddedMatch(file, UNBOUNDED_QUEUE),
          ruleId: 'unbounded-queue',
          trigger: 'The diff adds an in-memory queue or channel and the file shows no size bound.',
          impact:
            'Producers can grow the queue without backpressure until the process runs out of memory.',
          suggestion: 'Bound the queue and reject or slow producers when it is full.',
          source: RESILIENCE_SCAN_SOURCE,
        }),
      );
    }
  }

  return findings;
}
