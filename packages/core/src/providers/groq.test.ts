import { beforeEach, describe, expect, it, vi } from 'vitest';

const createOpenAICompatibleGenerateFn = vi.hoisted(() => vi.fn(() => vi.fn()));

vi.mock('./openai-compatible.js', () => ({
  createOpenAICompatibleGenerateFn,
}));

import { createGroqGenerateFn, GROQ_BASE_URL, GROQ_DEPRECATION_WARNING } from './groq.js';

describe('createGroqGenerateFn', () => {
  beforeEach(() => {
    createOpenAICompatibleGenerateFn.mockClear();
  });

  it('maps groq onto openai-compatible with the Groq base URL and does not log the key', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const apiKey = 'gsk_test_secret';

    createGroqGenerateFn('openai/gpt-oss-120b', apiKey);

    expect(createOpenAICompatibleGenerateFn).toHaveBeenCalledWith({
      baseUrl: GROQ_BASE_URL,
      apiKey,
      model: 'openai/gpt-oss-120b',
      providerLabel: 'groq',
    });
    expect(GROQ_BASE_URL).toBe('https://api.groq.com/openai/v1');

    const deprecationCalls = warn.mock.calls.filter((call) =>
      String(call[0]).includes('deprecated'),
    );
    expect(deprecationCalls).toHaveLength(1);
    expect(deprecationCalls[0]?.[0]).toBe(GROQ_DEPRECATION_WARNING);
    expect(String(deprecationCalls[0]?.[0])).not.toContain(apiKey);

    createGroqGenerateFn('openai/gpt-oss-120b', apiKey);
    const after = warn.mock.calls.filter((call) => String(call[0]).includes('deprecated'));
    expect(after).toHaveLength(1);

    warn.mockRestore();
  });
});
