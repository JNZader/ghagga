/**
 * actionlint plugin — GitHub Actions workflow syntax (auto-detect).
 *
 * Complements zizmor: actionlint reports workflow correctness, not security
 * pinning or injection. Uses a bundled config so a repository
 * .github/actionlint.yaml cannot silence checks. Missing binary skips cleanly.
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReviewFinding } from '../../types.js';
import type { ExecutionContext, RawToolOutput, ToolDefinition } from '../types.js';

const ACTIONLINT_VERSION = '1.7.12';
const ACTIONLINT_BIN = '/usr/local/bin/actionlint';
const WORKFLOW_PATTERN = /(^|\/)\.github\/workflows\/[^/]+\.(yml|yaml)$/;

interface ActionlintError {
  message?: string;
  filepath?: string;
  line?: number;
  kind?: string;
}

export function resolveActionlintConfigPath(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const configPath = join(here, '..', 'actionlint.yaml');
  return existsSync(configPath) ? configPath : undefined;
}

export function parseActionlintOutput(raw: RawToolOutput, repoDir: string): ReviewFinding[] {
  if (raw.timedOut) return [];
  try {
    const parsed = JSON.parse(raw.stdout) as ActionlintError[];
    if (!Array.isArray(parsed)) return [];
    return parsed.map((entry) => {
      const kind = entry.kind ?? 'workflow';
      const detail = entry.message ?? 'Workflow syntax issue';
      return {
        severity: 'medium' as const,
        category: 'cicd',
        file: (entry.filepath ?? 'unknown').replace(`${repoDir}/`, ''),
        line: entry.line,
        message: `[${kind}] Trigger: actionlint rejected this workflow construct. Impact: ${detail}`,
        suggestion: 'Fix the workflow syntax or expression actionlint reported.',
        source: 'actionlint',
        triggerCondition: 'actionlint rejected this workflow construct.',
        impact: detail,
      };
    });
  } catch {
    return [];
  }
}

async function binaryAvailable(ctx: ExecutionContext): Promise<boolean> {
  try {
    await ctx.exec('actionlint', ['-version'], { timeoutMs: 10_000 });
    return true;
  } catch {
    return false;
  }
}

export const actionlintPlugin: ToolDefinition = {
  name: 'actionlint',
  displayName: 'actionlint',
  category: 'quality',
  tier: 'auto-detect',
  version: ACTIONLINT_VERSION,
  outputFormat: 'json',
  cachePaths: [ACTIONLINT_BIN],

  detect(files: string[]): boolean {
    return files.some((file) => WORKFLOW_PATTERN.test(file));
  },

  async install(ctx: ExecutionContext): Promise<void> {
    if (await binaryAvailable(ctx)) return;

    const cached = await ctx.cacheRestore('actionlint', [ACTIONLINT_BIN]);
    if (cached && (await binaryAvailable(ctx))) return;

    try {
      await ctx.exec(
        'bash',
        [
          '-c',
          `curl -sL "https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz" -o /tmp/actionlint.tgz && tar -xzf /tmp/actionlint.tgz -C /tmp actionlint && mv /tmp/actionlint ${ACTIONLINT_BIN} && chmod +x ${ACTIONLINT_BIN}`,
        ],
        { timeoutMs: 120_000 },
      );
      await ctx.exec('actionlint', ['-version'], { timeoutMs: 10_000 });
      await ctx.cacheSave('actionlint', [ACTIONLINT_BIN]);
    } catch {
      ctx.log('warn', 'actionlint is not installed; skipping workflow lint');
    }
  },

  async run(
    ctx: ExecutionContext,
    _repoDir: string,
    files: string[],
    timeout: number,
  ): Promise<RawToolOutput> {
    const workflows = files.filter((file) => WORKFLOW_PATTERN.test(file));
    if (workflows.length === 0) {
      return { stdout: '[]', stderr: '', exitCode: 0, timedOut: false };
    }
    if (!(await binaryAvailable(ctx))) {
      ctx.log('warn', 'actionlint is not installed; skipping workflow lint');
      return { stdout: '[]', stderr: '', exitCode: 0, timedOut: false };
    }

    const configPath = resolveActionlintConfigPath();
    const args = ['-format', '{{json .}}', '-shellcheck=', '-pyflakes='];
    if (configPath) args.push('-config-file', configPath);
    args.push(...workflows);

    return ctx.exec('actionlint', args, {
      timeoutMs: timeout,
      allowExitCodes: [1],
    });
  },

  parse: parseActionlintOutput,
};
