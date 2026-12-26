import { describe, expect, it } from 'vitest';
import { distIgnoreSummaryNote } from './dist-ignore-note.js';

const distOnly = `diff --git a/dist/index.js b/dist/index.js
--- a/dist/index.js
+++ b/dist/index.js
@@ -1,1 +1,2 @@
 a
+b
`;

const distAndSrc = `diff --git a/dist/index.js b/dist/index.js
--- a/dist/index.js
+++ b/dist/index.js
@@ -1,1 +1,2 @@
 a
+b
diff --git a/src/index.ts b/src/index.ts
--- a/src/index.ts
+++ b/src/index.ts
@@ -1,1 +1,2 @@
 a
+b
`;

describe('distIgnoreSummaryNote', () => {
  it('warns when only ignored dist files changed', () => {
    const note = distIgnoreSummaryNote(distOnly, ['**/dist/**']);
    expect(note).toContain('Warning:');
    expect(note).toContain('no corresponding src/ changes');
  });

  it('reports how many dist files were ignored when src also changed', () => {
    const note = distIgnoreSummaryNote(distAndSrc, ['**/dist/**']);
    expect(note).toContain('1 dist file');
    expect(note).toContain('excluded from review');
  });

  it('returns empty when dist is not ignored', () => {
    expect(distIgnoreSummaryNote(distOnly, [])).toBe('');
  });
});
