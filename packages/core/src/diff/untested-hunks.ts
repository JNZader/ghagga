/**
 * Deterministic detection of production diff hunks that have no
 * corresponding test-file changes in the same PR.
 *
 * Stack-agnostic path heuristics (TS/JS, Python, Go, Rust, Java, …).
 * Docs, lockfiles, generated files, and config-only paths are ignored
 * so they never appear as untested production hunks.
 *
 * Correspondence is file-level: a production file is covered when the
 * PR also changes a test file whose normalized stem matches the
 * production file stem or its parent directory name.
 */

import { parseUnifiedDiff } from './parse.js';
import type { DiffHunk, ParsedFileDiff } from './types.js';

/** One production hunk with no corresponding test change in the PR. */
export interface UntestedHunk {
  /** Display path of the production file (rename → new path). */
  file: string;
  /** Raw `@@` hunk header, including any trailing section heading. */
  header: string;
  oldStart: number;
  newStart: number;
  added: number;
  removed: number;
}

/** Result of scanning a unified diff for untested production hunks. */
export interface UntestedHunkReport {
  hunks: UntestedHunk[];
  /** Distinct production files that contributed at least one untested hunk. */
  files: string[];
  /** Test files that had at least one real change in the PR. */
  testFilesChanged: string[];
}

const TEST_DIR_RE = /(?:^|\/)(?:__tests__|__test__|tests?|specs?)(?:\/|$)/i;

const TEST_BASENAME_RES: RegExp[] = [
  /\.(?:test|spec)\.[^.]+$/i,
  /^test_.*\.py$/i,
  /_test\.py$/i,
  /_test\.go$/i,
  /(?:Test|Tests|IT)\.java$/,
  /_test\.rs$/i,
  /(?:Test|Tests)\.kt$/,
  /Tests?\.cs$/,
  /Test\.php$/i,
  /_spec\.rb$/i,
  /_test\.rb$/i,
];

const DOC_PATH_RE = /(?:^|\/)(?:docs?|documentation)\//i;
const DOC_BASENAME_RE =
  /^(?:readme|changelog|license|licence|contributing|code_of_conduct|authors|history|news)(?:\..*)?$/i;
const DOC_EXT_RE = /\.(?:md|mdx|rst|adoc|txt)$/i;

const LOCKFILE_BASENAME_RE =
  /^(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|npm-shrinkwrap\.json|go\.sum|Cargo\.lock|poetry\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|pdm\.lock|bun\.lockb?|flake\.lock)$/i;

const GENERATED_PATH_RE =
  /(?:^|\/)(?:dist|build|out|coverage|vendor|node_modules|\.next|\.turbo|__generated__|generated)\//i;
const GENERATED_BASENAME_RE =
  /(?:\.generated\.|\.min\.(?:js|css)$|\.pb\.go$|_pb2(?:_grpc)?\.py$|\.g\.dart$|\.designer\.cs$)/i;

const CONFIG_PATH_RE = /(?:^|\/)(?:\.github|\.gitlab|\.circleci|\.husky)\//i;
const CONFIG_BASENAME_RE =
  /^(?:package\.json|tsconfig(?:\..+)?\.json|jsconfig\.json|go\.mod|Cargo\.toml|pyproject\.toml|setup\.cfg|setup\.py|Pipfile|requirements(?:-[\w.-]+)?\.txt|composer\.json|Gemfile|Dockerfile(?:\..+)?|docker-compose(?:\..+)?\.ya?ml|Makefile|Jenkinsfile|\.gitignore|\.gitattributes|\.npmrc|\.nvmrc|\.editorconfig|\.dockerignore|biome\.jsonc?|turbo\.json|pnpm-workspace\.yaml|\.env(?:\..+)?)$/i;
