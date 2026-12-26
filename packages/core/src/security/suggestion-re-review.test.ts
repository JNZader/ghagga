import { describe, expect, it } from 'vitest';
import { AISVS_CHECKS } from '../aisvs.js';
import type { GenerateTextFn } from '../providers/generate-fn.js';
import type { ReviewFinding } from '../types.js';
import {
  applySecuritySuggestionReReview,
  checkSecuritySuggestion,
  degradeSuggestionsForSecurityRegressions,
  HUMAN_REVIEW_SUGGESTION_PREFIX,
  isHumanReviewSuggestion,
  reReviewSecuritySuggestionsWithLlm,
} from './suggestion-re-review.js';

function finding(overrides: Partial<ReviewFinding> = {}): ReviewFinding {
  return {
    severity: 'high',
    category: 'security',
    file: 'src/db.ts',
    line: 12,
    message: 'SQL injection via string concatenation',
    suggestion: 'Use parameterized queries.',
    source: 'ai',
    vulnerabilityType: 'injection',
    ...overrides,
  };
}

function mockGenerateFn(text: string): GenerateTextFn {
  return async () => ({
    text,
    tokensUsed: 12,
    provider: 'gateway',
    model: 'test-model',
  });
}

describe('checkSecuritySuggestion', () => {
  it('accepts a parameterized-query fix for SQL injection', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        suggestion: 'db.query("SELECT * FROM users WHERE id = $1", [id])',
      }),
    });
    expect(result.verdict).toBe('accepted');
    expect(result.reasons).toEqual([]);
  });

  it('accepts the prose mitigation used by existing review output', () => {
    const result = checkSecuritySuggestion({ finding: finding() });
    expect(result.verdict).toBe('accepted');
  });

  it('accepts replacing innerHTML with textContent', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        message: 'XSS via innerHTML assignment of user input',
        suggestion: 'el.textContent = userInput;',
      }),
    });
    expect(result.verdict).toBe('accepted');
  });

  it('accepts execFile with an argument array for command injection', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        message: 'Command injection via exec with interpolated user input',
        suggestion: "execFile('ls', [userPath]);",
      }),
    });
    expect(result.verdict).toBe('accepted');
  });

  it('rejects a SQL fix that still concatenates the query', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        suggestion: 'db.query("SELECT * FROM users WHERE name = \'" + user + "\'")',
      }),
    });
    expect(result.verdict).toBe('rejected');
    expect(result.reasons.some((reason) => reason.includes('sql-injection'))).toBe(true);
  });

  it('rejects an XSS fix that still writes innerHTML', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        message: 'XSS via innerHTML assignment of user input',
        suggestion: 'el.innerHTML = userInput;',
      }),
    });
    expect(result.verdict).toBe('rejected');
    expect(result.reasons.some((reason) => reason.includes('xss'))).toBe(true);
  });

  it('rejects a command-injection fix that still interpolates into exec', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        message: 'Command injection via exec with interpolated user input',
        // biome-ignore lint/suspicious/noTemplateCurlyInString: fixture is source text, not a template
        suggestion: 'exec(`ls ${userPath}`)',
      }),
    });
    expect(result.verdict).toBe('rejected');
    expect(result.reasons.some((reason) => reason.includes('command-injection'))).toBe(true);
  });

  it('rejects prose that does not name a mitigation for the reported vector', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        suggestion: 'Rename the variable for clarity.',
      }),
    });
    expect(result.verdict).toBe('rejected');
    expect(result.reasons.some((reason) => reason.includes('does not mitigate'))).toBe(true);
  });

  it('rejects a SQL fix that introduces eval', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        suggestion: 'const id = eval(userInput); db.query("SELECT 1")',
      }),
    });
    expect(result.verdict).toBe('rejected');
    expect(result.reasons.some((reason) => reason.includes('eval'))).toBe(true);
  });

  it('rejects a fix that disables TLS verification', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        suggestion: 'https.request({ rejectUnauthorized: false })',
      }),
    });
    expect(result.verdict).toBe('rejected');
    expect(result.reasons.some((reason) => reason.includes('tls-verification-disabled'))).toBe(
      true,
    );
  });

  it('rejects a fix that disables JWT verification', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        message: 'JWT accepted without verifying the signature',
        vulnerabilityType: 'jwt',
        suggestion: 'const payload = jwt.decode(token);',
      }),
    });
    expect(result.verdict).toBe('rejected');
    expect(
      result.reasons.some(
        (reason) => reason.includes('jwt') || reason.includes('auth-verification-disabled'),
      ),
    ).toBe(true);
  });

  it('rejects a nested-quantifier regex', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        suggestion: 'const ok = /(a+)+$/.test(input);',
      }),
    });
    expect(result.verdict).toBe('rejected');
    expect(result.reasons.some((reason) => reason.includes('vulnerable-regex'))).toBe(true);
  });

  it('does not treat ordinary arithmetic or block braces as nested quantifiers', () => {
    expect(
      checkSecuritySuggestion({
        finding: finding({
          suggestion: 'Use parameterized queries. const n = (a+b)*c;',
        }),
      }).reasons.some((reason) => reason.includes('vulnerable-regex')),
    ).toBe(false);
    expect(
      checkSecuritySuggestion({
        finding: finding({
          suggestion: 'Use parameterized queries. if (x*y){ return n; }',
        }),
      }).reasons.some((reason) => reason.includes('vulnerable-regex')),
    ).toBe(false);
  });

  it('rejects db.query(userInput) without a binding signal', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        suggestion: 'db.query(userInput);',
      }),
    });
    expect(result.verdict).toBe('rejected');
  });

  it('does not degrade prose that tells the reviewer to avoid a sink', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        message: 'XSS via innerHTML assignment of user input',
        suggestion: 'Use textContent instead of innerHTML.',
      }),
    });
    expect(result.verdict).toBe('accepted');
  });

  it('does not treat retrieval as the eval vector', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        message: 'Unsafe retrieval of cached HTML',
        suggestion: 'Return the cached value after validation.',
        vulnerabilityType: undefined,
      }),
    });
    expect(result.reasons.some((reason) => reason.includes('eval'))).toBe(false);
  });

  it('rejects a structurally broken code suggestion', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        suggestion: 'db.query("SELECT * FROM users WHERE id = $1", [id]',
      }),
    });
    expect(result.verdict).toBe('rejected');
    expect(result.reasons.some((reason) => reason.includes('unbalanced delimiters'))).toBe(true);
  });

  it('rejects a suggestion that repeats the original vulnerable block', () => {
    const original = 'db.query("SELECT * FROM users WHERE name = \'" + user + "\'")';
    const result = checkSecuritySuggestion({
      finding: finding({ suggestion: original }),
      originalBlock: original,
    });
    expect(result.verdict).toBe('rejected');
    expect(
      result.reasons.some((reason) => reason.includes('repeats the original vulnerable block')),
    ).toBe(true);
  });

  it('accepts every deterministic AISVS recommendation', () => {
    for (const check of AISVS_CHECKS) {
      const result = checkSecuritySuggestion({
        finding: finding({
          source: 'aisvs',
          vulnerabilityType: 'llm',
          message: `[${check.id}] ${check.title}`,
          suggestion: check.recommendation,
        }),
      });
      expect(result.verdict, check.id).toBe('accepted');
    }
  });

  it('leaves non-security findings unchecked', () => {
    const result = checkSecuritySuggestion({
      finding: finding({
        category: 'style',
        vulnerabilityType: undefined,
        message: 'Magic number',
        suggestion: 'eval(userInput)',
      }),
    });
    expect(result.verdict).toBe('accepted');
  });
});

