/**
 * Built-in CI/CD weakening checks for GitHub Actions and GitLab CI.
 *
 * These look at the diff, not the whole pipeline. They complement zizmor
 * (workflow security) and actionlint (workflow syntax). A finding is
 * emitted only when the change itself makes a check non-blocking, removes
 * a test gate, or lets deploy run without tests.
 */

import type { ReviewFinding } from '../types.js';
import { type ProductionDiffFile, parseProductionDiff } from './diff-lines.js';
import { productionFinding } from './finding.js';

export const CICD_SCAN_SOURCE = 'cicd-scan';

const GITHUB_WORKFLOW = /(?:^|\/)\.github\/workflows\/[^/]+\.(yml|yaml)$/;
const GITLAB_CI = /(?:^|\/)\.gitlab-ci\.yml$|(?:^|\/)\.gitlab\/.+\.ya?ml$/;

const TEST_JOB = /\b(test|tests|lint|typecheck|check|coverage|unit|e2e)\b/i;
const DEPLOY_JOB = /\b(deploy|release|publish|ship)\b/i;

export function isCicdPath(file: string): boolean {
  return GITHUB_WORKFLOW.test(file) || GITLAB_CI.test(file);
}

function removedHas(file: ProductionDiffFile, pattern: RegExp): boolean {
  return pattern.test(file.removedText);
}

function firstAddedLine(file: ProductionDiffFile, pattern: RegExp): number | undefined {
  return file.lines.find((line) => line.added && pattern.test(line.content))?.line;
}

/** New-side text around a line, so a gate change is judged with its job. */
function windowAround(file: ProductionDiffFile, line: number | undefined, radius = 12): string {
  if (typeof line !== 'number') return file.addedText;
  return file.lines
    .filter((entry) => Math.abs(entry.line - line) <= radius)
    .map((entry) => entry.content)
    .join('\n');
}

function scanGithub(file: ProductionDiffFile): ReviewFinding[] {
  const findings: ReviewFinding[] = [];

  const continueLine = firstAddedLine(file, /continue-on-error:\s*true/i);
  if (continueLine && TEST_JOB.test(windowAround(file, continueLine))) {
    findings.push(
      productionFinding({
        severity: 'high',
        category: 'cicd',
        file: file.path,
        line: continueLine,
        ruleId: 'gha-continue-on-error',
        trigger: 'The diff adds continue-on-error: true on a workflow that runs tests or checks.',
        impact:
          'A failing test or check no longer fails the job, so a broken change can merge or deploy.',
        suggestion:
          'Keep test and lint jobs blocking. Use continue-on-error only for advisory scanners.',
        source: CICD_SCAN_SOURCE,
      }),
    );
  }

  const alwaysLine = firstAddedLine(file, /if:\s*always\(\)/i);
  if (alwaysLine && DEPLOY_JOB.test(windowAround(file, alwaysLine))) {
    findings.push(
      productionFinding({
        severity: 'high',
        category: 'cicd',
        file: file.path,
        line: alwaysLine,
        ruleId: 'gha-deploy-always',
        trigger: 'A deploy job gains if: always() while the workflow still defines test jobs.',
        impact: 'Deploy can run after tests fail, so an unverified build can reach production.',
        suggestion: 'Make deploy need the test jobs and run only when those jobs succeed.',
        source: CICD_SCAN_SOURCE,
      }),
    );
  }

  if (
    removedHas(file, /^\s*needs:\s*.*\b(test|lint|typecheck|check)\b/im) &&
    DEPLOY_JOB.test(file.addedText || file.newSideText)
  ) {
    findings.push(
      productionFinding({
        severity: 'high',
        category: 'cicd',
        file: file.path,
        line: firstAddedLine(file, DEPLOY_JOB) ?? file.lines.find((line) => line.added)?.line,
        ruleId: 'gha-deploy-needs-removed',
        trigger: 'The diff removes a needs: dependency from tests or checks on a deploy workflow.',
        impact:
          'Deploy no longer waits for those checks, so a failing test does not block release.',
        suggestion: 'Restore needs: on the deploy job so it waits for the test and check jobs.',
        source: CICD_SCAN_SOURCE,
      }),
    );
  }

  if (removedHas(file, /^\s*(test|lint|typecheck|unit|e2e)[\w-]*:\s*$/im)) {
    findings.push(
      productionFinding({
        severity: 'medium',
        category: 'cicd',
        file: file.path,
        line: file.lines.find((line) => line.added)?.line,
        ruleId: 'gha-test-job-removed',
        trigger: 'The diff removes a test, lint, or typecheck job from the workflow.',
        impact: 'Changes can merge without the automated check that job used to run.',
        suggestion: 'Keep the test gate, or replace it with an equivalent blocking job.',
        source: CICD_SCAN_SOURCE,
      }),
    );
  }

  return findings;
}

function scanGitlab(file: ProductionDiffFile): ReviewFinding[] {
  const findings: ReviewFinding[] = [];

  const allowLine = firstAddedLine(file, /allow_failure:\s*true/i);
  if (allowLine && TEST_JOB.test(windowAround(file, allowLine))) {
    findings.push(
      productionFinding({
        severity: 'high',
        category: 'cicd',
        file: file.path,
        line: allowLine,
        ruleId: 'gitlab-allow-failure',
        trigger:
          'The diff adds allow_failure: true on a GitLab pipeline that runs tests or checks.',
        impact: 'A failing test job no longer fails the pipeline, so merge is not blocked.',
        suggestion: 'Leave test jobs blocking. Use allow_failure only for advisory jobs.',
        source: CICD_SCAN_SOURCE,
      }),
    );
  }

  if (
    removedHas(file, /^\s*needs:\s*$|^\s*-\s*(test|lint|typecheck)\b/im) &&
    DEPLOY_JOB.test(file.newSideText)
  ) {
    findings.push(
      productionFinding({
        severity: 'high',
        category: 'cicd',
        file: file.path,
        line: firstAddedLine(file, DEPLOY_JOB),
        ruleId: 'gitlab-deploy-needs-removed',
        trigger: 'The diff removes a needs dependency on tests from a GitLab deploy job.',
        impact: 'Deploy can start without the test jobs succeeding.',
        suggestion:
          'Keep needs: on deploy pointing at the test jobs, or keep deploy in a later stage.',
        source: CICD_SCAN_SOURCE,
      }),
    );
  }

  const whenLine = firstAddedLine(file, /when:\s*always/i);
  if (whenLine && DEPLOY_JOB.test(windowAround(file, whenLine))) {
    findings.push(
      productionFinding({
        severity: 'high',
        category: 'cicd',
        file: file.path,
        line: whenLine,
        ruleId: 'gitlab-deploy-when-always',
        trigger: 'A GitLab deploy job gains when: always.',
        impact: 'Deploy runs even when earlier test jobs failed.',
        suggestion: 'Use when: on_success so deploy waits for a passing pipeline.',
        source: CICD_SCAN_SOURCE,
      }),
    );
  }

  return findings;
}

/** Scan CI workflow diffs for newly weakened gates. */
export function scanCicdWeakening(diff: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  for (const file of parseProductionDiff(diff)) {
    if (file.isDeleted) continue;
    if (GITHUB_WORKFLOW.test(file.path)) findings.push(...scanGithub(file));
    else if (GITLAB_CI.test(file.path)) findings.push(...scanGitlab(file));
  }
  return findings;
}
