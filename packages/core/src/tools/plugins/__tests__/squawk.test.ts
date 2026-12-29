import { describe, expect, it } from 'vitest';
import type { RawToolOutput } from '../../types.js';
import { keepSquawkResultsOnAddedLines, parseSquawkOutput, squawkPlugin } from '../squawk.js';

function makeRaw(stdout: string): RawToolOutput {
  return { stdout, stderr: '', exitCode: 0, timedOut: false };
}

describe('squawkPlugin', () => {
  it('auto-detects migration SQL', () => {
    expect(squawkPlugin.detect?.(['migrations/001_init.sql'])).toBe(true);
    expect(squawkPlugin.detect?.(['src/app.ts'])).toBe(false);
  });

  it('parses JSON findings as migration category', () => {
    const findings = parseSquawkOutput(
      makeRaw(
        JSON.stringify([
          {
            file: 'migrations/002.sql',
            line: 3,
            level: 'Warning',
            rule_name: 'require-concurrent-index-creation',
            message: 'Creating an index non-concurrently locks writes',
          },
        ]),
      ),
      '/workspace',
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]?.category).toBe('migration');
    expect(findings[0]?.source).toBe('squawk');
    expect(findings[0]?.line).toBe(4);
    expect(findings[0]?.triggerCondition).toBeTruthy();
    expect(findings[0]?.impact).toBeTruthy();
  });

  it('drops generic timeout rules', () => {
    const findings = parseSquawkOutput(
      makeRaw(
        JSON.stringify([
          {
            file: 'migrations/002.sql',
            line: 0,
            level: 'Warning',
            rule_name: 'require-lock-timeout',
            message: 'Set a lock timeout',
          },
        ]),
      ),
      '/workspace',
    );
    expect(findings).toEqual([]);
  });

  it('keeps only Squawk hits on added lines', () => {
    const diff = [
      'diff --git a/migrations/002.sql b/migrations/002.sql',
      '--- a/migrations/002.sql',
      '+++ b/migrations/002.sql',
      '@@ -1,2 +1,3 @@',
      ' SELECT 1;',
      '+CREATE INDEX users_email_idx ON users (email);',
      ' SELECT 2;',
      '',
    ].join('\n');
    const kept = keepSquawkResultsOnAddedLines(
      JSON.stringify([
        { file: 'migrations/002.sql', line: 0, rule_name: 'prefer-bigint-over-int' },
        { file: 'migrations/002.sql', line: 1, rule_name: 'require-concurrent-index-creation' },
      ]),
      diff,
    );
    expect(JSON.parse(kept)).toEqual([
      { file: 'migrations/002.sql', line: 1, rule_name: 'require-concurrent-index-creation' },
    ]);
  });
});
