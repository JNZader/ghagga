/**
 * Security-class coverage for a completed review.
 *
 * Tracks the 12-class taxonomy (`authz` … `llm`): which classes were
 * actually evaluated (typed LLM lenses, a general security review, and/or
 * mapped static scanners), which did not apply to the diff, and which
 * applied but were omitted (token-budget truncation, configuration, or a
 * failed lens / AI review).
 */

import type { ReviewFinding, ReviewMode, VulnerabilityType } from '../types.js';
import {
  expandSecurityLensNames,
  selectVulnerabilityTypes,
} from './select-vulnerability-lenses.js';
import {
  GENERIC_SECURITY_LENS_NAME,
  isSecurityLensName,
  lensNameForVulnerabilityType,
  VULNERABILITY_TYPES,
  vulnerabilityTypeFromLensName,
} from './vulnerability-types.js';

export type SecurityCoverageStatus = 'evaluated' | 'not-applicable' | 'omitted';

export type SecurityCoverageVia = 'lens' | 'review' | 'static';

export type SecurityOmitReason = 'budget' | 'config' | 'failed' | 'disabled';

export interface SecurityClassCoverage {
  type: VulnerabilityType;
  status: SecurityCoverageStatus;
  via: SecurityCoverageVia[];
  reason?: SecurityOmitReason;
}

export interface SecurityCoverageReport {
  classes: SecurityClassCoverage[];
  evaluated: VulnerabilityType[];
  notApplicable: VulnerabilityType[];
  omitted: Array<{ type: VulnerabilityType; reason: SecurityOmitReason }>;
  /**
   * True when the PR comment should render the coverage section: at least
   * one taxonomy class applied to the diff, a typed security lens ran, or
   * a typed security finding was produced.
   */
  applicable: boolean;
}

export interface CollectSecurityCoverageInput {
  filteredDiff: string;
  truncatedDiff: string;
  stackHints?: string;
  mode: ReviewMode;
  aiEnabled: boolean;
  aiReviewFailed?: boolean;
  lenses?: string[];
  modelsUsed?: string[];
  toolsRun: readonly string[];
  findings: readonly ReviewFinding[];
}

const TRUNCATION_MARKER = '[... diff truncated to fit token budget ...]';

const FAN_OUT_MODES = new Set<ReviewMode>(['fan-out', 'hybrid-4r']);

const DEFAULT_FAN_OUT_LENSES = ['security', 'performance', 'error-handling'] as const;

/**
 * Vulnerability classes a static tool can map deterministically.
 * A class counts as statically evaluated only when it also applied to
 * the diff (or a finding of that type was produced).
 */
const STATIC_TOOL_TYPES: Record<string, readonly VulnerabilityType[]> = {
  gitleaks: ['secrets'],
  trivy: ['supply-chain'],
  zizmor: ['ci', 'secrets', 'supply-chain'],
  semgrep: ['authz', 'injection', 'csrf', 'race', 'upload', 'jwt', 'ssrf', 'secrets'],
  bandit: ['authz', 'injection', 'race', 'upload', 'ssrf', 'secrets', 'logic'],
  'golangci-lint': ['authz', 'injection', 'race', 'upload', 'ssrf', 'secrets', 'logic'],
  aisvs: ['llm'],
};

interface LensRunState {
  ran: Set<string>;
  failed: Set<string>;
}

function parseLensRuns(modelsUsed: readonly string[] | undefined): LensRunState | undefined {
  if (!modelsUsed || modelsUsed.length === 0) return undefined;
  const ran = new Set<string>();
  const failed = new Set<string>();
  let sawLens = false;
  for (const entry of modelsUsed) {
    const colon = entry.indexOf(':');
    if (colon <= 0) continue;
    const name = entry.slice(0, colon);
    if (!isSecurityLensName(name) && name !== GENERIC_SECURITY_LENS_NAME) {
      // Still record non-security lenses so we know modelsUsed is lens-shaped.
      sawLens = true;
      continue;
    }
    sawLens = true;
    if (entry.slice(colon + 1) === 'FAILED') {
      failed.add(name);
    } else {
      ran.add(name);
    }
  }
  return sawLens ? { ran, failed } : undefined;
}

function inferFanOutLenses(input: CollectSecurityCoverageInput): {
  intended: string[];
  ran: Set<string>;
  failed: Set<string>;
} {
  const requested = input.lenses ?? [...DEFAULT_FAN_OUT_LENSES];
  const intended = expandSecurityLensNames(requested, {
    diff: input.truncatedDiff,
    stackHints: input.stackHints,
  });
  const parsed = parseLensRuns(input.modelsUsed);
  if (parsed) {
    return { intended, ran: parsed.ran, failed: parsed.failed };
  }
  // When modelsUsed is empty we cannot tell which lenses actually ran.
  // Do not assume the intended set executed.
  const ran = new Set<string>();
  const failed = new Set<string>();
  if (input.aiReviewFailed) {
    for (const name of intended) {
      if (isSecurityLensName(name)) failed.add(name);
    }
  }
  return { intended, ran, failed };
}

