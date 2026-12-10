/**
 * Generic OpenAI-compatible chat provider.
 *
 * One client, any base URL: Groq, OpenRouter, Together, DeepSeek, LM Studio,
 * vLLM, and anything else that speaks `/chat/completions`. The API key is
 * passed to the SDK as a bearer token and is never logged.
 */

import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateText } from 'ai';
import type { GenerateTextFn } from './generate-fn.js';

export interface OpenAICompatibleGenerateOptions {
  /** API root, for example `https://api.groq.com/openai/v1`. Trailing slashes are stripped. */
  baseUrl: string;
  /** Bearer token. Never written to logs. */
  apiKey: string;
  /** Model id on that API. */
  model: string;
  /**
   * Label stored on the generate result.
   * Defaults to `openai-compatible`. The deprecated `groq` alias passes `groq`.
   */
  providerLabel?: string;
}

/**
 * Create a GenerateTextFn that calls an OpenAI-compatible chat completions API.
 */
export function createOpenAICompatibleGenerateFn(
  options: OpenAICompatibleGenerateOptions,
): GenerateTextFn {
  const providerLabel = options.providerLabel ?? 'openai-compatible';
  const baseURL = options.baseUrl.replace(/\/+$/, '');
  const client = createOpenAICompatible({
    name: providerLabel,
    baseURL,
    apiKey: options.apiKey,
  });
  const chat = client.chatModel(options.model);

  return async (system, prompt) => {
    const result = await generateText({ model: chat, system, prompt });
    return {
      text: result.text,
      tokensUsed: (result.usage?.inputTokens ?? 0) + (result.usage?.outputTokens ?? 0),
      ...(result.usage?.inputTokens !== undefined ? { inputTokens: result.usage.inputTokens } : {}),
      ...(result.usage?.outputTokens !== undefined
        ? { outputTokens: result.usage.outputTokens }
        : {}),
      provider: providerLabel,
      model: options.model,
    };
  };
}