const CONFIG_EXT_RE = /\.(?:ya?ml|toml|ini|cfg|conf)$/i;
const CONFIG_NAME_RE =
  /(?:^|[\\/])(?:\.[^/]*rc(?:\.[^/]+)?|[^/]*\.config\.[cm]?[jt]s|[^/]*\.config\.mjs)$/i;

const STYLE_EXT_RE = /\.(?:css|scss|sass|less)$/i;
const ASSET_EXT_RE = /\.(?:png|jpe?g|gif|webp|ico|svg|woff2?|ttf|eot|mp[34]|wav|pdf|zip|gz|tgz)$/i;

const SOURCE_EXT_RE =
  /\.(?:[cm]?[jt]sx?|mts|cts|py|pyi|go|rs|java|kt|kts|cs|php|rb|scala|swift|c|cc|cpp|cxx|h|hh|hpp|hxx|sql|sh|bash|zsh)$/i;

/** Max hunks rendered in prompt/comment sections before a "+N more" line. */
export const UNTESTED_HUNK_RENDER_CAP = 30;

function basename(filePath: string): string {
  const parts = filePath.split('/');
  return parts[parts.length - 1] ?? filePath;
}

function parentDirName(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean);
  return parts.length >= 2 ? (parts[parts.length - 2] ?? '') : '';
}

function stripExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  if (idx <= 0) return name;
  return name.slice(0, idx);
}

/**
 * Normalize a file path to a comparison stem: drop test/spec affixes
 * and the language extension so `auth.test.ts`, `test_auth.py`,
 * `auth_test.go`, and `AuthTest.java` all collapse toward `auth`.
 */
export function fileStem(filePath: string): string {
  let stem = stripExtension(basename(filePath));
  stem = stem.replace(/\.(?:test|spec)$/i, '');
  stem = stem.replace(/^(?:test_)/i, '');
  stem = stem.replace(/(?:_test|_spec)$/i, '');
  stem = stem.replace(/(?:Tests|Test|IT)$/u, '');
  return stem.toLowerCase();
}

export function isTestPath(filePath: string): boolean {
  if (!filePath) return false;
  if (TEST_DIR_RE.test(filePath)) return true;
  const base = basename(filePath);
  return TEST_BASENAME_RES.some((re) => re.test(base));
}

export function isIgnoredNonProductionPath(filePath: string): boolean {
  if (!filePath) return true;
  const base = basename(filePath);
  if (DOC_PATH_RE.test(filePath) || DOC_BASENAME_RE.test(base) || DOC_EXT_RE.test(base)) {
    return true;
  }
  if (LOCKFILE_BASENAME_RE.test(base)) return true;
  if (GENERATED_PATH_RE.test(filePath) || GENERATED_BASENAME_RE.test(base)) return true;
  if (
    CONFIG_PATH_RE.test(filePath) ||
    CONFIG_BASENAME_RE.test(base) ||
    CONFIG_EXT_RE.test(base) ||
    CONFIG_NAME_RE.test(filePath)
  ) {
    return true;
  }
  if (STYLE_EXT_RE.test(base) || ASSET_EXT_RE.test(base)) return true;
  return false;
}

export function isProductionPath(filePath: string): boolean {
  if (!filePath || isTestPath(filePath) || isIgnoredNonProductionPath(filePath)) {
    return false;
  }
  return SOURCE_EXT_RE.test(basename(filePath));
}

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/').replace(/^\.\//, '');
}

function dirName(filePath: string): string {
  const normalized = normalizePath(filePath);
  const idx = normalized.lastIndexOf('/');
  return idx === -1 ? '' : normalized.slice(0, idx);
}

const TEST_DIR_SEGMENT_RE = /^(?:__tests__|__test__|tests?|specs?)$/i;

function stripTestDirSegments(dir: string): string {
  return dir
    .split('/')
    .filter((segment) => segment && !TEST_DIR_SEGMENT_RE.test(segment))
    .join('/');
}

