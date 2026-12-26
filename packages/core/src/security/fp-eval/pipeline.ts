/**
 * Deterministic security pipeline used by the FP evaluation suite.
 *
 * scan → triage → pre-publish filter. No LLM, no network, no API keys.
 */

import { FINDING_LEDGER_STATUS, type ReviewFinding } from '../../types.js';
import { verifyBeforePublish } from '../verify-before-publish.js';
import { parseDiffSlices } from './diff.js';
import { scanDiffSlices } from './static-scan.js';
import { triageFindings } from './triage.js';

function isOpenSecurityFinding(finding: ReviewFinding): boolean {
  if (finding.ledgerStatus === FINDING_LEDGER_STATUS.refuted) return false;
  const category = finding.category.trim().toLowerCase();
  return category === 'security' || category.includes('vulnerab') || category === 'secrets';
}

/** Run the deterministic scan, triage, and pre-publish filter on a diff. */
export function runDeterministicSecurityPipeline(diff: string): ReviewFinding[] {
  const slices = parseDiffSlices(diff);
  const scanned = scanDiffSlices(slices);
  const triaged = triageFindings(scanned, slices);
  return verifyBeforePublish(triaged);
}

/** Open security findings that would still be published. */
export function openSecurityFindings(findings: readonly ReviewFinding[]): ReviewFinding[] {
  return findings.filter(isOpenSecurityFinding);
}
