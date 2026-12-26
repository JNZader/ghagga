/**
 * `ghagga dismiss` command.
 *
 * Saves a dismissed finding as a negative example in the memory database
 * so the review pipeline will suppress it in future reviews.
 *
 * Usage:
 *   ghagga dismiss <finding-hash> --category <name> [--file <path>] [--reason <text>] [--pattern <text>]
 *   ghagga dismiss list
 *   ghagga dismiss remove <finding-hash>
 */

import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import {
  deleteNegativePatternsByFindingHash,
  detectStacks,
  extractNegativePatternsFromDismissal,
  fingerprintContext,
  persistNegativePattern,
  SqliteMemoryStorage,
  type SqliteMemoryStorage as SqliteMemoryStorageType,
} from 'ghagga-core';
import { getConfigDir } from '../lib/config.js';
import { resolveProjectId } from '../lib/git.js';
import * as tui from '../ui/tui.js';
import { formatTable, openMemoryOrExit, truncate } from './memory/utils.js';

async function openOrCreateMemory(): Promise<{
  storage: SqliteMemoryStorageType;
  dbPath: string;
  created: boolean;
}> {
  const configDir = getConfigDir();
  const dbPath = join(configDir, 'memory.db');
  if (existsSync(dbPath)) {
    const { storage } = await openMemoryOrExit();
    return { storage, dbPath, created: false };
  }
  mkdirSync(configDir, { recursive: true });
  const storage = await SqliteMemoryStorage.create(dbPath);
  return { storage, dbPath, created: true };
}

export const dismissCommand = new Command('dismiss')
  .description('Dismiss a finding so it does not appear in future reviews')
  .argument('[finding-hash]', 'Finding hash to dismiss')
  .option('--file <path>', 'File path the finding was reported on')
  .option('--category <name>', 'Finding category (e.g., "security", "style")')
  .option('--reason <text>', 'Optional reason for dismissal')
  .option('--pattern <text>', 'Human-readable description of the dismissed pattern')
  .action(
    async (
      findingHash: string | undefined,
      opts: { file?: string; category?: string; reason?: string; pattern?: string },
    ) => {
      if (!findingHash) {
        dismissCommand.help();
        return;
      }

      if (!opts.category) {
        tui.log.error('Error: --category is required (e.g., --category security)');
        process.exit(1);
      }

      const { storage, created } = await openOrCreateMemory();
      try {
        const filePath = opts.file;
        const contextHash = filePath
          ? fingerprintContext(filePath)
          : fingerprintContext(findingHash);

        (storage as SqliteMemoryStorageType).saveNegativeExample({
          findingHash,
          contextHash,
          category: opts.category,
          reason: opts.reason,
          filePath,
          createdAt: new Date(),
        });

        const patternText = opts.pattern ?? opts.reason;
        const stacks = filePath ? detectStacks([filePath]) : [];
        const negativePatterns = extractNegativePatternsFromDismissal({
          category: opts.category,
          file: filePath,
          pattern: patternText,
          reason: opts.reason,
          source: 'dismissal',
          findingHash,
        });
        const project = resolveProjectId(process.cwd());
        for (const pattern of negativePatterns) {
          await persistNegativePattern(storage, project, pattern);
        }

        const notes: string[] = [];
        if (created) {
          notes.push('initialized memory.db');
        }
        if (!filePath) {
          tui.log.warn(
            'Warning: --file was not provided; stack-scoped pattern stored under a generic key.',
          );
        } else if (stacks.length === 0) {
          tui.log.warn(
            `Warning: could not detect a stack from ${filePath}; stack-scoped pattern stored under a generic key.`,
          );
        }

        const stackSaved =
          negativePatterns.length > 0 && filePath && stacks.length > 0
            ? `\n  stack pattern: ${negativePatterns.map((pattern) => pattern.stack).join(', ')}`
            : negativePatterns.length > 0
              ? '\n  stack pattern: generic (not stack-specific)'
              : '\n  stack pattern: not saved';

        tui.log.success(
          `✓ Finding dismissed — will not appear in future reviews\n  hash: ${findingHash}\n  category: ${opts.category}${opts.reason ? `\n  reason: ${opts.reason}` : ''}${stackSaved}${notes.length > 0 ? `\n  ${notes.join('; ')}` : ''}`,
        );
      } finally {
        await storage.close();
      }
    },
  );

dismissCommand
  .command('list')
  .description('List all dismissed findings')
  .action(async () => {
    const { storage } = await openMemoryOrExit();
    try {
      const examples = (storage as SqliteMemoryStorageType).getAllNegativeExamples();

      if (examples.length === 0) {
        tui.log.info('No dismissed findings.');
        return;
      }

      const headers = ['Hash', 'Category', 'File', 'Reason', 'Date'];
      const widths = [12, 16, 30, 24, 12];

      const rows = examples.map((ex) => [
        ex.findingHash.slice(0, 10),
        truncate(ex.category, 14),
        truncate(ex.filePath ?? '(global)', 28),
        truncate(ex.reason ?? '—', 22),
        ex.createdAt.toISOString().slice(0, 10),
      ]);

      tui.log.message(formatTable(headers, rows, widths));
    } finally {
      await storage.close();
    }
  });

dismissCommand
  .command('remove <finding-hash>')
  .description('Re-enable a previously dismissed finding')
  .action(async (findingHash: string) => {
    const { storage } = await openMemoryOrExit();
    try {
      const deleted = (storage as SqliteMemoryStorageType).deleteNegativeExample(findingHash);
      const project = resolveProjectId(process.cwd());
      const removedPatterns = await deleteNegativePatternsByFindingHash(
        storage,
        project,
        findingHash,
      );
      if (deleted || removedPatterns > 0) {
        tui.log.success('✓ Dismissal removed — finding will appear in future reviews');
      } else {
        tui.log.info(`No dismissed finding found with hash: ${findingHash}`);
      }
    } finally {
      await storage.close();
    }
  });
