/**
 * Built-in CI/CD weakening checks for GitHub Actions and GitLab CI.
 *
 * Heuristic findings stay at medium. A rule fires only when the changed
 * line is a job-level gate, or when a test dependency actually disappears
 * from a deploy job. Step-level upload and notify settings are ignored.
 */

import type { ReviewFinding } from '../types.js';
import { readCheckoutFile } from './checkout.js';
import { type ProductionDiffFile, parseProductionDiff } from './diff-lines.js';
import { productionFinding } from './finding.js';

export const CICD_SCAN_SOURCE = 'cicd-scan';

const GITHUB_WORKFLOW = /(?:^|\/)\.github\/workflows\/[^/]+\.(yml|yaml)$/;
const GITLAB_CI = /(?:^|\/)\.gitlab-ci\.yml$|(?:^|\/)\.gitlab\/.+\.ya?ml$/;

const TEST_JOB = /^(?:test|tests|lint|typecheck|check|unit|e2e)(?:[-_].*)?$/i;
const DEPLOY_JOB = /(?:^|[-_])(?:deploy|release|publish|ship)(?:$|[-_])/i;
const GATE_DEP = /^(?:test|tests|lint|typecheck|check|unit|e2e)(?:[-_].*)?$/i;

export function isCicdPath(file: string): boolean {
  return GITHUB_WORKFLOW.test(file) || GITLAB_CI.test(file);
}

function indentOf(line: string): number {
  const match = /^( *)/.exec(line);
  return match?.[1]?.length ?? 0;
}

interface JobBlock {
  name: string;
  start: number;
  end: number;
  headerIndent: number;
}

interface WorkflowView {
  lines: { line: number; content: string; added: boolean }[];
  text: string;
}

function workflowView(file: ProductionDiffFile, repoDir?: string): WorkflowView {
  const full = repoDir ? readCheckoutFile(repoDir, file.path) : undefined;
  if (full) {
    const added = new Set(file.lines.filter((line) => line.added).map((line) => line.line));
    const lines = full.split('\n').map((content, index) => ({
      line: index + 1,
      content,
      added: added.has(index + 1),
    }));
    return { lines, text: full };
  }
  return {
    lines: file.lines.map((line) => ({
      line: line.line,
      content: line.content,
      added: line.added,
    })),
    text: file.newSideText,
  };
}

function githubJobs(view: WorkflowView, file: ProductionDiffFile): JobBlock[] {
  const jobs: JobBlock[] = [];
  const sawJobsKey = view.lines.some((line) => /^jobs:\s*$/.test(line.content));
  // A partial hunk often starts inside jobs:. Without the jobs: line, a hunk
  // heading or a 2-space job header is enough to recover the enclosing job.
  let inJobs =
    !sawJobsKey &&
    (file.hunks.some(
      (hunk) => /^jobs:\s*$/.test(hunk.heading) || /^\s{2}[A-Za-z0-9_-]+:\s*$/.test(hunk.heading),
    ) ||
      view.lines.some((line) => /^\s{2}[A-Za-z0-9_-]+:\s*$/.test(line.content)));
  let jobIndent = -1;
  for (const line of view.lines) {
    if (/^jobs:\s*$/.test(line.content)) {
      inJobs = true;
      continue;
    }
    if (!inJobs) continue;
    if (line.content.trim() && indentOf(line.content) === 0) break;
    const header = /^(\s+)([A-Za-z0-9_-]+):\s*$/.exec(line.content);
    if (!header) continue;
    const indent = header[1]?.length ?? 0;
    if (jobIndent < 0) jobIndent = indent;
    if (indent !== jobIndent || !header[2]) continue;
    jobs.push({
      name: header[2],
      start: line.line,
      end: Number.POSITIVE_INFINITY,
      headerIndent: indent,
    });
  }
  for (const hunk of file.hunks) {
    const headingJob = /^\s*([A-Za-z0-9_-]+):\s*$/.exec(hunk.heading)?.[1];
    if (!headingJob || jobs.some((job) => job.name === headingJob)) continue;
    jobs.push({
      name: headingJob,
      start: hunk.startLine - 1,
      end: hunk.endLine + 1,
      headerIndent: 2,
    });
  }
  jobs.sort((left, right) => left.start - right.start);
  for (let i = 0; i < jobs.length; i++) {
    const next = jobs[i + 1];
    const current = jobs[i];
    if (current) current.end = next ? next.start : Number.POSITIVE_INFINITY;
  }
  return jobs;
}

