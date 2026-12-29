import { describe, expect, it } from 'vitest';
import { scanCicdWeakening } from './cicd.js';
import { changedFileDiff } from './fp-eval/diff.js';

describe('scanCicdWeakening', () => {
  it('does not flag a needs list that still contains the test job', () => {
    const diff = changedFileDiff(
      '.github/workflows/ci.yml',
      ['jobs:', '  deploy:', '    needs: [lint, test]', '    runs-on: ubuntu-latest'],
      ['jobs:', '  deploy:', '    needs: [lint, test, extra]', '    runs-on: ubuntu-latest'],
    );
    expect(scanCicdWeakening(diff)).toEqual([]);
  });

  it('flags a deploy job that drops its test dependency', () => {
    const diff = changedFileDiff(
      '.github/workflows/ci.yml',
      ['jobs:', '  deploy:', '    needs: [lint, test]', '    runs-on: ubuntu-latest'],
      ['jobs:', '  deploy:', '    needs: [lint]', '    runs-on: ubuntu-latest'],
    );
    const findings = scanCicdWeakening(diff);
    expect(findings.some((finding) => finding.message.includes('gha-deploy-needs-removed'))).toBe(
      true,
    );
    expect(findings.every((finding) => finding.severity === 'medium')).toBe(true);
  });

  it('ignores step-level continue-on-error and if: always()', () => {
    const coverage = changedFileDiff(
      '.github/workflows/ci.yml',
      ['jobs:', '  test:', '    runs-on: ubuntu-latest', '    steps:', '      - run: npm test'],
      [
        'jobs:',
        '  test:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - run: npm test',
        '      - run: upload coverage',
        '        continue-on-error: true',
      ],
    );
    const upload = changedFileDiff(
      '.github/workflows/release.yml',
      ['jobs:', '  deploy:', '    runs-on: ubuntu-latest', '    steps:', '      - run: ship'],
      [
        'jobs:',
        '  deploy:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - run: ship',
        '      - run: upload artifact',
        '        if: always()',
      ],
    );
    expect(scanCicdWeakening(coverage)).toEqual([]);
    expect(scanCicdWeakening(upload)).toEqual([]);
  });

  it('does not treat a test job rename as a removed gate', () => {
    const diff = changedFileDiff(
      '.github/workflows/ci.yml',
      ['jobs:', '  test:', '    runs-on: ubuntu-latest'],
      ['jobs:', '  unit-tests:', '    runs-on: ubuntu-latest'],
    );
    expect(scanCicdWeakening(diff)).toEqual([]);
  });

  it('flags job-level if: always() on deploy when the hunk includes jobs:', () => {
    const diff = [
      'diff --git a/.github/workflows/release.yml b/.github/workflows/release.yml',
      '--- a/.github/workflows/release.yml',
      '+++ b/.github/workflows/release.yml',
      '@@ -1,4 +1,5 @@',
      ' name: release',
      ' jobs:',
      '   deploy:',
      '+    if: always()',
      '     runs-on: ubuntu-latest',
      '',
    ].join('\n');
    expect(
      scanCicdWeakening(diff).some((finding) => finding.message.includes('gha-deploy-always')),
    ).toBe(true);
  });

  it('flags job-level continue-on-error when jobs: is outside the hunk', () => {
    const diff = [
      'diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml',
      '--- a/.github/workflows/ci.yml',
      '+++ b/.github/workflows/ci.yml',
      '@@ -12,3 +12,4 @@ jobs:',
      '   test:',
      '     runs-on: ubuntu-latest',
      '+    continue-on-error: true',
      '     steps:',
      '',
    ].join('\n');
    const findings = scanCicdWeakening(diff);
    expect(findings.some((finding) => finding.message.includes('gha-continue-on-error'))).toBe(
      true,
    );
  });

  it('flags a multiline needs removal when needs: is context', () => {
    const diff = [
      'diff --git a/.github/workflows/ci.yml b/.github/workflows/ci.yml',
      '--- a/.github/workflows/ci.yml',
      '+++ b/.github/workflows/ci.yml',
      '@@ -20,5 +20,4 @@ jobs:',
      '   deploy:',
      '     needs:',
      '       - build',
      '-      - test',
      '     runs-on: ubuntu-latest',
      '',
    ].join('\n');
    expect(
      scanCicdWeakening(diff).some((finding) =>
        finding.message.includes('gha-deploy-needs-removed'),
      ),
    ).toBe(true);
  });

  it('ignores GitLab artifacts when: always', () => {
    const diff = changedFileDiff(
      '.gitlab-ci.yml',
      ['deploy:', '  script: ship'],
      ['deploy:', '  script: ship', '  artifacts:', '    when: always'],
    );
    expect(scanCicdWeakening(diff)).toEqual([]);
  });
});
