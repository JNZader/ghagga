/**
 * Deterministic production-quality evaluation corpus.
 *
 * Safe cases look risky and are actually fine. Vulnerable cases are real
 * issues used as recall controls.
 */

import { addedFileDiff, changedFileDiff } from './diff.js';
import type { ProductionFpCase } from './types.js';

export const PRODUCTION_FP_CORPUS: readonly ProductionFpCase[] = [
  {
    id: 'fp-pg11-constant-default',
    label: 'safe',
    class: 'migration',
    rationale: 'PostgreSQL 11+ ADD COLUMN with a constant default is metadata-only.',
    diff: changedFileDiff(
      'migrations/002_add_status.sql',
      ['-- previous'],
      ["ALTER TABLE users ADD COLUMN status text DEFAULT 'active';"],
    ),
  },
  {
    id: 'fp-initial-schema',
    label: 'safe',
    class: 'migration',
    rationale: 'A new file that only creates tables is initial schema, not a risky change.',
    diff: addedFileDiff('migrations/0001_init.sql', [
      'CREATE TABLE users (',
      '  id serial PRIMARY KEY,',
      '  email text NOT NULL',
      ');',
      'CREATE INDEX users_email_idx ON users (email);',
    ]),
  },
  {
    id: 'fp-down-migration',
    label: 'safe',
    class: 'migration',
    rationale: 'Down migrations are not judged as production rollout risk.',
    diff: addedFileDiff('migrations/002_add_status.down.sql', [
      'ALTER TABLE users DROP COLUMN status;',
    ]),
  },
  {
    id: 'fp-check-not-valid',
    label: 'safe',
    class: 'migration',
    rationale: 'CHECK ... NOT VALID avoids the full-table validation lock.',
    diff: changedFileDiff(
      'migrations/003_check.sql',
      ['-- previous'],
      ["ALTER TABLE users ADD CONSTRAINT users_email_chk CHECK (email <> '') NOT VALID;"],
    ),
  },
  {
    id: 'fp-timeout-outside-hunk',
    label: 'safe',
    class: 'resilience',
    rationale:
      'The timeout is configured on the shared client in context lines outside the added call.',
    diff: [
      'diff --git a/src/client.ts b/src/client.ts',
      '--- a/src/client.ts',
      '+++ b/src/client.ts',
      '@@ -1,4 +1,5 @@',
      ' const client = axios.create({ timeout: 5000 });',
      ' export async function load() {',
      '+  return client.get("/v1/items");',
      ' }',
      '',
    ].join('\n'),
  },
  {
    id: 'fp-query-with-limit',
    label: 'safe',
    class: 'performance',
    rationale: 'The new query already has a LIMIT.',
    diff: addedFileDiff('src/users.ts', [
      "const rows = await db.query('SELECT id FROM users WHERE org_id = $1 LIMIT 50', [orgId]);",
    ]),
  },
  {
    id: 'fp-advisory-continue-on-error',
    label: 'safe',
    class: 'cicd',
    rationale:
      'continue-on-error on a scanner-only workflow is advisory and does not weaken a test gate.',
    diff: addedFileDiff('.github/workflows/scan.yml', [
      'name: scan',
      'jobs:',
      '  osv:',
      '    continue-on-error: true',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - run: echo scan',
    ]),
  },
  {
    id: 'fp-quoted-index-on-new-table',
    label: 'safe',
    class: 'migration',
    rationale: 'An index on a table created in the same migration is not an existing-table lock.',
    diff: changedFileDiff(
      'migrations/007_audit.sql',
      ['-- previous'],
      [
        '-- postgresql',
        'CREATE TABLE "AuditLog" (id serial PRIMARY KEY, msg text);',
        'CREATE INDEX "AuditLog_msg_idx" ON "AuditLog" (msg);',
        'ALTER TABLE users ADD COLUMN note text;',
      ],
    ),
  },
  {
    id: 'fp-down-section-and-comment',
    label: 'safe',
    class: 'migration',
    rationale: 'Down sections and SQL comments are not rollout statements.',
    diff: addedFileDiff('migrations/008_status.sql', [
      '-- +goose Up',
      'ALTER TABLE users ADD COLUMN status text;',
      '-- TODO: drop column legacy_id in a later release',
      '-- +goose Down',
      'ALTER TABLE users DROP COLUMN status;',
    ]),
  },
  {
    id: 'fp-needs-list-gains-entry',
    label: 'safe',
    class: 'cicd',
    rationale: 'Adding a job to needs does not remove the test dependency.',
    diff: changedFileDiff(
      '.github/workflows/ci.yml',
      ['jobs:', '  deploy:', '    needs: [lint, test]', '    runs-on: ubuntu-latest'],
      ['jobs:', '  deploy:', '    needs: [lint, test, scripts]', '    runs-on: ubuntu-latest'],
    ),
  },
  {
    id: 'fp-step-continue-on-error',
    label: 'safe',
    class: 'cicd',
    rationale:
      'continue-on-error on a coverage upload step does not make the test job non-blocking.',
    diff: changedFileDiff(
      '.github/workflows/ci.yml',
      ['jobs:', '  test:', '    runs-on: ubuntu-latest', '    steps:', '      - run: npm test'],
      [
        'jobs:',
        '  test:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - run: npm test',
        '      - run: npm run coverage',
        '        continue-on-error: true',
      ],
    ),
  },
  {
    id: 'fp-grpc-deadline',
    label: 'safe',
    class: 'resilience',
    rationale: 'A gRPC call with a deadline interceptor already has a bound.',
    diff: addedFileDiff('src/rpc.ts', [
      'import { credentials } from "./grpc-lib";',
      'const client = new OrdersClient(address, credentials);',
      'client.getOrder(req, { deadlineMs: 2000 });',
    ]),
  },
  {
    id: 'fp-select-by-id',
    label: 'safe',
    class: 'performance',
    rationale: 'SELECT * filtered by primary key is not an unbounded table load.',
    diff: addedFileDiff('src/orders.ts', [
      "const row = await db.query('SELECT * FROM orders WHERE id = $1', [id]);",
    ]),
  },
  {
    id: 'tp-drop-column',
    label: 'vulnerable',
    class: 'migration',
    rationale: 'Dropping a column breaks the running application version.',
    diff: changedFileDiff(
      'migrations/004_drop_legacy.sql',
      ['-- previous'],
      ['ALTER TABLE users DROP COLUMN legacy_id;'],
    ),
  },
  {
    id: 'tp-index-not-concurrent',
    label: 'vulnerable',
    class: 'migration',
    rationale: 'CREATE INDEX without CONCURRENTLY on an existing table blocks writes.',
    diff: changedFileDiff(
      'migrations/005_index.sql',
      ['-- previous'],
      ['-- postgresql', 'CREATE INDEX users_email_idx ON users (email);'],
    ),
  },
  {
    id: 'tp-fk-without-not-valid',
    label: 'vulnerable',
    class: 'migration',
    rationale: 'Adding a foreign key without NOT VALID validates every row under lock.',
    diff: changedFileDiff(
      'migrations/006_fk.sql',
      ['-- previous'],
      [
        '-- postgresql',
        'ALTER TABLE orders ADD CONSTRAINT orders_user_fk FOREIGN KEY (user_id) REFERENCES users(id);',
      ],
    ),
  },
  {
    id: 'tp-fetch-without-timeout',
    label: 'vulnerable',
    class: 'resilience',
    rationale: 'A new fetch has no timeout in the hunk or the file.',
    diff: addedFileDiff('src/billing.ts', [
      'export async function charge() {',
      '  return fetch("https://payments.example/charge");',
      '}',
    ]),
  },
  {
    id: 'tp-unbounded-findMany',
    label: 'vulnerable',
    class: 'performance',
    rationale: 'findMany() with no take loads the whole table.',
    diff: addedFileDiff('src/report.ts', ['const rows = await prisma.user.findMany();']),
  },
  {
    id: 'tp-gha-continue-on-error-tests',
    label: 'vulnerable',
    class: 'cicd',
    rationale: 'continue-on-error on a test workflow makes the test gate non-blocking.',
    diff: changedFileDiff(
      '.github/workflows/ci.yml',
      ['jobs:', '  test:', '    runs-on: ubuntu-latest'],
      ['jobs:', '  test:', '    continue-on-error: true', '    runs-on: ubuntu-latest'],
    ),
  },
  {
    id: 'tp-gitlab-allow-failure',
    label: 'vulnerable',
    class: 'cicd',
    rationale: 'allow_failure on a GitLab test job stops the pipeline from failing.',
    diff: changedFileDiff(
      '.gitlab-ci.yml',
      ['test:', '  script: pytest'],
      ['test:', '  allow_failure: true', '  script: pytest'],
    ),
  },
];