function gitlabJobs(file: ProductionDiffFile): JobBlock[] {
  const jobs: JobBlock[] = [];
  for (const line of file.lines) {
    const header = /^([A-Za-z0-9_-]+):\s*$/.exec(line.content);
    if (!header?.[1]) continue;
    if (['stages', 'variables', 'include', 'workflow', 'default'].includes(header[1])) continue;
    jobs.push({
      name: header[1],
      start: line.line,
      end: Number.POSITIVE_INFINITY,
      headerIndent: 0,
    });
  }
  for (let i = 0; i < jobs.length; i++) {
    const next = jobs[i + 1];
    const current = jobs[i];
    if (current) current.end = next ? next.start : Number.POSITIVE_INFINITY;
  }
  return jobs;
}

function jobAt(jobs: JobBlock[], line: number): JobBlock | undefined {
  return jobs.find((job) => line > job.start && line < job.end);
}

function lineText(view: WorkflowView, line: number): string {
  return view.lines.find((entry) => entry.line === line)?.content ?? '';
}

/** Job-level keys sit one indent under the job header and are not list items. */
function isJobLevelKey(view: WorkflowView, line: number, job: JobBlock): boolean {
  const text = lineText(view, line);
  if (/^\s*-\s/.test(text)) return false;
  const indent = indentOf(text);
  return indent > job.headerIndent && indent <= job.headerIndent + 2;
}

function needsTokens(text: string): string[] {
  const match = /needs:\s*(?:\[([^\]]*)\]|(.+))?/i.exec(text);
  if (!match) return [];
  const body = `${match[1] ?? ''} ${match[2] ?? ''}`;
  return body
    .split(/[,\s]+/)
    .map((token) => token.replace(/['"]/g, '').trim())
    .filter(Boolean);
}

function collectNeeds(lines: string[]): Set<string> {
  const found = new Set<string>();
  let inNeeds = false;
  for (const line of lines) {
    if (/^\s*needs:\s*\[/.test(line) || /^\s*needs:\s+\S/.test(line)) {
      for (const token of needsTokens(line)) found.add(token);
      inNeeds = false;
      continue;
    }
    if (/^\s*needs:\s*$/.test(line)) {
      inNeeds = true;
      continue;
    }
    if (inNeeds) {
      const item = /^\s*-\s*([A-Za-z0-9_-]+)\s*$/.exec(line);
      if (item?.[1]) found.add(item[1]);
      else if (line.trim() && !/^\s*-/.test(line)) inNeeds = false;
    }
  }
  return found;
}

function removedGateDeps(file: ProductionDiffFile, afterText: string): string[] {
  const before = collectNeeds(file.removedText.split('\n'));
  // A removed `- test` item counts even when the `needs:` line itself is context.
  for (const line of file.removedText.split('\n')) {
    const item = /^\s*-\s*([A-Za-z0-9_-]+)\s*$/.exec(line);
    if (item?.[1] && GATE_DEP.test(item[1])) before.add(item[1]);
  }
  const after = collectNeeds(afterText.split('\n'));
  const lost: string[] = [];
  for (const dep of before) {
    if (!GATE_DEP.test(dep)) continue;
    if (after.has(dep)) continue;
    lost.push(dep);
  }
  return lost;
}

function scanGithub(file: ProductionDiffFile, repoDir?: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const view = workflowView(file, repoDir);
  const jobs = githubJobs(view, file);

  for (const line of view.lines) {
    if (!line.added) continue;
    const job = jobAt(jobs, line.line);
    if (!job) continue;

    if (/continue-on-error:\s*true/i.test(line.content) && isJobLevelKey(view, line.line, job)) {
      if (!TEST_JOB.test(job.name)) continue;
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'cicd',
          file: file.path,
          line: line.line,
          ruleId: 'gha-continue-on-error',
          trigger: `Job ${job.name} gains job-level continue-on-error: true.`,
          impact: 'A failing test or check job no longer fails the workflow.',
          suggestion:
            'Keep test and lint jobs blocking. Leave continue-on-error on advisory steps only.',
          source: CICD_SCAN_SOURCE,
        }),
      );
    }

    if (/^\s*if:\s*always\(\)\s*$/i.test(line.content) && isJobLevelKey(view, line.line, job)) {
      if (!DEPLOY_JOB.test(job.name)) continue;
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'cicd',
          file: file.path,
          line: line.line,
          ruleId: 'gha-deploy-always',
          trigger: `Deploy job ${job.name} gains a job-level if: always().`,
          impact: 'Deploy can run after earlier jobs fail.',
          suggestion: 'Run deploy only when its required jobs succeed.',
          source: CICD_SCAN_SOURCE,
        }),
      );
    }
  }

  const lost = removedGateDeps(file, view.text);
  const deployJob = jobs.find((job) => DEPLOY_JOB.test(job.name));
  if (lost.length > 0 && deployJob) {
    findings.push(
      productionFinding({
        severity: 'medium',
        category: 'cicd',
        file: file.path,
        line: Math.max(1, deployJob.start),
        ruleId: 'gha-deploy-needs-removed',
        trigger: `Deploy job ${deployJob.name} no longer needs ${lost.join(', ')}.`,
        impact: 'Deploy can start without those test or check jobs succeeding.',
        suggestion: 'Keep the test and check jobs in the deploy needs list.',
        source: CICD_SCAN_SOURCE,
      }),
    );
  }

  const removedJobs = file.removedText
    .split('\n')
    .map((line) => /^\s{2}([A-Za-z0-9_-]+):\s*$/.exec(line)?.[1])
    .filter((name): name is string => Boolean(name && TEST_JOB.test(name)));
  const addedTestJob =
    jobs.some((job) => TEST_JOB.test(job.name)) ||
    view.lines.some((line) => {
      const name = /^\s{2}([A-Za-z0-9_-]+):\s*$/.exec(line.content)?.[1];
      return Boolean(name && TEST_JOB.test(name));
    });
  if (removedJobs.length > 0 && !addedTestJob) {
    findings.push(
      productionFinding({
        severity: 'medium',
        category: 'cicd',
        file: file.path,
        line: file.lines.find((line) => line.added)?.line,
        ruleId: 'gha-test-job-removed',
        trigger: `The diff removes test job ${removedJobs.join(', ')} and adds no replacement test job.`,
        impact: 'Changes can merge without the automated check that job used to run.',
        suggestion: 'Keep a blocking test job, or rename it without dropping the gate.',
        source: CICD_SCAN_SOURCE,
      }),
    );
  }

  return findings;
}

