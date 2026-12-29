/**
 * Built-in migration risk checks that work without Squawk.
 *
 * Only newly added or changed migration statements are judged. Initial
 * schema creation (a new file that only creates objects) and down
 * migrations are skipped. Dialect rules stay conservative:
 *
 * - PostgreSQL 11+: ADD COLUMN with a non-volatile DEFAULT is metadata-only.
 * - NOT VALID applies only to CHECK and FOREIGN KEY constraints.
 * - CREATE INDEX without CONCURRENTLY locks writes on an existing table.
 */

import type { ReviewFinding } from '../types.js';
import { isTestPath, type ProductionDiffFile, parseProductionDiff } from './diff-lines.js';
import { productionFinding } from './finding.js';

export const MIGRATION_SCAN_SOURCE = 'migration-scan';

const MIGRATION_PATH =
  /(?:^|\/)(?:migrations?|migrate|alembic\/versions|db\/migrate|prisma\/migrations|drizzle)(?:\/|$)/i;
const SQL_FILE = /\.sql$/i;
const DOWN_MIGRATION = /(?:^|\/)(?:down\.sql|.+\.down\.sql|.+_down\.sql|down\/)/i;
const INITIAL_NAME = /(?:^|\/)(?:0000|0001)[_-].*(?:init|initial|schema)/i;

const VOLATILE_DEFAULT =
  /\bDEFAULT\s+(?:random\s*\(|clock_timestamp\s*\(|nextval\s*\(|gen_random_uuid\s*\(|uuid_generate_v4\s*\()/i;
const NON_VOLATILE_DEFAULT = /\bDEFAULT\b/i;

type Dialect = 'postgres' | 'mysql' | 'sqlite' | 'generic';

export function isMigrationPath(file: string): boolean {
  if (isTestPath(file)) return false;
  if (DOWN_MIGRATION.test(file)) return false;
  if (MIGRATION_PATH.test(file)) return true;
  return SQL_FILE.test(file) && /migrat/i.test(file);
}

export function detectSqlDialect(file: string, text: string): Dialect {
  const haystack = `${file}\n${text}`.toLowerCase();
  if (/\bsqlite\b/.test(haystack) || file.endsWith('.sqlite.sql')) return 'sqlite';
  if (/\bmysql\b|\bmariadb\b|algorithm\s*=/.test(haystack)) return 'mysql';
  if (
    /\bpostgres|\bconcurrently\b|\bnot valid\b|\bjsonb\b|\bserial\b/.test(haystack) ||
    /prisma|drizzle|flyway|liquibase/.test(file.toLowerCase())
  ) {
    return 'postgres';
  }
  if (SQL_FILE.test(file) || MIGRATION_PATH.test(file)) return 'postgres';
  return 'generic';
}

function isInitialSchema(file: ProductionDiffFile): boolean {
  if (!file.isNew) return false;
  if (INITIAL_NAME.test(file.path)) return true;
  const text = file.addedText;
  if (!text.trim()) return false;
  const hasAlter = /\bALTER\s+TABLE\b/i.test(text);
  const hasDrop = /\bDROP\s+(?:TABLE|COLUMN|INDEX)\b/i.test(text);
  const hasRename = /\bRENAME\b/i.test(file.addedText);
  const hasCreate = /\bCREATE\s+(?:TABLE|TYPE|SCHEMA)\b/i.test(text);
  return hasCreate && !hasAlter && !hasDrop && !hasRename;
}

function createdTables(text: string): Set<string> {
  const names = new Set<string>();
  const pattern = /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z_][\w.]*)/gi;
  for (const match of text.matchAll(pattern)) {
    if (match[1]) names.add(match[1].toLowerCase());
  }
  return names;
}

function tableOf(statement: string): string | undefined {
  const match =
    /\b(?:ALTER\s+TABLE|CREATE\s+(?:UNIQUE\s+)?INDEX(?:\s+CONCURRENTLY)?(?:\s+IF\s+NOT\s+EXISTS)?|DROP\s+TABLE(?:\s+IF\s+EXISTS)?)\s+(?:ONLY\s+)?([A-Za-z_][\w.]*)/i.exec(
      statement,
    );
  return match?.[1]?.toLowerCase();
}

interface Statement {
  text: string;
  line: number;
}

function splitStatements(file: ProductionDiffFile): Statement[] {
  const statements: Statement[] = [];
  let buffer = '';
  let startLine = 0;

  const flush = () => {
    const text = buffer.trim();
    if (text) statements.push({ text, line: startLine || 1 });
    buffer = '';
    startLine = 0;
  };

  for (const line of file.lines) {
    if (!line.added) continue;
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
  dialect: Dialect,
  created: Set<string>,
  inTransaction: boolean,
): ReviewFinding[] {
  const sql = statement.text.replace(/\s+/g, ' ');
  const findings: ReviewFinding[] = [];
  const table = tableOf(sql);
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

  if (/\bDROP\s+COLUMN\b/i.test(sql) || /\bALTER\s+TABLE\b[\s\S]*\bDROP\s+COLUMN\b/i.test(sql)) {
    push(
      'drop-column',
      'high',
      'This migration drops a column on a table that already exists.',
      'The currently running application version can still SELECT or write that column and will error until it is redeployed.',
      'Stop reading and writing the column in one release, then drop it in a later migration.',
    );
  }

  if (/\bRENAME\s+(?:COLUMN|TO)\b/i.test(sql) || /\bALTER\s+TABLE\b[\s\S]*\bRENAME\b/i.test(sql)) {
    push(
      'rename-object',
      'high',
      'This migration renames a table or column that the running version may still reference.',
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
        'PostgreSQL rejects CONCURRENTLY inside a transaction, so the migration fails or the tool wraps it and the concurrent build never runs.',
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

    if (/\bADD\s+(?:CONSTRAINT\s+\S+\s+)?UNIQUE\b/i.test(sql) && !/\bNOT\s+VALID\b/i.test(sql)) {
      // UNIQUE cannot use NOT VALID. Flag only the lock-heavy form on an existing table.
      if (existingTable && !/\bUSING\s+INDEX\b/i.test(sql)) {
        push(
          'unique-without-concurrent-index',
          'medium',
          `A UNIQUE constraint is added on existing table ${table} without a concurrent unique index.`,
          'PostgreSQL builds the unique index under an ACCESS EXCLUSIVE lock. NOT VALID does not apply to UNIQUE constraints.',
          'CREATE UNIQUE INDEX CONCURRENTLY, then ALTER TABLE ... ADD CONSTRAINT ... UNIQUE USING INDEX.',
        );
      }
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
      !(
        /\bCHECK\s*\([^)]*IS\s+NOT\s+NULL/i.test(file.addedText) &&
        /\bVALIDATE\b/i.test(file.addedText)
      )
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
    if (/\bDROP\s+COLUMN\b/i.test(sql) || /\bRENAME\b/i.test(sql)) {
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
export function scanMigrations(diff: string): ReviewFinding[] {
  const findings: ReviewFinding[] = [];
  const seen = new Set<string>();

  for (const file of parseProductionDiff(diff)) {
    if (file.isDeleted) continue;
    if (!isMigrationPath(file.path)) continue;
    if (isInitialSchema(file)) continue;

    const dialect = detectSqlDialect(file.path, file.addedText);
    const created = createdTables(file.addedText);
    const inTransaction =
      /\bBEGIN\b/i.test(file.newSideText) || /\bSTART\s+TRANSACTION\b/i.test(file.newSideText);

    for (const statement of splitStatements(file)) {
      for (const finding of scanStatement(file, statement, dialect, created, inTransaction)) {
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
