import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText } from 'ai';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOpenAICompatibleGenerateFn } from './openai-compatible.js';

vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: vi.fn(),
}));

vi.mock('ai', () => ({
  generateText: vi.fn(),
}));

const API_KEY = 'sk-test-openai-compatible-secret';

describe('createOpenAICompatibleGenerateFn', () => {
  const chatModel = vi.fn((modelId: string) => ({ modelId }));

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createOpenAICompatible).mockReturnValue({ chatModel } as never);
    vi.mocked(generateText).mockResolvedValue({
      text: 'STATUS: PASSED\nSUMMARY: ok\n',
      usage: { inputTokens: 3, outputTokens: 4 },
    } as never);
  });

  it('calls chat completions with the base URL, API key, and model', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});

    const generate = createOpenAICompatibleGenerateFn({
      baseUrl: 'https://api.example.com/v1/',
      apiKey: API_KEY,
      model: 'vendor/model',
    });
    const result = await generate('system', 'prompt');

    expect(createOpenAICompatible).toHaveBeenCalledWith({
      name: 'openai-compatible',
      baseURL: 'https://api.example.com/v1',
      apiKey: API_KEY,
    });
    expect(chatModel).toHaveBeenCalledWith('vendor/model');
    expect(generateText).toHaveBeenCalledWith(
      expect.objectContaining({ system: 'system', prompt: 'prompt' }),
    );
    expect(result).toEqual({
      text: 'STATUS: PASSED\nSUMMARY: ok\n',
      tokensUsed: 7,
      inputTokens: 3,
      outputTokens: 4,
      provider: 'openai-compatible',
      model: 'vendor/model',
    });

    const logged = [...log.mock.calls, ...warn.mock.calls, ...error.mock.calls, ...info.mock.calls]
      .flat()
      .map((part) => String(part))
      .join('\n');
    expect(logged).not.toContain(API_KEY);

    log.mockRestore();
    warn.mockRestore();
    error.mockRestore();
    info.mockRestore();
  });

  it('stores the caller-supplied provider label (groq alias)', async () => {
    const generate = createOpenAICompatibleGenerateFn({
      baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: API_KEY,
      model: 'openai/gpt-oss-120b',
      providerLabel: 'groq',
    });
    const result = await generate('system', 'prompt');

    expect(createOpenAICompatible).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'groq', baseURL: 'https://api.groq.com/openai/v1' }),
    );
    expect(result.provider).toBe('groq');
  });

  it('omits the token split when the API does not report usage', async () => {
    vi.mocked(generateText).mockResolvedValueOnce({ text: 'ok', usage: {} } as never);
    const generate = createOpenAICompatibleGenerateFn({
      baseUrl: 'https://api.example.com/v1',
      apiKey: API_KEY,
      model: 'm',
    });
    const result = await generate('s', 'p');
    expect(result.tokensUsed).toBe(0);
    expect(result).not.toHaveProperty('inputTokens');
    expect(result).not.toHaveProperty('outputTokens');
  });
});
