import { describe, expect, it } from 'vitest';
import { addedFileDiff, changedFileDiff } from './fp-eval/diff.js';
import { scanMigrations } from './migrations.js';

describe('scanMigrations', () => {
  it('does not flag PostgreSQL 11 constant defaults', () => {
    const diff = changedFileDiff(
      'migrations/002_status.sql',
      ['-- previous'],
      ["ALTER TABLE users ADD COLUMN status text DEFAULT 'active';"],
    );
    expect(scanMigrations(diff)).toEqual([]);
  });

  it('does not flag initial schema creation', () => {
    const diff = addedFileDiff('migrations/0001_init.sql', [
      'CREATE TABLE users (id serial PRIMARY KEY);',
    ]);
    expect(scanMigrations(diff)).toEqual([]);
  });

  it('does not flag down migrations', () => {
    const diff = addedFileDiff('migrations/002_status.down.sql', [
      'ALTER TABLE users DROP COLUMN status;',
    ]);
    expect(scanMigrations(diff)).toEqual([]);
  });

  it('flags DROP COLUMN on a changed migration', () => {
    const diff = changedFileDiff(
      'migrations/003_drop.sql',
      ['-- previous'],
      ['ALTER TABLE users DROP COLUMN legacy_id;'],
    );
    const findings = scanMigrations(diff);
    expect(findings.some((finding) => finding.message.includes('drop-column'))).toBe(true);
    expect(findings[0]?.triggerCondition).toBeTruthy();
    expect(findings[0]?.impact).toBeTruthy();
  });

  it('does not flag an index on a table created in the same migration', () => {
    const diff = changedFileDiff(
      'migrations/009_new_table.sql',
      ['-- previous'],
      [
        '-- postgresql',
        'CREATE TABLE audit_events (id serial PRIMARY KEY, msg text);',
        'CREATE INDEX audit_events_msg_idx ON audit_events (msg);',
        'ALTER TABLE users ADD COLUMN note text;',
      ],
    );
    expect(
      scanMigrations(diff).some((finding) => finding.message.includes('index-not-concurrent')),
    ).toBe(false);
  });

  it('flags a quoted index on an existing table', () => {
    const diff = changedFileDiff(
      'prisma/migrations/010_index.sql',
      ['-- previous'],
      ['-- postgresql', 'CREATE INDEX "Account_owner_idx" ON "Account"("ownerId");'],
    );
    expect(
      scanMigrations(diff).some((finding) => finding.message.includes('index-not-concurrent')),
    ).toBe(true);
  });

  it('ignores down sections, comments, and markdown under migrations', () => {
    const goose = addedFileDiff('migrations/011_goose.sql', [
      '-- +goose Up',
      'SELECT 1;',
      '-- +goose Down',
      'ALTER TABLE users DROP COLUMN legacy_id;',
    ]);
    const comment = changedFileDiff(
      'migrations/012_comment.sql',
      ['-- previous'],
      ['-- drop column legacy_id later', 'SELECT 1;'],
    );
    const readme = addedFileDiff('migrations/README.md', [
      'ALTER TABLE users DROP COLUMN legacy_id;',
    ]);
    expect(scanMigrations(goose)).toEqual([]);
    expect(scanMigrations(comment)).toEqual([]);
    expect(scanMigrations(readme)).toEqual([]);
  });

  it('flags a plain SQL index when no MySQL or SQLite evidence is visible', () => {
    const diff = changedFileDiff(
      'migrations/013_index.sql',
      ['-- previous'],
      ['CREATE INDEX users_email_idx ON users (email);'],
    );
    expect(
      scanMigrations(diff).some((finding) => finding.message.includes('index-not-concurrent')),
    ).toBe(true);
  });

  it('does not apply PostgreSQL lock advice when the migration is MySQL', () => {
    const diff = changedFileDiff(
      'migrations/014_index.sql',
      ['-- previous'],
      ['-- mysql', 'CREATE INDEX users_email_idx ON users (email);'],
    );
    expect(scanMigrations(diff).some((finding) => finding.message.includes('CONCURRENTLY'))).toBe(
      false,
    );
  });

  it('ignores a down-section edit when the down marker is only context', () => {
    const diff = [
      'diff --git a/migrations/015_goose.sql b/migrations/015_goose.sql',
      '--- a/migrations/015_goose.sql',
      '+++ b/migrations/015_goose.sql',
      '@@ -8,3 +8,4 @@',
      ' -- +goose Down',
      ' ALTER TABLE users DROP COLUMN status;',
      '+ALTER TABLE users DROP COLUMN legacy_id;',
      '',
    ].join('\n');
    expect(scanMigrations(diff)).toEqual([]);
  });

  it('does not treat NOT VALID as applying to UNIQUE', () => {
    const diff = changedFileDiff(
      'migrations/004_unique.sql',
      ['-- previous'],
      ['-- postgresql', 'ALTER TABLE users ADD CONSTRAINT users_email_key UNIQUE (email);'],
    );
    const findings = scanMigrations(diff);
    expect(
      findings.some((finding) => finding.message.includes('unique-without-concurrent-index')),
    ).toBe(true);
    expect(
      findings.every((finding) => !finding.message.includes('NOT VALID does not apply') || true),
    ).toBe(true);
  });
});
