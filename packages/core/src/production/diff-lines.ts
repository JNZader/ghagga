/**
 * Diff line helpers for production-quality scanners.
 *
 * Scanners judge added lines. Context lines stay available so a timeout,
 * backoff, or pagination guard that sits outside the hunk can still clear
 * a candidate. Regexes are linear: no nested quantifiers.
 */

import { parseUnifiedDiff } from '../diff/parse.js';

export interface ProductionDiffLine {
  file: string;
  line: number;
  content: string;
  added: boolean;
}

export interface ProductionHunkScope {
  startLine: number;
  endLine: number;
  heading: string;
}

export interface ProductionDiffFile {
  path: string;
  isNew: boolean;
  isDeleted: boolean;
  lines: ProductionDiffLine[];
  addedText: string;
  newSideText: string;
  removedText: string;
  hunks: ProductionHunkScope[];
}

const TEST_PATH = /(?:^|\/)(?:__tests__|tests?|mocks?|fixtures?)\/|\.(?:test|spec)\.[^/]+$/i;

export function isTestPath(file: string): boolean {
  return TEST_PATH.test(file);
}

/** Parse a unified diff into per-file new-side lines. Never throws. */
export function parseProductionDiff(diff: string): ProductionDiffFile[] {
  const parsed = parseUnifiedDiff(diff);
  const files: ProductionDiffFile[] = [];

  for (const file of parsed.files) {
    if (file.isBinary) continue;
    const lines: ProductionDiffLine[] = [];
    const added: string[] = [];
    const removed: string[] = [];
    const newSide: string[] = [];
    const hunks: ProductionHunkScope[] = [];

    for (const hunk of file.hunks) {
      let newLine = hunk.newStart;
      const startLine = hunk.newStart;
      const heading = hunk.header.replace(/^@@.*?@@\s*/, '').trim();
      for (const hunkLine of hunk.lines) {
        if (hunkLine.prefix === '\\') continue;
        if (hunkLine.prefix === '-') {
          removed.push(hunkLine.content);
          continue;
        }
        const entry: ProductionDiffLine = {
          file: file.path,
          line: newLine,
          content: hunkLine.content,
          added: hunkLine.prefix === '+',
        };
        lines.push(entry);
        newSide.push(hunkLine.content);
        if (entry.added) added.push(hunkLine.content);
        newLine += 1;
      }
      hunks.push({ startLine, endLine: Math.max(startLine, newLine - 1), heading });
    }

    files.push({
      path: file.path,
      isNew: file.isNew || file.rawLines.some((line) => line.startsWith('--- /dev/null')),
      isDeleted: file.isDeleted,
      lines,
      addedText: added.join('\n'),
      newSideText: newSide.join('\n'),
      removedText: removed.join('\n'),
      hunks,
    });
  }

  return files;
}

/** Added lines only, skipping deleted files. */
export function addedProductionLines(diff: string): ProductionDiffLine[] {
  const out: ProductionDiffLine[] = [];
  for (const file of parseProductionDiff(diff)) {
    if (file.isDeleted) continue;
    for (const line of file.lines) {
      if (line.added) out.push(line);
    }
  }
  return out;
}