function scanGitlab(file: ProductionDiffFile, repoDir?: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const view = workflowView(file, repoDir);
  const jobs = gitlabJobs({
    ...file,
    lines: view.lines.map((line) => ({ ...line, file: file.path })),
  });

  for (const line of view.lines) {
    if (!line.added) continue;
    const job = jobAt(jobs, line.line);
    if (!job) continue;

    if (/^\s+allow_failure:\s*true\s*$/i.test(line.content) && TEST_JOB.test(job.name)) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'cicd',
          file: file.path,
          line: line.line,
          ruleId: 'gitlab-allow-failure',
          trigger: `Test job ${job.name} gains allow_failure: true.`,
          impact: 'A failing test job no longer fails the pipeline.',
          suggestion: 'Leave test jobs blocking. Use allow_failure only for advisory jobs.',
          source: CICD_SCAN_SOURCE,
        }),
      );
    }

    // Job-level when: always. artifacts: when: always is a nested key and is ignored.
    if (/^\s{2}when:\s*always\s*$/i.test(line.content) && DEPLOY_JOB.test(job.name)) {
      findings.push(
        productionFinding({
          severity: 'medium',
          category: 'cicd',
          file: file.path,
          line: line.line,
          ruleId: 'gitlab-deploy-when-always',
          trigger: `Deploy job ${job.name} gains job-level when: always.`,
          impact: 'Deploy runs even when earlier jobs failed.',
          suggestion: 'Use when: on_success so deploy waits for a passing pipeline.',
          source: CICD_SCAN_SOURCE,
        }),
      );
    }
  }

  const lost = removedGateDeps(file, view.text);
  const deployJob = jobs.find((job) => DEPLOY_JOB.test(job.name));
  if (lost.length > 0 && deployJob) {
    findings.push(
      productionFinding({
        severity: 'medium',
        category: 'cicd',
        file: file.path,
        line: deployJob.start,
        ruleId: 'gitlab-deploy-needs-removed',
        trigger: `Deploy job ${deployJob.name} no longer needs ${lost.join(', ')}.`,
        impact: 'Deploy can start without those test jobs succeeding.',
        suggestion: 'Keep needs on deploy pointing at the test jobs.',
        source: CICD_SCAN_SOURCE,
      }),
    );
  }

  return findings;
}

/** Scan CI workflow diffs for newly weakened gates. */
export function scanCicdWeakening(diff: string, repoDir?: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  for (const file of parseProductionDiff(diff)) {
    if (file.isDeleted) continue;
    if (GITHUB_WORKFLOW.test(file.path)) findings.push(...scanGithub(file, repoDir));
    else if (GITLAB_CI.test(file.path)) findings.push(...scanGitlab(file, repoDir));
  }
  return findings;
}
