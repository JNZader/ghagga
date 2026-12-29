import { describe, expect, it } from 'vitest';
import type { RawToolOutput } from '../../types.js';
import { actionlintPlugin, parseActionlintOutput } from '../actionlint.js';

function makeRaw(stdout: string): RawToolOutput {
  return { stdout, stderr: '', exitCode: 0, timedOut: false };
}

describe('actionlintPlugin', () => {
  it('auto-detects GitHub workflow files', () => {
    expect(actionlintPlugin.detect?.(['.github/workflows/ci.yml'])).toBe(true);
    expect(actionlintPlugin.detect?.(['.gitlab-ci.yml'])).toBe(false);
  });

  it('parses JSON findings as cicd category', () => {
    const findings = parseActionlintOutput(
      makeRaw(
        JSON.stringify([
          {
            message: 'unexpected key "branch"',
            filepath: '.github/workflows/ci.yml',
            line: 3,
            kind: 'syntax-check',
          },
        ]),
      ),
      '/workspace',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.category).toBe('cicd');
    expect(findings[0]?.source).toBe('actionlint');
  });
});
