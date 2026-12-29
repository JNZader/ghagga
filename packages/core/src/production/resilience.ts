/**
 * Resilience checks and the conditional resilience lens trigger.
 *
 * Checks run only on source files that themselves add a network call,
 * queue, or retry. Timeouts configured outside the hunk still count.
 * Checkout reads stay inside the review directory and skip non-regular files.
 */

import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { ReviewFinding } from '../types.js';
import { isTestPath, type ProductionDiffFile, parseProductionDiff } from './diff-lines.js';
import { productionFinding } from './finding.js';

export const RESILIENCE_SCAN_SOURCE = 'resilience-scan';

const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|py|go|java|rb|rs|kt|cs)$/i;
const MAX_CHECKOUT_BYTES = 512_000;

const NETWORK_CALL =
  /\b(?:fetch\s*\(|axios\.|http\.Get\s*\(|http\.Client\b|requests\.(?:get|post|put|patch|delete)|httpx\.|got\s*\(|ky\s*\()/;
const GRPC_CALL = /\b(?:grpc\.(?:Dial|NewClient)\s*\(|\.(?:Invoke|NewStream)\s*\()/;
const QUEUE_OR_WORKER = /\b(?:BullMQ|bullmq|new\s+Queue\s*\(|new\s+Worker\s*\()/;
const RETRY_CODE = /\b(?:retry|retries|maxAttempts|attempts)\b/i;
const BACKOFF = /\b(?:backoff|exponential|jitter|Retry-After)\b/i;
const TIMEOUT =
  /\b(?:AbortSignal\.timeout|timeout(?:Ms|MS)?\s*[:=]|context\.WithTimeout|WithDeadline|withDeadlineAfter|deadlineMs|DeadlineClientInterceptor|readTimeout|connectTimeout)/;
const UNBOUNDED_PARALLEL = /\bPromise\.all\s*\(\s*[A-Za-z_$][\w$]*\.map\s*\(/;

function isSourcePath(file: string): boolean {
  return SOURCE_FILE.test(file) && !isTestPath(file);
}

function addsIntegration(text: string): boolean {
  return (
    NETWORK_CALL.test(text) ||
    GRPC_CALL.test(text) ||
    QUEUE_OR_WORKER.test(text) ||
    RETRY_CODE.test(text)
  );
}

export function isResilienceApplicable(diff: string): boolean {
  for (const file of parseProductionDiff(diff)) {
    if (file.isDeleted || !isSourcePath(file.path)) continue;
    if (addsIntegration(file.addedText)) return true;
  }
  return false;
}

function readCheckoutFile(repoDir: string, relativePath: string): string | undefined {
  if (
    !relativePath ||
    relativePath.includes('\0') ||
    relativePath.startsWith('/') ||
    relativePath.includes('..')
  ) {
    return undefined;
  }
  try {
    const root = realpathSync(repoDir);
    const candidate = resolve(root, relativePath);
    const link = lstatSync(candidate);
    if (!link.isFile() && !link.isSymbolicLink()) return undefined;
    const real = realpathSync(candidate);
    if (real !== root && !real.startsWith(root.endsWith(sep) ? root : root + sep)) return undefined;
    const info = statSync(real);
    if (!info.isFile() || info.size > MAX_CHECKOUT_BYTES) return undefined;
    return readFileSync(real, 'utf8');
  } catch {
    return undefined;
  }
}

function fileCorpus(file: ProductionDiffFile, repoDir?: string): string {
  const parts = [file.newSideText];
  if (repoDir) {
    const checkout = readCheckoutFile(repoDir, file.path);
    if (checkout) parts.push(checkout);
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
    if (file.isDeleted || !isSourcePath(file.path)) continue;
    if (!addsIntegration(file.addedText)) continue;
    const corpus = fileCorpus(file, repoDir);
    const networkAdded = NETWORK_CALL.test(file.addedText) || GRPC_CALL.test(file.addedText);

    if (networkAdded && !TIMEOUT.test(corpus)) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'resilience',
          file: file.path,
          line: firstAddedMatch(file, NETWORK_CALL) ?? firstAddedMatch(file, GRPC_CALL),
          ruleId: 'missing-timeout',
          trigger:
            'The diff adds a network call and neither the hunk, the rest of the file, nor the checkout shows an effective timeout or deadline.',
          impact:
            'A slow dependency can hold the request, worker, or connection until the platform default, which is often minutes.',
          suggestion:
            'Set an overall timeout or deadline on the client. A bound configured on the shared client outside this hunk is enough.',
          source: RESILIENCE_SCAN_SOURCE,
        }),
      );
    }

    if (RETRY_CODE.test(file.addedText) && !BACKOFF.test(corpus)) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'resilience',
          file: file.path,
          line: firstAddedMatch(file, RETRY_CODE),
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
      RETRY_CODE.test(file.addedText) &&
      /\b(?:POST|PUT|PATCH|DELETE)\b/.test(file.addedText) &&
      !/\bidempoten/i.test(corpus)
    ) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'resilience',
          file: file.path,
          line: firstAddedMatch(file, RETRY_CODE),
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
  }

  return findings;
}
