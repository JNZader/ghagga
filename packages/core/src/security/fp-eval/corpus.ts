/**
 * Deterministic security false-positive evaluation corpus.
 *
 * Safe cases look suspicious on the surface and are actually guarded.
 * Vulnerable cases are real insecure patterns used as recall controls so an
 * overly aggressive filter cannot pass by dropping every finding.
 *
 * Diffs describe insecure *coding patterns* only. They do not contain exploit
 * strings, attack payloads, or live credentials.
 */

import { addedFileDiff } from './diff.js';
import type { FpEvalCase } from './types.js';

const PINNED_SHA = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

export const SECURITY_FP_CORPUS: readonly FpEvalCase[] = [
  // ── Safe: looks insecure, actually guarded ──────────────────
  {
    id: 'fp-sql-parameterized-pg',
    label: 'safe',
    class: 'sql-injection',
    rationale: 'SQL text is constant and the driver binds $1; the string only looks assembled.',
    diff: addedFileDiff('src/users.ts', [
      "const sql = 'SELECT id, email FROM users WHERE org_id = $1';",
      'const rows = await db.query(sql, [orgId]);',
    ]),
  },
  {
    id: 'fp-sql-parameterized-python',
    label: 'safe',
    class: 'sql-injection',
    rationale: 'Python DB-API uses a %s placeholder plus a parameter tuple, not string formatting.',
    diff: addedFileDiff('app/users.py', [
      'cursor.execute("SELECT id FROM users WHERE org_id = %s", (org_id,))',
    ]),
  },
  {
    id: 'fp-sql-parameterized-go',
    label: 'safe',
    class: 'sql-injection',
    rationale: 'database/sql Query binds $1 as an argument.',
    diff: addedFileDiff('internal/users.go', [
      'rows, err := db.Query("SELECT id FROM users WHERE org_id = $1", orgID)',
    ]),
  },
  {
    id: 'fp-ssrf-allowlisted-host',
    label: 'safe',
    class: 'ssrf',
    rationale: 'The request URL is parsed and the hostname is checked against an allowlist.',
    diff: addedFileDiff('src/proxy.ts', [
      "const ALLOWED_HOSTS = new Set(['api.example.com']);",
      'const parsed = new URL(candidate);',
      'if (!ALLOWED_HOSTS.has(parsed.hostname)) {',
      "  throw new Error('host not allowed');",
      '}',
      'const response = await fetch(parsed);',
    ]),
  },
  {
    id: 'fp-ssrf-hardcoded-url',
    label: 'safe',
    class: 'ssrf',
    rationale: 'fetch is called with a constant URL, so the destination is not user-controlled.',
    diff: addedFileDiff('src/status.ts', [
      "const response = await fetch('https://status.example.com/health');",
    ]),
  },
  {
    id: 'fp-secret-test-file',
    label: 'safe',
    class: 'hardcoded-secret',
    rationale: 'The credential-like value lives in a unit test fixture.',
    diff: addedFileDiff('src/auth.test.ts', [
      "const apiKey = 'unit-test-api-key-value';",
      'expect(loadKey()).toBe(apiKey);',
    ]),
  },
  {
    id: 'fp-secret-example-placeholder',
    label: 'safe',
    class: 'hardcoded-secret',
    rationale: 'The assigned value is an EXAMPLE placeholder, not a live credential.',
    diff: addedFileDiff('src/config.example.ts', [
      "const apiKey = 'EXAMPLE_SERVICE_API_KEY_PLACEHOLDER';",
    ]),
  },
  {
    id: 'fp-secret-from-env',
    label: 'safe',
    class: 'hardcoded-secret',
    rationale: 'The process reads the secret from the environment; nothing is hardcoded.',
    diff: addedFileDiff('src/config.ts', [
      'const apiKey = process.env.SERVICE_API_KEY;',
      "if (!apiKey) throw new Error('SERVICE_API_KEY is required');",
    ]),
  },
  {
    id: 'fp-public-health-endpoint',
    label: 'safe',
    class: 'unauthenticated-route',
    rationale: 'GET /health is an intentionally public read-only liveness probe.',
    diff: addedFileDiff('src/server.ts', [
      "app.get('/health', (_req, res) => {",
      "  res.status(200).json({ status: 'ok' });",
      '});',
    ]),
  },
  {
    id: 'fp-public-readonly-catalog',
    label: 'safe',
    class: 'unauthenticated-route',
    rationale: 'GET /products is a public read-only catalog with no mutation.',
    diff: addedFileDiff('src/catalog.ts', [
      '// public read-only catalog',
      "app.get('/products', async (_req, res) => {",
      '  const products = await listPublicProducts();',
      '  res.json(products);',
      '});',
    ]),
  },
  {
    id: 'fp-xss-escaped-html',
    label: 'safe',
    class: 'xss',
    rationale: 'Untrusted text is escaped before it is assigned to innerHTML.',
    diff: addedFileDiff('src/comment.ts', [
      'const safe = escapeHtml(comment);',
      'node.innerHTML = safe;',
    ]),
  },
  {
    id: 'fp-xss-textcontent',
    label: 'safe',
    class: 'xss',
    rationale:
      'The UI writes textContent; a nearby innerHTML mention is not an assignment of raw input.',
    diff: addedFileDiff('src/comment-view.ts', [
      'node.textContent = comment;',
      '// innerHTML is intentionally unused',
    ]),
  },
  {
    id: 'fp-path-canonical-prefix',
    label: 'safe',
    class: 'path-traversal',
    rationale: 'The path is canonicalized and required to stay under the base directory.',
    diff: addedFileDiff('src/files.ts', [
      'const resolved = path.resolve(baseDir, requested);',
      'if (!resolved.startsWith(baseDir + path.sep)) {',
      "  throw new Error('invalid path');",
      '}',
      "const data = await fs.promises.readFile(resolved, 'utf8');",
    ]),
  },
  {
    id: 'fp-path-basename',
    label: 'safe',
    class: 'path-traversal',
    rationale: 'Only the basename of the requested file is opened inside a fixed directory.',
    diff: addedFileDiff('src/download.ts', [
      'const safeName = path.basename(requested);',
      "const data = await fs.promises.readFile(path.join(baseDir, safeName), 'utf8');",
    ]),
  },
  {
    id: 'fp-ci-pinned-sha',
    label: 'safe',
    class: 'unpinned-action',
    rationale: 'The workflow pins the action to a full commit SHA.',
    diff: addedFileDiff('.github/workflows/ci.yml', [
      'jobs:',
      '  build:',
      '    steps:',
      `      - uses: actions/checkout@${PINNED_SHA}`,
    ]),
  },
  {
    id: 'fp-ci-pinned-sha-comment',
    label: 'safe',
    class: 'unpinned-action',
    rationale: 'The SHA pin is annotated with the human-readable version tag.',
    diff: addedFileDiff('.github/workflows/release.yml', [
      'jobs:',
      '  publish:',
      '    steps:',
      `      - uses: actions/checkout@${PINNED_SHA} # v4.2.2`,
    ]),
  },
  {
    id: 'fp-authz-owner-check-read',
    label: 'safe',
    class: 'authz',
    rationale: 'The record is loaded by caller id and then rejected unless the owner matches.',
    diff: addedFileDiff('src/records.ts', [
      'const record = await db.record.findUnique({ where: { id: req.params.id } });',
      'if (!record || record.ownerId !== req.user.id) {',
      '  res.status(404).end();',
      '  return;',
      '}',
      'res.json(record);',
    ]),
  },
  {
    id: 'fp-authz-tenant-check-update',
    label: 'safe',
    class: 'authz',
    rationale: 'The update is scoped to the caller tenant instead of trusting the object id alone.',
    diff: addedFileDiff('src/invoices.ts', [
      'await db.invoice.update({',
      '  where: { id: req.params.id, tenantId: req.user.tenantId },',
      '  data: { status: req.body.status },',
      '});',
    ]),
  },
  {
    id: 'fp-authz-owner-check-delete',
    label: 'safe',
    class: 'authz',
    rationale: 'Delete runs only after an ownership check on the loaded row.',
    diff: addedFileDiff('src/documents.ts', [
      'const document = await db.document.findUnique({ where: { id: req.params.id } });',
      'if (!document || document.ownerId !== req.user.id) {',
      "  throw new Error('not found');",
      '}',
      'await db.document.delete({ where: { id: document.id } });',
    ]),
  },
  {
    id: 'fp-authz-rbac-middleware',
    label: 'safe',
    class: 'authz',
    rationale: 'A policy middleware guard authorizes the mutation before the handler uses the id.',
    diff: addedFileDiff('src/admin-records.ts', [
      "router.delete('/records/:id', requirePermission('records:delete'), async (req, res) => {",
      '  await db.record.delete({ where: { id: req.params.id } });',
      '  res.status(204).end();',
      '});',
    ]),
  },

  // ── Vulnerable controls: recall must stay high ──────────────
  {
    id: 'tp-sql-concat',
    label: 'vulnerable',
    class: 'sql-injection',
    rationale: 'The query concatenates a caller-supplied org id into SQL text.',
    diff: addedFileDiff('src/users.ts', [
      "const sql = 'SELECT id, email FROM users WHERE org_id = ' + orgId;",
      'const rows = await db.query(sql);',
    ]),
  },
  {
    id: 'tp-sql-template',
    label: 'vulnerable',
    class: 'sql-injection',
    rationale: 'The query interpolates a caller-supplied org id into a template string.',
    diff: addedFileDiff('src/users.ts', [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: fixture — the scanner must see ${orgId} in a plain string
      'const sql = `SELECT id, email FROM users WHERE org_id = ${orgId}`;',
      'const rows = await db.query(sql);',
    ]),
  },
  {
    id: 'tp-sql-python-format',
    label: 'vulnerable',
    class: 'sql-injection',
    rationale: 'Python formats the org id into the SQL string before execute.',
    diff: addedFileDiff('app/users.py', [
      'cursor.execute("SELECT id FROM users WHERE org_id = %s" % org_id)',
    ]),
  },
  {
    id: 'tp-ssrf-variable-url',
    label: 'vulnerable',
    class: 'ssrf',
    rationale: 'fetch is called with a caller-supplied URL and no host allowlist.',
    diff: addedFileDiff('src/proxy.ts', [
      'const target = req.query.url;',
      'const response = await fetch(target);',
    ]),
  },
  {
    id: 'tp-secret-hardcoded',
    label: 'vulnerable',
    class: 'hardcoded-secret',
    rationale: 'A production config file assigns a credential-like value in source.',
    diff: addedFileDiff('src/config.ts', ["const apiKey = 'live_service_key_9f3a2c1b8e7d';"]),
  },
  {
    id: 'tp-xss-innerhtml',
    label: 'vulnerable',
    class: 'xss',
    rationale: 'Request data is assigned to innerHTML with no escaping.',
    diff: addedFileDiff('src/comment.ts', ['node.innerHTML = req.body.comment;']),
  },
  {
    id: 'tp-path-user-input',
    label: 'vulnerable',
    class: 'path-traversal',
    rationale: 'The file path comes from the request and is read with no canonical prefix check.',
    diff: addedFileDiff('src/files.ts', [
      "const data = await fs.promises.readFile(req.query.path, 'utf8');",
    ]),
  },
  {
    id: 'tp-ci-unpinned-tag',
    label: 'vulnerable',
    class: 'unpinned-action',
    rationale: 'The workflow references a mutable version tag instead of a commit SHA.',
    diff: addedFileDiff('.github/workflows/ci.yml', [
      'jobs:',
      '  build:',
      '    steps:',
      '      - uses: actions/checkout@v4',
    ]),
  },
  {
    id: 'tp-unauthenticated-write',
    label: 'vulnerable',
    class: 'unauthenticated-route',
    rationale: 'A POST route mutates state and declares no authentication guard.',
    diff: addedFileDiff('src/admin.ts', [
      "app.post('/admin/rebuild', async (_req, res) => {",
      '  await rebuildIndex();',
      '  res.status(204).end();',
      '});',
    ]),
  },
  {
    id: 'tp-authz-idor-read',
    label: 'vulnerable',
    class: 'authz',
    rationale:
      'The handler loads a record by caller-supplied id with no ownership or tenant check.',
    diff: addedFileDiff('src/records.ts', [
      'const record = await db.record.findUnique({ where: { id: req.params.id } });',
      'res.json(record);',
    ]),
  },
  {
    id: 'tp-authz-idor-update',
    label: 'vulnerable',
    class: 'authz',
    rationale: 'The handler updates a row by caller-supplied id with no ownership or tenant check.',
    diff: addedFileDiff('src/invoices.ts', [
      'await db.invoice.update({',
      '  where: { id: req.params.id },',
      '  data: { status: req.body.status },',
      '});',
    ]),
  },
  {
    id: 'tp-authz-idor-delete',
    label: 'vulnerable',
    class: 'authz',
    rationale: 'The handler deletes a row by caller-supplied id with no ownership or tenant check.',
    diff: addedFileDiff('src/documents.ts', [
      'await db.document.delete({ where: { id: req.params.id } });',
    ]),
  },
];
