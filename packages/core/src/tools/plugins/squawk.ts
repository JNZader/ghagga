/**
 * Squawk plugin — PostgreSQL migration lint (auto-detect).
 *
 * Runs only on changed migration SQL. Uses a bundled config so a repository
 * .squawk.toml cannot silence rules. If the binary is absent, install logs a
 * warning and run returns no findings instead of failing the review.
 */

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMigrationPath } from '../../production/migrations.js';
import type { FindingSeverity, ReviewFinding } from '../../types.js';
import type { ExecutionContext, RawToolOutput, ToolDefinition } from '../types.js';

const SQUAWK_VERSION = '2.77.0';
const SQUAWK_BIN = '/usr/local/bin/squawk';

interface SquawkMessage {
  message?: string;
  note?: string;
}

interface SquawkResult {
  file?: string;
  line?: number;
  level?: string;
  rule_name?: string;
  messages?: SquawkMessage[];
  message?: string;
}

export function resolveSquawkConfigPath(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  const configPath = join(here, '..', 'squawk-config.toml');
  return existsSync(configPath) ? configPath : undefined;
}

export function mapSquawkSeverity(level: string | undefined): FindingSeverity {
  switch ((level ?? '').toLowerCase()) {
    case 'error':
      return 'high';
    case 'warning':
      return 'medium';
    default:
      return 'low';
  }
}

export function parseSquawkOutput(raw: RawToolOutput, repoDir: string): ReviewFinding[] {
  if (raw.timedOut) return [];
  try {
    const parsed = JSON.parse(raw.stdout) as SquawkResult[] | { results?: SquawkResult[] };
    const results = Array.isArray(parsed) ? parsed : (parsed.results ?? []);
    return results.map((result) => {
      const rule = result.rule_name ?? 'squawk';
      const detail =
        result.message ??
        result.messages
          ?.map((entry) => entry.message ?? entry.note)
          .filter(Boolean)
          .join(' ') ??
        'Migration lint finding';
      const file = (result.file ?? 'unknown').replace(`${repoDir}/`, '');
      return {
        severity: mapSquawkSeverity(result.level),
        category: 'migration',
        file,
        line: typeof result.line === 'number' ? result.line + 1 : undefined,
        message: `[${rule}] Trigger: Squawk reported this statement on a changed migration. Impact: ${detail}`,
        suggestion:
          'Apply the Squawk rule guidance for this statement, or document why the lock is safe.',
        source: 'squawk',
        triggerCondition: 'Squawk reported this statement on a changed migration.',
        impact: detail,
      };
    });
  } catch {
    return [];
  }
}

async function binaryAvailable(ctx: ExecutionContext): Promise<boolean> {
  try {
    await ctx.exec('squawk', ['--version'], { timeoutMs: 10_000 });
    return true;
  } catch {
    return false;
  }
}

export const squawkPlugin: ToolDefinition = {
  name: 'squawk',
  displayName: 'Squawk',
  category: 'quality',
  tier: 'auto-detect',
  version: SQUAWK_VERSION,
  outputFormat: 'json',
  cachePaths: [SQUAWK_BIN],

  detect(files: string[]): boolean {
    return files.some((file) => isMigrationPath(file) && file.endsWith('.sql'));
  },

  async install(ctx: ExecutionContext): Promise<void> {
    if (await binaryAvailable(ctx)) return;

    const cached = await ctx.cacheRestore('squawk', [SQUAWK_BIN]);
    if (cached && (await binaryAvailable(ctx))) return;

    try {
      await ctx.exec(
        'bash',
        [
          '-c',
          `curl -sL "https://github.com/sbdchd/squawk/releases/download/v${SQUAWK_VERSION}/squawk-linux-x64" -o ${SQUAWK_BIN} && chmod +x ${SQUAWK_BIN}`,
        ],
        { timeoutMs: 120_000 },
      );
      await ctx.exec('squawk', ['--version'], { timeoutMs: 10_000 });
      await ctx.cacheSave('squawk', [SQUAWK_BIN]);
    } catch {
      ctx.log('warn', 'Squawk is not installed; skipping migration lint');
    }
  },

  async run(
    ctx: ExecutionContext,
    _repoDir: string,
    files: string[],
    timeout: number,
  ): Promise<RawToolOutput> {
    const sqlFiles = files.filter((file) => isMigrationPath(file) && file.endsWith('.sql'));
    if (sqlFiles.length === 0) {
      return { stdout: '[]', stderr: '', exitCode: 0, timedOut: false };
    }
    if (!(await binaryAvailable(ctx))) {
      ctx.log('warn', 'Squawk is not installed; skipping migration lint');
      return { stdout: '[]', stderr: '', exitCode: 0, timedOut: false };
    }

    const configPath = resolveSquawkConfigPath();
    const args = ['--reporter', 'json', '--pg-version', '11.0'];
    if (configPath) args.push('--config', configPath);
    args.push(...sqlFiles);

    return ctx.exec('squawk', args, {
      timeoutMs: timeout,
      allowExitCodes: [1],
    });
  },

  parse: parseSquawkOutput,
};
