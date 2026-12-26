/**
 * Notes for the default dist ignore glob: keep the ignore for noise
 * reduction, but tell the reviewer when a PR only (or also) changed
 * ignored dist files.
 */

import { filterDiffFiles, parseDiffFiles } from '../utils/diff.js';

const DIST_PATH_RE = /(?:^|\/)dist\//;
const SRC_PATH_RE = /(?:^|\/)src\//;

export function distIgnoreSummaryNote(diff: string, ignorePatterns: readonly string[]): string {
  if (!diff.trim()) return '';
  const allFiles = parseDiffFiles(diff);
  const distFiles = allFiles.filter((file) => DIST_PATH_RE.test(file.path));
  if (distFiles.length === 0) return '';

  const { filtered } = filterDiffFiles(allFiles, [...ignorePatterns]);
  const reviewed = new Set(filtered.map((file) => file.path));
  const ignoredDist = distFiles.filter((file) => !reviewed.has(file.path));
  if (ignoredDist.length === 0) return '';

  const srcChanged = allFiles.some(
    (file) => SRC_PATH_RE.test(file.path) && !DIST_PATH_RE.test(file.path),
  );
  const count = ignoredDist.length;
  const noun = count === 1 ? 'file' : 'files';
  if (!srcChanged) {
    return `Warning: ${count} dist ${noun} changed with no corresponding src/ changes; dist paths matching ignore patterns were not reviewed.`;
  }
  const verb = count === 1 ? 'was' : 'were';
  return `Note: ${count} dist ${noun} matching ignore patterns ${verb} excluded from review.`;
}

export function appendSummaryNote(summary: string, note: string): string {
  if (!note) return summary;
  if (!summary.trim()) return note;
  if (summary.includes(note)) return summary;
  return `${summary.trim()}\n\n${note}`;
}
