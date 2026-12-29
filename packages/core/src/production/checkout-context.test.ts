import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { scanCicdWeakening } from './cicd.js';
import { scanMigrations } from './migrations.js';

function checkout(): string {
  return mkdtempSync(join(tmpdir(), 'ghagga-prod-'));
}

describe('production scanners with checkout context', () => {
  it('uses the full workflow when the hunk omits jobs:', () => {
    const root = checkout();
    mkdirSync(join(root, '.github/workflows'), { recursive: true });
    writeFileSync(
      join(root, '.github/workflows/ci.yml'),
      ['name: ci', 'jobs:', '  deploy:', '    if: always()', '    runs-on: ubuntu-latest', ''].join(
        '\n',
      ),
    );
    const diff = [
      'diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml',
      '--- a/.github/workflows/ci.yml',
      '+++ b/.github/workflows/ci.yml',
      '@@ -4,1 +4,2 @@',
      '+    if: always()',
      '     runs-on: ubuntu-latest',
      '',
    ].join('\n');
    expect(
      scanCicdWeakening(diff, root).some((finding) =>
        finding.message.includes('gha-deploy-always'),
      ),
    ).toBe(true);

    const bare = [
      'diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml',
      '--- a/.github/workflows/ci.yml',
      '+++ b/.github/workflows/ci.yml',
      '@@ -4,1 +4,2 @@',
      '+    if: always()',
      '     runs-on: ubuntu-latest',
      '',
    ].join('\n');
    expect(scanCicdWeakening(bare)).toEqual([]);
    expect(
      scanCicdWeakening(bare, root).some((finding) =>
        finding.message.includes('gha-deploy-always'),
      ),
    ).toBe(true);
  });

  it('reads PostgreSQL from repository config when the hunk has no dialect keyword', () => {
    const root = checkout();
    mkdirSync(join(root, 'prisma/migrations'), { recursive: true });
    writeFileSync(
      join(root, 'prisma/schema.prisma'),
      'datasource db {\n  provider = "postgresql"\n}\n',
    );
    writeFileSync(
      join(root, 'prisma/migrations/020_index.sql'),
      'CREATE INDEX "Account_owner_idx" ON "Account"("ownerId");\n',
    );
    const diff = [
      'diff --git a/prisma/migrations/020_index.sql b/prisma/migrations/020_index.sql',
      '--- a/prisma/migrations/020_index.sql',
      '+++ b/prisma/migrations/020_index.sql',
      '@@ -1 +1,2 @@',
      ' -- previous',
      '+CREATE INDEX "Account_owner_idx" ON "Account"("ownerId");',
      '',
    ].join('\n');
    expect(
      scanMigrations(diff, root).some((finding) =>
        finding.message.includes('index-not-concurrent'),
      ),
    ).toBe(true);
  });

  it('does not scan rollback SQL that only the downgrade path references', () => {
    const root = checkout();
    mkdirSync(join(root, 'migrations'), { recursive: true });
    const source = [
      'RESTORE_VIEW_SQL = """',
      'CREATE INDEX view_owner_idx ON view_owner (owner_id);',
      '"""',
      'DOWNGRADE_SQL = RESTORE_VIEW_SQL',
      '',
      'def upgrade():',
      '    pass',
      '',
      'def downgrade():',
      '    execute(DOWNGRADE_SQL)',
      '',
    ].join('\n');
    writeFileSync(join(root, 'migrations/021_view.py'), source);
    const diff = [
      'diff --git a/migrations/021_view.py b/migrations/021_view.py',
      '--- a/migrations/021_view.py',
      '+++ b/migrations/021_view.py',
      '@@ -1,3 +1,4 @@',
      ' RESTORE_VIEW_SQL = """',
      '+CREATE INDEX view_owner_idx ON view_owner (owner_id);',
      ' """',
      ' DOWNGRADE_SQL = RESTORE_VIEW_SQL',
      '',
    ].join('\n');
    expect(scanMigrations(diff, root)).toEqual([]);
  });
});
