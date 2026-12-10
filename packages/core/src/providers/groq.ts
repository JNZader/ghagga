/**
 * Groq provider — deprecated preset of {@link createOpenAICompatibleGenerateFn}.
 *
 * Existing `--provider groq` configs and Action workflows keep calling
 * https://api.groq.com/openai/v1. New configs should set provider
 * `openai-compatible` and pass that base URL explicitly.
 */

import type { GenerateTextFn } from './generate-fn.js';
import { createOpenAICompatibleGenerateFn } from './openai-compatible.js';

/** Groq's OpenAI-compatible API root (chat completions live under /chat/completions). */
export const GROQ_BASE_URL = 'https://api.groq.com/openai/v1';

export const GROQ_DEPRECATION_WARNING =
  '[ghagga] Provider "groq" is deprecated. Use provider "openai-compatible" ' +
  `with base URL ${GROQ_BASE_URL} and GROQ_API_KEY (or --api-key / api-key).`;

let groqDeprecationWarned = false;

/** Warn once per process that `groq` is a deprecated alias. */
export function warnGroqProviderDeprecated(): void {
  if (groqDeprecationWarned) return;
  groqDeprecationWarned = true;
  console.warn(GROQ_DEPRECATION_WARNING);
}

/**
 * Create a GenerateTextFn that calls Groq chat completions.
 *
 * @param model - Groq model id (e.g. 'openai/gpt-oss-120b')
 * @param apiKey - Groq API key. Never logged.
 * @deprecated Use `createOpenAICompatibleGenerateFn` with {@link GROQ_BASE_URL}.
 */
export function createGroqGenerateFn(model: string, apiKey: string): GenerateTextFn {
  warnGroqProviderDeprecated();
  return createOpenAICompatibleGenerateFn({
    baseUrl: GROQ_BASE_URL,
    apiKey,
    model,
    providerLabel: 'groq',
  });
}
