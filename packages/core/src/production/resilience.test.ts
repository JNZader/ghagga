import { describe, expect, it } from 'vitest';
import { addedFileDiff } from './fp-eval/diff.js';
import { isResilienceApplicable, scanResilience } from './resilience.js';

describe('resilience scan', () => {
  it('activates only when the diff touches network or queue code', () => {
    expect(isResilienceApplicable(addedFileDiff('src/math.ts', ['export const n = 1;']))).toBe(
      false,
    );
    expect(
      isResilienceApplicable(
        addedFileDiff('src/client.ts', ['await fetch("https://example.test");']),
      ),
    ).toBe(true);
  });

  it('does not flag a fetch when a timeout exists outside the added line', () => {
    const diff = [
      'diff --git a/src/client.ts b/src/client.ts',
      '--- a/src/client.ts',
      '+++ b/src/client.ts',
      '@@ -1,3 +1,4 @@',
      ' const opts = { timeout: 3000 };',
      ' export async function load() {',
      '+  return fetch("/items", opts);',
      ' }',
      '',
    ].join('\n');
    expect(
      scanResilience(diff).some((finding) => finding.message.includes('missing-timeout')),
    ).toBe(false);
  });

  it('flags a fetch with no timeout in the file', () => {
    const diff = addedFileDiff('src/billing.ts', [
      'await fetch("https://payments.example/charge");',
    ]);
    expect(
      scanResilience(diff).some((finding) => finding.message.includes('missing-timeout')),
    ).toBe(true);
  });
});