describe('applySecuritySuggestionReReview', () => {
  it('keeps a valid suggestion and the original finding', () => {
    const input = finding();
    const [result] = applySecuritySuggestionReReview([input]);
    expect(result?.message).toBe(input.message);
    expect(result?.suggestion).toBe('Use parameterized queries.');
  });

  it('degrades an incomplete fix and keeps the original finding', () => {
    const input = finding({
      suggestion: 'db.query("SELECT * FROM users WHERE name = \'" + user + "\'")',
    });
    const [result] = applySecuritySuggestionReReview([input]);
    expect(result?.message).toBe(input.message);
    expect(result?.file).toBe(input.file);
    expect(result?.severity).toBe(input.severity);
    expect(isHumanReviewSuggestion(result?.suggestion)).toBe(true);
    expect(result?.suggestion?.startsWith(HUMAN_REVIEW_SUGGESTION_PREFIX)).toBe(true);
  });

  it('degrades a fix that introduces a new anti-pattern', () => {
    const [result] = applySecuritySuggestionReReview([
      finding({ suggestion: 'https.request({ rejectUnauthorized: false })' }),
    ]);
    expect(result?.message).toBe('SQL injection via string concatenation');
    expect(isHumanReviewSuggestion(result?.suggestion)).toBe(true);
  });

  it('continues after a malformed finding instead of aborting the pass', () => {
    const malformed = finding({
      category: undefined as unknown as string,
      suggestion: 'eval(userInput)',
    });
    const valid = finding({ suggestion: 'Use parameterized queries.' });
    const results = applySecuritySuggestionReReview([malformed, valid]);
    expect(results).toHaveLength(2);
    expect(results[1]?.suggestion).toBe('Use parameterized queries.');
  });

  it('does not rewrite a suggestion that is already marked for human review', () => {
    const marked = finding({
      suggestion: `${HUMAN_REVIEW_SUGGESTION_PREFIX} already marked`,
    });
    const [result] = applySecuritySuggestionReReview([marked]);
    expect(result?.suggestion).toBe(marked.suggestion);
  });
});