function mavenMirrorDir(dir: string): string | undefined {
  if (dir.includes('/src/main/')) return dir.replace('/src/main/', '/src/test/');
  if (dir.startsWith('src/main/')) return `src/test/${dir.slice('src/main/'.length)}`;
  if (dir.includes('/src/test/')) return dir.replace('/src/test/', '/src/main/');
  if (dir.startsWith('src/test/')) return `src/main/${dir.slice('src/test/'.length)}`;
  return undefined;
}

/**
 * True when the test lives next to the production file, in a sibling or
 * mirrored `__tests__` / `tests` directory, or in a Maven `src/test` tree.
 */
export function directoriesAreRelated(testPath: string, productionPath: string): boolean {
  const testDir = dirName(testPath);
  const prodDir = dirName(productionPath);
  if (testDir === prodDir) return true;

  const strippedTest = stripTestDirSegments(testDir);
  const strippedProd = stripTestDirSegments(prodDir);
  if (strippedTest === strippedProd) return true;
  if (strippedTest === prodDir || strippedProd === testDir) return true;

  const mirroredProd = mavenMirrorDir(prodDir);
  if (
    mirroredProd &&
    (testDir === mirroredProd || strippedTest === stripTestDirSegments(mirroredProd))
  ) {
    return true;
  }

  // Repo-level `tests/` or `__tests__/` trees cover production files with the
  // same exact stem (`tests/test_billing.py` ↔ `app/billing.py`).
  if (/^(?:__tests__|__test__|tests?|specs?)(?:\/|$)/i.test(normalizePath(testPath))) {
    return true;
  }

  // `src/auth.test.ts` covering `src/auth/login.ts`: test sits in the parent.
  if (
    prodDir === `${testDir}/${parentDirName(productionPath)}` ||
    prodDir.startsWith(`${testDir}/`)
  ) {
    const parent = parentDirName(productionPath).toLowerCase();
    if (parent && fileStem(testPath) === parent) return true;
  }

  return false;
}

/**
 * True when `testPath` is a plausible test counterpart of `productionPath`.
 * Requires an exact normalized stem (or an exact parent-directory stem) and
 * a related directory so `auth.test.ts` cannot cover `authorization.ts` and
 * `src/a/index.test.ts` cannot cover `src/b/index.ts`.
 */
export function testCoversProduction(testPath: string, productionPath: string): boolean {
  if (!isTestPath(testPath) || !isProductionPath(productionPath)) return false;
  if (!directoriesAreRelated(testPath, productionPath)) return false;
  const test = fileStem(testPath);
  if (!test) return false;
  const prod = fileStem(productionPath);
  if (prod && test === prod) {
    return true;
  }
  const parent = parentDirName(productionPath).toLowerCase();
  if (parent && parent !== 'src' && parent !== 'lib' && parent !== 'app' && test === parent) {
    return true;
  }
  return false;
}

function hunkChangeCounts(hunk: DiffHunk): {
  added: number;
  removed: number;
  substantive: boolean;
} {
  let added = 0;
  let removed = 0;
  let substantive = false;
  for (const line of hunk.lines) {
    if (line.prefix === '+') {
      added++;
      if (line.content.trim().length > 0) substantive = true;
    } else if (line.prefix === '-') {
      removed++;
      if (line.content.trim().length > 0) substantive = true;
    }
  }
  return { added, removed, substantive };
}

function fileDisplayPath(file: ParsedFileDiff): string {
  return file.path || file.newPath || file.oldPath || '';
}

function fileHasRealChange(file: ParsedFileDiff): boolean {
  if (file.isBinary) return false;
  if (file.isNew || file.isDeleted || file.isRename) return true;
  return file.hunks.some((hunk) => hunkChangeCounts(hunk).substantive);
}

/**
 * Scan a unified diff and return production hunks whose file has no
 * corresponding test-file change in the same diff.
 *
 * Never throws: unparseable input yields an empty report.
 */
