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

  it('does not flag a gRPC import or a call that sets a deadline', () => {
    const imported = addedFileDiff('src/rpc.ts', ['import client from "grpc-client";']);
    const deadline = addedFileDiff('src/orders.ts', [
      'client.getOrder(req, { deadlineMs: 1500 });',
    ]);
    expect(scanResilience(imported)).toEqual([]);
    expect(
      scanResilience(deadline).some((finding) => finding.message.includes('missing-timeout')),
    ).toBe(false);
  });

  it('does not scan documentation files for retry wording', () => {
    const diff = [
      addedFileDiff('src/client.ts', ['await fetch("https://example.test", { timeout: 1000 });']),
      addedFileDiff('docs/guide.md', [
        'The client retries failed requests. Use POST to create orders.',
      ]),
    ].join('\n');
    expect(scanResilience(diff).every((finding) => finding.file !== 'docs/guide.md')).toBe(true);
  });

  it('does not read a checkout path that escapes the review directory', () => {
    const diff = addedFileDiff('src/billing.ts', [
      'await fetch("https://payments.example/charge");',
    ]);
    const findings = scanResilience(diff, '/tmp/ghagga-review-root');
    expect(findings.some((finding) => finding.message.includes('missing-timeout'))).toBe(true);
  });

  it('does not treat a method definition, a corpus file, or a comment as a network retry', () => {
    const method = addedFileDiff('src/store.rs', [
      'async fn fetch(&self) -> Vec<u8> { Vec::new() }',
    ]);
    const corpus = addedFileDiff('src/fp-eval/corpus.ts', [
      'export const sample = `await fetch("https://example.test")`;',
    ]);
    const comment = addedFileDiff('src/relay.py', [
      '# the relay retries deferred rows',
      'def relay():',
      '    return 1',
    ]);
    expect(scanResilience(method)).toEqual([]);
    expect(scanResilience(corpus)).toEqual([]);
    expect(scanResilience(comment)).toEqual([]);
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