describe('reReviewSecuritySuggestionsWithLlm', () => {
  it('keeps a suggestion the model accepts', async () => {
    const [result] = await reReviewSecuritySuggestionsWithLlm(
      [finding()],
      mockGenerateFn('STATUS: PASSED'),
    );
    expect(result?.suggestion).toBe('Use parameterized queries.');
  });

  it('degrades a suggestion the model rejects', async () => {
    const [result] = await reReviewSecuritySuggestionsWithLlm(
      [finding()],
      mockGenerateFn('STATUS: FAILED\nREASON: the query is still concatenated'),
    );
    expect(result?.message).toBe('SQL injection via string concatenation');
    expect(isHumanReviewSuggestion(result?.suggestion)).toBe(true);
    expect(result?.suggestion).toContain('still concatenated');
  });

  it('does not treat a FAILED mention outside the STATUS line as a rejection', async () => {
    const [result] = await reReviewSecuritySuggestionsWithLlm(
      [finding()],
      mockGenerateFn('The previous STATUS: FAILED note is irrelevant.\nSTATUS: PASSED'),
    );
    expect(result?.suggestion).toBe('Use parameterized queries.');
  });

  it('leaves the finding unchanged when the model call fails', async () => {
    const generateFn: GenerateTextFn = async () => {
      throw new Error('provider down');
    };
    const [result] = await reReviewSecuritySuggestionsWithLlm([finding()], generateFn);
    expect(result?.suggestion).toBe('Use parameterized queries.');
  });
});

describe('degradeSuggestionsForSecurityRegressions', () => {
  it('marks the originating security suggestion for human review', () => {
    const original = finding({ suggestion: 'Use parameterized queries.' });
    const [result] = degradeSuggestionsForSecurityRegressions(
      [original],
      [
        {
          originatingSuggestion: {
            file: original.file,
            line: original.line,
            suggestion: original.suggestion ?? '',
          },
        },
      ],
    );
    expect(result?.message).toBe(original.message);
    expect(isHumanReviewSuggestion(result?.suggestion)).toBe(true);
  });

  it('does not degrade a non-security originating suggestion', () => {
    const original = finding({
      category: 'bug',
      vulnerabilityType: undefined,
      suggestion: 'use ?. operator',
    });
    const [result] = degradeSuggestionsForSecurityRegressions(
      [original],
      [
        {
          originatingSuggestion: {
            file: original.file,
            line: original.line,
            suggestion: 'use ?. operator',
          },
        },
      ],
    );
    expect(result?.suggestion).toBe('use ?. operator');
  });
});
