/**
 * Built-in migration risk checks that work without Squawk.
 *
 * Only newly added or changed migration statements are judged. Initial
 * schema creation, down migrations, down sections, comments, and non-source
 * files under a migrations directory are skipped. Dialect-specific lock
 * rules run only when the dialect is known.
 *
 * - PostgreSQL 11+: ADD COLUMN with a non-volatile DEFAULT is metadata-only.
 * - NOT VALID applies only to CHECK and FOREIGN KEY constraints.
 * - CREATE INDEX without CONCURRENTLY locks writes on an existing table.
 */

import type { ReviewFinding } from '../types.js';
import { readCheckoutFile } from './checkout.js';
import { isTestPath, type ProductionDiffFile, parseProductionDiff } from './diff-lines.js';
import { productionFinding } from './finding.js';
import {
  createdTableNames,
  isDownSectionMarker,
  rollbackOnlyLines,
  stripSqlComments,
  tableNamedBy,
} from './sql-text.js';

export const MIGRATION_SCAN_SOURCE = 'migration-scan';

const MIGRATION_PATH =
  /(?:^|\/)(?:migrations?|migrate|alembic\/versions|db\/migrate|prisma\/migrations|drizzle)(?:\/|$)/i;
const MIGRATION_SOURCE = /\.(?:sql|py|rb|ts|js|go)$/i;
const DOWN_MIGRATION = /(?:^|\/)(?:down\.sql|.+\.down\.sql|.+_down\.sql|down\/)/i;
const INITIAL_NAME = /(?:^|\/)(?:0000|0001)[_-].*(?:init|initial|schema)/i;

