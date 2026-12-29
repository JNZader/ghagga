/**
 * SQL text helpers for migration scanning.
 *
 * Identifiers may be bare, double-quoted, backtick-quoted, or bracketed.
 * Comments and down-migration sections are removed before rules run so a
 * comment or a rollback block cannot become a finding.
 */

const DOWN_MARKERS = [
  /^\s*--\s*\+goose\s+Down\b/i,
  /^\s*--\s*migrate:down\b/i,
  /^\s*def\s+downgrade\s*\(/i,
  /^\s*(?:exports\.down|module\.exports\.down)\b/i,
];

/** Strip SQL line and block comments. Linear scan, no nested regex. */
export function stripSqlComments(sql: string): string {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/** True when a line starts a down or rollback section. */
export function isDownSectionMarker(line: string): boolean {
  return DOWN_MARKERS.some((marker) => marker.test(line));
}

const UP_MARKERS = [
  /^\s*--\s*\+goose\s+Up\b/i,
  /^\s*--\s*migrate:up\b/i,
  /^\s*def\s+upgrade\s*\(/i,
  /^\s*(?:exports\.up|module\.exports\.up)\b/i,
];

function isUpSectionMarker(line: string): boolean {
  return UP_MARKERS.some((marker) => marker.test(line));
}

/**
 * 1-based line numbers that belong to a down section or to a SQL constant
 * referenced only from the rollback path.
 */
export function rollbackOnlyLines(text: string): Set<number> {
  const lines = text.split('\n');
  const down = new Set<number>();
  let inDown = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (isUpSectionMarker(line)) inDown = false;
    if (isDownSectionMarker(line)) inDown = true;
    if (inDown) down.add(i + 1);
  }

  const constants = sqlConstants(lines);
  const upgradeBody = functionBody(lines, /^\s*def\s+upgrade\s*\(/);
  const downgradeBody = functionBody(lines, /^\s*def\s+downgrade\s*\(/);
  if (!downgradeBody) return down;

  for (const constant of constants) {
    const usedInDown = new RegExp(`\\b${constant.name}\\b`).test(downgradeBody);
    const usedInUp = upgradeBody ? new RegExp(`\\b${constant.name}\\b`).test(upgradeBody) : false;
    if (usedInDown && !usedInUp) {
      for (let line = constant.start; line <= constant.end; line++) down.add(line);
    }
  }
  return down;
}

interface SqlConstant {
  name: string;
  start: number;
  end: number;
}

function sqlConstants(lines: string[]): SqlConstant[] {
  const found: SqlConstant[] = [];
  for (let i = 0; i < lines.length; i++) {
    const start = /^([A-Za-z_][\w]*)\s*=\s*(?:r|u|f)?("""|''')/.exec(lines[i] ?? '');
    if (!start?.[1] || !start[2]) continue;
    const quote = start[2];
    let end = i;
    if (!(lines[i] ?? '').slice(start[0].length).includes(quote)) {
      end = i + 1;
      while (end < lines.length && !(lines[end] ?? '').includes(quote)) end += 1;
    }
    found.push({ name: start[1], start: i + 1, end: end + 1 });
    i = end;
  }
  return found;
}

function functionBody(lines: string[], header: RegExp): string | undefined {
  const start = lines.findIndex((line) => header.test(line));
  if (start < 0) return undefined;
  const indent = (/^\s*/.exec(lines[start] ?? '')?.[0].length ?? 0) + 1;
  const body: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (line.trim() && (/^\s*/.exec(line)?.[0].length ?? 0) < indent && !/^\s*#/.test(line)) break;
    body.push(line);
  }
  return body.join('\n');
}

/** Drop a quoted identifier's quotes and lowercase it. */
export function normalizeSqlIdent(raw: string): string {
  const trimmed = raw.trim();
  const unquoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith('`') && trimmed.endsWith('`')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
      ? trimmed.slice(1, -1)
      : trimmed;
  const parts = unquoted.split('.');
  return (parts[parts.length - 1] ?? unquoted).replace(/["`[\]]/g, '').toLowerCase();
}

const IDENT = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|[A-Za-z_][\\w$]*)';
const QUALIFIED = `${IDENT}(?:\\.${IDENT})?`;

/** Table named by ALTER TABLE, CREATE INDEX, or DROP TABLE. */
export function tableNamedBy(statement: string): string | undefined {
  const sql = statement.replace(/\s+/g, ' ');
  const index = new RegExp(
    String.raw`\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?${QUALIFIED}\s+ON\s+(?:ONLY\s+)?(${QUALIFIED})`,
    'i',
  ).exec(sql);
  if (index?.[1]) return normalizeSqlIdent(index[1]);

  const alter = new RegExp(
    String.raw`\bALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${QUALIFIED})`,
    'i',
  ).exec(sql);
  if (alter?.[1]) return normalizeSqlIdent(alter[1]);

  const drop = new RegExp(String.raw`\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(${QUALIFIED})`, 'i').exec(
    sql,
  );
  if (drop?.[1]) return normalizeSqlIdent(drop[1]);
  return undefined;
}

/** Tables created in the scanned text. */
export function createdTableNames(text: string): Set<string> {
  const names = new Set<string>();
  const pattern = new RegExp(
    String.raw`\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(${QUALIFIED})`,
    'gi',
  );
  for (const match of text.matchAll(pattern)) {
    if (match[1]) names.add(normalizeSqlIdent(match[1]));
  }
  return names;
}