function staticTypesForTools(toolsRun: readonly string[]): Set<VulnerabilityType> {
  const types = new Set<VulnerabilityType>();
  for (const tool of toolsRun) {
    const mapped = STATIC_TOOL_TYPES[tool];
    if (!mapped) continue;
    for (const type of mapped) types.add(type);
  }
  return types;
}

function isCoverageFinding(finding: ReviewFinding): boolean {
  if (finding.ledgerStatus === 'refuted') return false;
  if (finding.source === 'variant-search') return false;
  if (finding.aiFiltered === true) return false;
  return true;
}

function findingTypes(findings: readonly ReviewFinding[]): Set<VulnerabilityType> {
  const types = new Set<VulnerabilityType>();
  for (const finding of findings) {
    if (!isCoverageFinding(finding)) continue;
    if (finding.vulnerabilityType) types.add(finding.vulnerabilityType);
  }
  return types;
}

function wasTruncated(filteredDiff: string, truncatedDiff: string): boolean {
  return truncatedDiff.includes(TRUNCATION_MARKER) || truncatedDiff.length < filteredDiff.length;
}

function requestedSecurityAnalysis(input: CollectSecurityCoverageInput): boolean {
  if (!FAN_OUT_MODES.has(input.mode)) return input.aiEnabled;
  const requested = input.lenses ?? [...DEFAULT_FAN_OUT_LENSES];
  return requested.some((name) => isSecurityLensName(name));
}

/**
 * Collect per-class security coverage for a finished review.
 */
export function collectSecurityCoverage(
  input: CollectSecurityCoverageInput,
): SecurityCoverageReport {
  const stackHints = input.stackHints ?? '';
  const applicableFull = selectVulnerabilityTypes({
    diff: input.filteredDiff,
    stackHints,
  });
  const applicableTrunc = new Set(
    selectVulnerabilityTypes({
      diff: input.truncatedDiff,
      stackHints,
    }),
  );
  const applicableSet = new Set(applicableFull);
  const typedFindings = findingTypes(input.findings);
  const staticCovered = staticTypesForTools(input.toolsRun);
  const truncated = wasTruncated(input.filteredDiff, input.truncatedDiff);
  const fanOut = FAN_OUT_MODES.has(input.mode);
  const fanOutLenses = fanOut ? inferFanOutLenses(input) : undefined;
  const securityRequested = requestedSecurityAnalysis(input);

  const genericLensRan = fanOutLenses?.ran.has(GENERIC_SECURITY_LENS_NAME) ?? false;
  const genericLensFailed = fanOutLenses?.failed.has(GENERIC_SECURITY_LENS_NAME) ?? false;
  const generalReviewRan =
    !fanOut && input.aiEnabled && !input.aiReviewFailed && input.mode !== undefined;

  const classes: SecurityClassCoverage[] = [];
  const evaluated: VulnerabilityType[] = [];
  const notApplicable: VulnerabilityType[] = [];
  const omitted: Array<{ type: VulnerabilityType; reason: SecurityOmitReason }> = [];

  for (const type of VULNERABILITY_TYPES) {
    const applies = applicableSet.has(type) || typedFindings.has(type);
    if (!applies) {
      classes.push({ type, status: 'not-applicable', via: [] });
      notApplicable.push(type);
      continue;
    }

    const via: SecurityCoverageVia[] = [];
    const lensName = lensNameForVulnerabilityType(type);
    const typedLensRan = fanOutLenses?.ran.has(lensName) ?? false;
    const typedLensFailed = fanOutLenses?.failed.has(lensName) ?? false;

    if (typedLensRan) via.push('lens');
    if (
      (generalReviewRan || genericLensRan) &&
      (applicableTrunc.has(type) || typedFindings.has(type) || !truncated)
    ) {
      via.push('review');
    }
    if (staticCovered.has(type)) via.push('static');

    if (via.length > 0) {
      classes.push({ type, status: 'evaluated', via });
      evaluated.push(type);
      continue;
    }

    let reason: SecurityOmitReason = 'config';
    if (typedLensFailed || genericLensFailed || input.aiReviewFailed) {
      reason = 'failed';
    } else if (!input.aiEnabled && !staticCovered.has(type)) {
      reason = 'disabled';
    } else if (truncated && applicableSet.has(type) && !applicableTrunc.has(type)) {
      reason = 'budget';
    } else if (!securityRequested) {
      reason = 'config';
    }

    classes.push({ type, status: 'omitted', via: [], reason });
    omitted.push({ type, reason });
  }

  const typedLensActivity = [...(fanOutLenses?.ran ?? []), ...(fanOutLenses?.failed ?? [])].some(
    (name) => vulnerabilityTypeFromLensName(name) !== undefined,
  );
  const applicable = applicableFull.length > 0 || typedFindings.size > 0 || typedLensActivity;

  return { classes, evaluated, notApplicable, omitted, applicable };
}

/** True when the coverage report should appear on the PR comment. */
export function shouldRenderSecurityCoverage(report: SecurityCoverageReport | undefined): boolean {
  return report?.applicable === true;
}
