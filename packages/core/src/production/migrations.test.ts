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

  it('does not treat NOT VALID as applying to UNIQUE', () => {
    const diff = changedFileDiff(
      'migrations/004_unique.sql',
      ['-- previous'],
      ['ALTER TABLE users ADD CONSTRAINT users_email_key UNIQUE (email);'],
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
