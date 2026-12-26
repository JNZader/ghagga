/**
 * Conditional OWASP AISVS scan for LLM / RAG / MCP diffs.
 *
 * The scanner runs only when the diff or stack hints show AI-specific
 * code. Findings keep `category: 'security'` and map to
 * `vulnerabilityType: 'llm'`. Non-AI reviews skip the scan entirely.
 */

import { type AISVSFinding, type AISVSSeverity, scanContentForAISVS } from '../aisvs.js';
import type { ReviewFinding, ToolResult } from '../types.js';
import { attachVulnerabilityType } from './map-static-vulnerability.js';
import { selectVulnerabilityTypes } from './select-vulnerability-lenses.js';
import { collectDiffScanLines } from './variant-search.js';

/** Source stamp for findings produced by the AISVS scanner. */
export const AISVS_SOURCE = 'aisvs';

const TEST_PATH = /(?:^|\/)(?:__tests__|tests?|mocks?|fixtures?)\/|\.(?:test|spec)\.[^/]+$/i;

export interface AisvsScanInput {
  diff: string;
  stackHints?: string;
}

/** True when the `llm` vulnerability class applies to this diff or stack. */
export function isLlmSecurityApplicable(input: AisvsScanInput): boolean {
  return selectVulnerabilityTypes({
    diff: input.diff ?? '',
    stackHints: input.stackHints,
  }).includes('llm');
}

function mapSeverity(severity: AISVSSeverity): ReviewFinding['severity'] {
  return severity;
}

/** Convert one AISVS hit into the shared review-finding contract. */
export function mapAisvsFinding(finding: AISVSFinding): ReviewFinding {
  const point = { file: finding.file, line: finding.line };
  return attachVulnerabilityType({
    severity: mapSeverity(finding.severity),
    category: 'security',
    file: finding.file,
    line: finding.line,
    message: `[${finding.checkId}] ${finding.title}`,
    suggestion: finding.recommendation,
    source: AISVS_SOURCE,
    evidence: finding.match,
    securityTrace: { source: point, path: point, missingGuard: point, sink: point },
    vulnerabilityType: 'llm',
  });
}

/**
 * Scan added diff lines with the AISVS catalog.
 * Callers should gate on {@link isLlmSecurityApplicable} first.
 */
export function scanDiffForAisvs(diff: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const seen = new Set<string>();

  for (const line of collectDiffScanLines(diff)) {
    if (!line.added) continue;
    if (TEST_PATH.test(line.file)) continue;
    for (const hit of scanContentForAISVS(line.content, line.file)) {
      const key = `${line.file}:${line.line}:${hit.checkId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push(mapAisvsFinding({ ...hit, line: line.line }));
    }
  }

  return findings;
}

/**
 * Run AISVS when the change touches LLM/AI/RAG/MCP code.
 * Returns undefined when the class is not applicable so callers can
 * leave static-analysis results unchanged.
 */
export function runAisvsStaticScanIfApplicable(input: AisvsScanInput): ToolResult | undefined {
  if (!isLlmSecurityApplicable(input)) return undefined;
  const started = Date.now();
  try {
    return {
      status: 'success',
      findings: scanDiffForAisvs(input.diff ?? ''),
      executionTimeMs: Date.now() - started,
    };
  } catch (error) {
    return {
      status: 'error',
      findings: [],
      error: error instanceof Error ? error.message : String(error),
      executionTimeMs: Date.now() - started,
    };
  }
}