const VOLATILE_DEFAULT =
  /\bDEFAULT\s+(?:random\s*\(|clock_timestamp\s*\(|nextval\s*\(|gen_random_uuid\s*\(|uuid_generate_v4\s*\()/i;
const NON_VOLATILE_DEFAULT = /\bDEFAULT\b/i;

export type SqlDialect = 'postgres' | 'mysql' | 'sqlite' | 'generic';

export function isMigrationPath(file: string): boolean {
  if (isTestPath(file)) return false;
  if (DOWN_MIGRATION.test(file)) return false;
  if (!MIGRATION_SOURCE.test(file)) return false;
  if (MIGRATION_PATH.test(file)) return true;
  return /\.sql$/i.test(file) && /migrat/i.test(file);
}

const REPO_SIGNAL_FILES = [
  'prisma/schema.prisma',
  'schema.prisma',
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Gemfile',
  'drizzle.config.ts',
  'drizzle.config.js',
];

/** Dialect hints from repository config, when a checkout is available. */
export function repositoryDialectSignals(repoDir: string | undefined, diffText: string): string {
  const parts = [diffText];
  if (!repoDir) return parts.join('\n');
  for (const file of REPO_SIGNAL_FILES) {
    const text = readCheckoutFile(repoDir, file);
    if (text) parts.push(text);
  }
  return parts.join('\n');
}

export function detectSqlDialect(file: string, text: string, repoSignals = ''): SqlDialect {
  const local = `${file}\n${text}`.toLowerCase();
  const repo = repoSignals.toLowerCase();
  const prisma = /provider\s*=\s*["'](sqlite|mysql|postgres(?:ql)?)["']/.exec(repo)?.[1];
  if (prisma === 'sqlite') return 'sqlite';
  if (prisma === 'mysql') return 'mysql';
  if (prisma === 'postgres' || prisma === 'postgresql') return 'postgres';
  if (
    /\bsqlite\b/.test(local) ||
    file.endsWith('.sqlite.sql') ||
    /provider\s*=\s*["']sqlite["']/.test(repo)
  ) {
    return 'sqlite';
  }
  if (
    /\bmysql\b|\bmariadb\b/.test(local) ||
    /provider\s*=\s*["']mysql["']/.test(repo) ||
    /"mysql2?"\s*:/.test(repo)
  ) {
    return 'mysql';
  }
  if (
    /\bpostgres(?:ql)?\b|\bconcurrently\b|\bnot valid\b|\bjsonb\b/.test(local) ||
    /provider\s*=\s*["']postgres(?:ql)?["']/.test(repo) ||
    /\b(?:psycopg2?|asyncpg|pgx|lib\/pq)\b/.test(repo) ||
    /"pg"\s*:/.test(repo) ||
    /dialect\s*[:=]\s*["']postgresql["']/.test(repo)
  ) {
    return 'postgres';
  }
  // Plain SQL migrations are PostgreSQL unless MySQL or SQLite evidence is visible.
  // Repository signals above override this when the checkout or the diff shows them.
  if (/\.sql$/i.test(file)) return 'postgres';
  return 'generic';
}

/** Place hunk lines at their real line numbers so rollback markers keep their position. */
function alignedHunkText(file: ProductionDiffFile): string {
  const max = file.lines.reduce((highest, line) => Math.max(highest, line.line), 0);
  const rows = Array.from({ length: max }, () => '');
  for (const line of file.lines) rows[line.line - 1] = line.content;
  return rows.join('\n');
}

/** Added lines that belong to the up migration, with comments removed. */
export function upMigrationLines(
  file: ProductionDiffFile,
  fullText?: string,
): ProductionDiffFile['lines'] {
  const aligned = fullText ?? alignedHunkText(file);
  const rollback = rollbackOnlyLines(aligned);
  const kept: ProductionDiffFile['lines'] = [];
  let inDown = false;
  for (const line of file.lines) {
    if (isDownSectionMarker(line.content)) inDown = true;
    else if (/^\s*(?:--\s*\+goose\s+Up|--\s*migrate:up|def\s+upgrade\s*\()/i.test(line.content)) {
      inDown = false;
    }
    if (!line.added) continue;
    if (rollback?.has(line.line) || inDown) continue;
    if (isDownSectionMarker(line.content)) continue;
    const stripped = stripSqlComments(line.content).trimEnd();
    if (!stripped.trim()) continue;
    kept.push({ ...line, content: stripped });
  }
  return kept;
}

export function isInitialSchema(file: ProductionDiffFile): boolean {
  if (!file.isNew) return false;
  if (INITIAL_NAME.test(file.path)) return true;
  const text = upMigrationLines(file)
    .map((line) => line.content)
    .join('\n');
  if (!text.trim()) return false;
  const hasAlter = /\bALTER\s+TABLE\b/i.test(text);
  const hasDrop = /\bDROP\s+(?:TABLE|COLUMN|INDEX)\b/i.test(text);
  const hasRename = /\bALTER\s+TABLE\b[\s\S]*\bRENAME\b/i.test(text);
  const hasCreate = /\bCREATE\s+(?:TABLE|TYPE|SCHEMA)\b/i.test(text);
  return hasCreate && !hasAlter && !hasDrop && !hasRename;
}

interface Statement {
  text: string;
  line: number;
}

function splitStatements(file: ProductionDiffFile, fullText?: string): Statement[] {
  const statements: Statement[] = [];
  let buffer = '';
  let startLine = 0;

  const flush = () => {
    const text = buffer.trim();
    if (text) statements.push({ text, line: startLine || 1 });
    buffer = '';
    startLine = 0;
  };

  for (const line of upMigrationLines(file, fullText)) {
    if (!startLine) startLine = line.line;
    buffer += `${line.content}\n`;
    if (line.content.includes(';')) flush();
  }
  flush();
  return statements;
}

function scanStatement(
  file: ProductionDiffFile,
  statement: Statement,
  dialect: SqlDialect,
  created: Set<string>,
  inTransaction: boolean,
  upText: string,
): ReviewFinding[] {
  const sql = statement.text.replace(/\s+/g, ' ');
  const findings: ReviewFinding[] = [];
  const table = tableNamedBy(sql);
  const existingTable = Boolean(table && !created.has(table));

  const push = (
    ruleId: string,
    severity: ReviewFinding['severity'],
    trigger: string,
    impact: string,
    suggestion: string,
  ) => {
    findings.push(
      productionFinding({
        severity,
        category: 'migration',
        file: file.path,
        line: statement.line,
        ruleId,
        trigger,
        impact,
        suggestion,
        source: MIGRATION_SCAN_SOURCE,
      }),
    );
  };

  if (/\bDROP\s+TABLE\b/i.test(sql) && existingTable) {
    push(
      'drop-table',
      'high',
      `This migration drops table ${table} while the previous application version may still read it.`,
      'The running version fails queries against the dropped table during a rolling deploy or rollback.',
      'Drop the table only after every running version has stopped using it (expand and contract).',
    );
  }

  if (/\bALTER\s+TABLE\b/i.test(sql) && /\bDROP\s+COLUMN\b/i.test(sql) && existingTable) {
    push(
      'drop-column',
      'high',
      `This migration drops a column on existing table ${table}.`,
      'The currently running application version can still read or write that column and will error until it is redeployed.',
      'Stop reading and writing the column in one release, then drop it in a later migration.',
    );
  }

  if (/\bALTER\s+TABLE\b/i.test(sql) && /\bRENAME\b/i.test(sql) && existingTable) {
    push(
      'rename-object',
      'high',
      `This migration renames table or column on ${table}, which the running version may still reference.`,
      'Old application instances keep using the previous name and fail until the deploy finishes.',
      'Add the new name, dual-write or dual-read, then remove the old name in a later release.',
    );
  }

  if (dialect === 'postgres') {
    if (
      /\bCREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(sql) &&
      !/\bCONCURRENTLY\b/i.test(sql) &&
      existingTable
    ) {
      push(
        'index-not-concurrent',
        'medium',
        `CREATE INDEX on existing table ${table} does not use CONCURRENTLY.`,
        'PostgreSQL takes a SHARE lock that blocks writes for the duration of the build.',
        'Use CREATE INDEX CONCURRENTLY outside a transaction, or accept the write lock only on a small table.',
      );
    }

    if (/\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY\b/i.test(sql) && inTransaction) {
      push(
        'concurrent-index-in-transaction',
        'medium',
        'CREATE INDEX CONCURRENTLY appears inside a transaction block.',
        'PostgreSQL rejects CONCURRENTLY inside a transaction, so the migration fails or the concurrent build never runs.',
        'Run the concurrent index in a non-transactional migration step.',
      );
    }

    if (
      /\bADD\s+(?:CONSTRAINT\s+\S+\s+)?(?:CHECK|FOREIGN\s+KEY)\b/i.test(sql) &&
      !/\bNOT\s+VALID\b/i.test(sql) &&
      existingTable
    ) {
      push(
        'constraint-without-not-valid',
        'medium',
        `A CHECK or FOREIGN KEY is added on existing table ${table} without NOT VALID.`,
        'PostgreSQL validates every existing row while holding a lock that blocks writes.',
        'Add the constraint with NOT VALID, then VALIDATE CONSTRAINT in a later step. NOT VALID does not apply to UNIQUE or NOT NULL.',
      );
    }

    if (
      /\bADD\s+(?:CONSTRAINT\s+\S+\s+)?UNIQUE\b/i.test(sql) &&
      existingTable &&
      !/\bUSING\s+INDEX\b/i.test(sql)
    ) {
      push(
        'unique-without-concurrent-index',
        'medium',
        `A UNIQUE constraint is added on existing table ${table} without a concurrent unique index.`,
        'PostgreSQL builds the unique index under an ACCESS EXCLUSIVE lock. NOT VALID does not apply to UNIQUE constraints.',
        'CREATE UNIQUE INDEX CONCURRENTLY, then ALTER TABLE ... ADD CONSTRAINT ... UNIQUE USING INDEX.',
      );
    }

    if (/\bADD\s+COLUMN\b/i.test(sql) && VOLATILE_DEFAULT.test(sql)) {
      push(
        'volatile-default',
        'high',
        'ADD COLUMN uses a volatile default such as random(), clock_timestamp(), or nextval().',
        'PostgreSQL rewrites the whole table and holds an ACCESS EXCLUSIVE lock for the rewrite.',
        'Add the column without a volatile default, backfill in batches, then set the default if needed.',
      );
    } else if (
      /\bADD\s+COLUMN\b/i.test(sql) &&
      /\bNOT\s+NULL\b/i.test(sql) &&
      !NON_VOLATILE_DEFAULT.test(sql) &&
      existingTable
    ) {
      push(
        'not-null-without-default',
        'medium',
        `ADD COLUMN ... NOT NULL without a default on existing table ${table}.`,
        'PostgreSQL must check every existing row, which locks the table for the scan.',
        'Add the column as nullable, backfill, then SET NOT NULL after a validated CHECK (col IS NOT NULL) on PostgreSQL 12+.',
      );
    }

    if (
      /\bSET\s+NOT\s+NULL\b/i.test(sql) &&
      existingTable &&
      !(/\bCHECK\s*\([^)]*IS\s+NOT\s+NULL/i.test(upText) && /\bVALIDATE\b/i.test(upText))
    ) {
      push(
        'set-not-null',
        'medium',
        `SET NOT NULL on existing table ${table} without a validated CHECK (col IS NOT NULL).`,
        'PostgreSQL scans the table under ACCESS EXCLUSIVE unless a validated CHECK already proves the column is non-null (PostgreSQL 12+).',
        'Add CHECK (col IS NOT NULL) NOT VALID, validate it, then SET NOT NULL.',
      );
    }

    if (/\bVACUUM\s+FULL\b/i.test(sql) || /\bCLUSTER\b/i.test(sql)) {
      push(
        'vacuum-full-or-cluster',
        'high',
        'The migration runs VACUUM FULL or CLUSTER.',
        'Both rewrite the table under ACCESS EXCLUSIVE and block reads and writes.',
        'Use regular VACUUM, or schedule the rewrite in a maintenance window.',
      );
    }
  }

  if (dialect === 'mysql') {
    if (
      (/\bALTER\s+TABLE\b/i.test(sql) || /\bCREATE\s+(?:UNIQUE\s+)?INDEX\b/i.test(sql)) &&
      existingTable &&
      !/\bALGORITHM\s*=\s*(?:INPLACE|INSTANT)\b/i.test(sql) &&
      !/\bLOCK\s*=\s*NONE\b/i.test(sql)
    ) {
      push(
        'mysql-locking-ddl',
        'medium',
        'MySQL DDL on an existing table does not request ALGORITHM=INPLACE/INSTANT or LOCK=NONE.',
        'The server may copy the table and block writes for the duration of the change.',
        'Use online DDL options the engine supports, or an online schema-change tool.',
      );
    }
  }

  if (dialect === 'sqlite') {
    if (
      existingTable &&
      (/\bDROP\s+COLUMN\b/i.test(sql) ||
        (/\bALTER\s+TABLE\b/i.test(sql) && /\bRENAME\b/i.test(sql)))
    ) {
      push(
        'sqlite-rebuild',
        'medium',
        'SQLite DROP COLUMN or RENAME can rebuild the table depending on version and statement.',
        'The rebuild copies the table and blocks writers until it finishes.',
        'Confirm the SQLite version supports the in-place form, or run the rebuild when writers are idle.',
      );
    }
  }

  return findings;
}

/** Scan newly added migration SQL in a unified diff. */
export function scanMigrations(diff: string, repoDir?: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const seen = new Set<string>();
  const repoSignals = repositoryDialectSignals(repoDir, diff);

  for (const file of parseProductionDiff(diff)) {
    if (file.isDeleted) continue;
    if (!isMigrationPath(file.path)) continue;
    const fullText = repoDir ? readCheckoutFile(repoDir, file.path) : undefined;
    if (isInitialSchema(file)) continue;

    const upLines = upMigrationLines(file, fullText);
    const upText = upLines.map((line) => line.content).join('\n');
    const dialect = detectSqlDialect(
      file.path,
      `${file.addedText}\n${fullText ?? ''}`,
      repoSignals,
    );
    const created = createdTableNames(upText);
    const inTransaction = /\bBEGIN\b/i.test(upText) || /\bSTART\s+TRANSACTION\b/i.test(upText);

    for (const statement of splitStatements(file, fullText)) {
      for (const finding of scanStatement(
        file,
        statement,
        dialect,
        created,
        inTransaction,
        upText,
      )) {
        const key = `${finding.file}:${finding.line}:${finding.message}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push(finding);
      }
    }
  }

  return findings;
}

/** True when the diff touches a migration file the built-in scanner would judge. */
export function diffTouchesMigrations(diff: string): boolean {
  return parseProductionDiff(diff).some(
    (file) => !file.isDeleted && isMigrationPath(file.path) && !isInitialSchema(file),
  );
}

/** True when Squawk should skip this changed migration file. */
export function shouldSkipSquawkFile(diff: string, filePath: string): boolean {
  if (DOWN_MIGRATION.test(filePath)) return true;
  const file = parseProductionDiff(diff).find((entry) => entry.path === filePath);
  if (!file) return false;
  return isInitialSchema(file);
}
