/**
 * Minimal unified-diff reader for the security FP evaluation suite.
 *
 * Only added lines are returned. Context and deletions are ignored so the
 * scanner stays focused on what the change introduces.
 */

import type { DiffAddedLine, DiffFileSlice } from './types.js';

const FILE_HEADER = /^\+\+\+ (?:b\/)?(.+)$/;
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Build a one-file unified diff that only adds `lines`. Used by the corpus
 * so cases stay readable without hand-written hunk headers.
 */
export function addedFileDiff(filePath: string, lines: readonly string[]): string {
  const body = lines.map((line) => `+${line}`).join('\n');
  return [
    `diff --git a/${filePath} b/${filePath}`,
    '--- /dev/null',
    `+++ b/${filePath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    body,
    '',
  ].join('\n');
}

/** Collect added lines, grouped by file, from a unified diff. */
export function parseDiffSlices(diff: string): DiffFileSlice[] {
  const files = new Map<string, DiffAddedLine[]>();
  let currentFile = '';
  let nextNewLine = 1;

  for (const raw of diff.split('\n')) {
    const fileMatch = FILE_HEADER.exec(raw);
    if (fileMatch?.[1] && fileMatch[1] !== '/dev/null') {
      currentFile = fileMatch[1];
      if (!files.has(currentFile)) files.set(currentFile, []);
      continue;
    }

    const hunkMatch = HUNK_HEADER.exec(raw);
    if (hunkMatch?.[1]) {
      nextNewLine = Number.parseInt(hunkMatch[1], 10);
      continue;
    }

    if (!currentFile) continue;

    if (raw.startsWith('+') && !FILE_HEADER.test(raw) && raw !== '+++ /dev/null') {
      const added = files.get(currentFile) ?? [];
      added.push({ file: currentFile, line: nextNewLine, text: raw.slice(1) });
      files.set(currentFile, added);
      nextNewLine += 1;
      continue;
    }

    if (raw.startsWith('-') && !raw.startsWith('---')) {
      continue;
    }

    if (raw.startsWith('\\')) continue;

    // Context line (including a leading space) advances the new-file cursor.
    if (raw.startsWith(' ') || raw === '') {
      nextNewLine += 1;
    }
  }

  return [...files.entries()].map(([file, addedLines]) => ({
    file,
    addedLines,
    addedText: addedLines.map((entry) => entry.text).join('\n'),
  }));
}
