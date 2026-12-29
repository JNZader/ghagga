/**
 * Run the built-in production-quality scanners on a review diff.
 *
 * These scanners need no external binary. They attach to static-analysis
 * results the same way the AISVS scan does, and they do not run as part of
 * `ghagga audit` or `ghagga health`.
 */

import type { ToolResult } from '../types.js';
import { scanCicdWeakening } from './cicd.js';
import { scanMigrations } from './migrations.js';
import { scanPerformance } from './performance.js';
import { scanResilience } from './resilience.js';

export interface ProductionScanInput {
  diff: string;
  repoDir?: string;
}

function resultOf(findings: ToolResult['findings'], started: number): ToolResult {
  return {
    status: 'success',
    findings,
    executionTimeMs: Date.now() - started,
  };
}

/** Run every built-in production scanner. Empty diffs yield empty results. */
export function runProductionStaticScans(input: ProductionScanInput): Record<string, ToolResult> {
  const diff = input.diff ?? '';
  const started = Date.now();
  try {
    return {
      'migration-scan': resultOf(scanMigrations(diff, input.repoDir), started),
      'cicd-scan': resultOf(scanCicdWeakening(diff, input.repoDir), started),
      'resilience-scan': resultOf(scanResilience(diff, input.repoDir), started),
      'performance-scan': resultOf(scanPerformance(diff), started),
    };
  } catch (error) {
    const failed: ToolResult = {
      status: 'error',
      findings: [],
      error: error instanceof Error ? error.message : String(error),
      executionTimeMs: Date.now() - started,
    };
    return {
      'migration-scan': failed,
      'cicd-scan': failed,
      'resilience-scan': failed,
      'performance-scan': failed,
    };
  }
}
