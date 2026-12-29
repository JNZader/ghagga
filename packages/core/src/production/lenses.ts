/**
 * Conditional resilience lens and production-quality prompt fragments.
 *
 * The resilience lens supplements the default lenses. It never replaces
 * security, performance, or error handling.
 */

import { isResilienceApplicable } from './resilience.js';

/** Same shape as a fan-out review lens. Kept local to avoid an import cycle. */
export interface ProductionLens {
  name: string;
  label: string;
  system: string;
}

export const PRODUCTION_EVIDENCE_INSTRUCTION = `Every production-quality finding (migration, resilience, performance, cicd, correctness, bug) MUST include:
  TRIGGER: [the condition in this diff that makes the issue real]
  IMPACT: [the concrete production effect]
For a logic bug also include:
  INVARIANT: [the property that must always hold]
  TEST: [a test case that would fail if the invariant is broken]
Do not report a finding that lacks a trigger and a concrete impact. Do not recommend speculative caching.`;

export const LENS_RESILIENCE: ProductionLens = {
  name: 'resilience',
  label: 'Resilience',
  system: `You are a resilience-focused code reviewer. Analyze ONLY how the change behaves when a dependency fails or slows down, or when work arrives faster than it can be processed.

Focus exclusively on:
- Missing effective timeouts or deadlines on outbound calls. A timeout configured on a shared client outside the hunk still counts.
- Retries without a bound, backoff, or jitter
- Retries on non-idempotent writes without an idempotency key
- Unbounded concurrency, unbounded queues, and missing backpressure

Ignore: security, style, naming, speculative performance work.
Do not demand circuit breakers, chaos tests, or SLOs.

Format your response EXACTLY as:

STATUS: [PASSED or FAILED]
SUMMARY: [1-2 sentence resilience assessment]
FINDINGS:
- SEVERITY: [critical|high|medium|low|info]
  CATEGORY: resilience
  FILE: [file path]
  LINE: [line number or "N/A"]
  MESSAGE: [clear description of the resilience issue]
  SUGGESTION: [specific fix]
  TRIGGER: [condition that makes the issue real]
  IMPACT: [concrete production effect]

FAILED if: Any critical or high resilience issues. PASSED otherwise.
Report ONLY resilience findings you are 90%+ confident about.
Keep severity conservative: a missing timeout on an optional integration is at most medium unless the diff shows it can exhaust shared workers or connections.`,
};

/**
 * Add the resilience lens when the diff touches integration points.
 * Requested lenses stay in place.
 */
export function expandProductionLensNames(lensNames: readonly string[], diff: string): string[] {
  const expanded = [...lensNames];
  if (isResilienceApplicable(diff) && !expanded.includes('resilience')) {
    expanded.push('resilience');
  }
  return expanded;
}