export function detectUntestedHunks(diff: string): UntestedHunkReport {
  const empty: UntestedHunkReport = { hunks: [], files: [], testFilesChanged: [] };
  if (!diff?.trim()) return empty;

  let parsed: ReturnType<typeof parseUnifiedDiff>;
  try {
    parsed = parseUnifiedDiff(diff);
  } catch {
    return empty;
  }

  const testFilesChanged: string[] = [];
  const productionFiles: ParsedFileDiff[] = [];

  for (const file of parsed.files) {
    const path = fileDisplayPath(file);
    if (!path || file.isBinary) continue;
    if (isTestPath(path)) {
      if (fileHasRealChange(file)) testFilesChanged.push(path);
      continue;
    }
    if (isProductionPath(path)) productionFiles.push(file);
  }

  const hunks: UntestedHunk[] = [];
  const files: string[] = [];

  for (const file of productionFiles) {
    const path = fileDisplayPath(file);
    const covered = testFilesChanged.some((testPath) => testCoversProduction(testPath, path));
    if (covered) continue;

    let fileFlagged = false;
    for (const hunk of file.hunks) {
      const counts = hunkChangeCounts(hunk);
      if (!counts.substantive) continue;
      hunks.push({
        file: path,
        header: hunk.header,
        oldStart: hunk.oldStart,
        newStart: hunk.newStart,
        added: counts.added,
        removed: counts.removed,
      });
      fileFlagged = true;
    }
    if (fileFlagged) files.push(path);
  }

  return { hunks, files, testFilesChanged };
}

/** Strip control chars / markdown-breakers from an attacker-controlled path. */
export function sanitizeUntestedPath(filePath: string): string {
  return filePath
    .replace(/[\r\n\t]/g, ' ')
    .replace(/`/g, '')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, 240);
}

export const UNTESTED_HUNKS_UNTRUSTED_LABEL = 'UNTESTED PRODUCTION HUNKS (untrusted PR paths)';

/**
 * Trusted prompt section listing untested production hunks.
 * Empty report → `''` so callers can `.filter(Boolean)` and keep
 * prompts byte-identical when every production hunk is covered.
 *
 * Paths come from the PR diff (attacker-controlled) and are sanitized
 * before interpolation. Raw hunk-header text after `@@` is dropped.
 * The path list is fenced as untrusted data; the instructional frame
 * stays trusted.
 */
export function formatUntestedHunksPrompt(report: UntestedHunkReport | undefined): string {
  if (!report || report.hunks.length === 0) return '';

  const shown = report.hunks.slice(0, UNTESTED_HUNK_RENDER_CAP);
  const remaining = report.hunks.length - shown.length;
  const lines = shown.map((hunk) => {
    const file = sanitizeUntestedPath(hunk.file);
    return `- ${file}:${hunk.newStart} (+${hunk.added}/-${hunk.removed})`;
  });

  let section = '## Untested production hunks\n';
  section += 'The following production hunks have no corresponding test-file changes in this PR. ';
  section += 'Treat missing tests as review context: call out untested behavior when it matters, ';
  section +=
    'especially around security-sensitive sinks. Do not invent coverage that is not in the diff.\n';
  if (report.testFilesChanged.length === 0) {
    section += 'No test files were changed in this PR.\n';
  } else {
    section += `Test files changed: ${report.testFilesChanged.map(sanitizeUntestedPath).join(', ')}\n`;
  }

  const dataLines = [...lines];
  if (remaining > 0) {
    dataLines.push(`+${remaining} more untested hunk${remaining === 1 ? '' : 's'}`);
  }
  const body = dataLines.join('\n');
  const safeBody = body.replace(/<\/?UNTRUSTED\b[^>]*>/gi, ' ');
  section += `<UNTRUSTED label="${UNTESTED_HUNKS_UNTRUSTED_LABEL}">\n${safeBody}\n</UNTRUSTED>\n`;
  return section;
}
