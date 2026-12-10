import type { ProviderEntryState } from '../ProviderEntry';
import { OPENAI_COMPATIBLE_MODEL_SUGGESTIONS } from './shared';

export interface OpenAICompatibleFieldsProps {
  index: number;
  entry: ProviderEntryState;
  onUrlChange: (url: string) => void;
  onModelChange: (model: string) => void;
}

/**
 * Fields for an OpenAI-compatible chat API (Groq, OpenRouter, Together,
 * DeepSeek, LM Studio, vLLM, …). The API key lives in the shared
 * credential block and is never rendered back from this component.
 */
export function OpenAICompatibleFields({
  index,
  entry,
  onUrlChange,
  onModelChange,
}: OpenAICompatibleFieldsProps) {
  return (
    <div className="mb-3 space-y-3">
      <div>
        <label
          htmlFor={`openai-base-url-${index}`}
          className="mb-1 block text-xs font-medium text-text-secondary"
        >
          Base URL
          <span className="ml-1 text-red-400">*</span>
        </label>
        <input
          id={`openai-base-url-${index}`}
          type="url"
          autoComplete="off"
          value={entry.baseUrl ?? ''}
          onChange={(e) => onUrlChange(e.target.value)}
          placeholder="https://api.example.com/v1"
          className="input-field w-full"
        />
        <p className="mt-1 text-xs text-text-secondary">
          OpenAI-compatible /v1 root. groq is a deprecated alias of this provider with the Groq URL.
        </p>
      </div>
      <div>
        <label
          htmlFor={`openai-model-${index}`}
          className="mb-1 block text-xs font-medium text-text-secondary"
        >
          Model
          <span className="ml-1 text-red-400">*</span>
        </label>
        <input
          id={`openai-model-${index}`}
          type="text"
          autoComplete="off"
          list={`openai-models-${index}`}
          value={entry.model}
          onChange={(e) => onModelChange(e.target.value)}
          placeholder="provider model id"
          className="input-field w-full"
        />
        <datalist id={`openai-models-${index}`}>
          {OPENAI_COMPATIBLE_MODEL_SUGGESTIONS.map((model) => (
            <option key={model} value={model} />
          ))}
        </datalist>
      </div>
      <p className="text-xs text-text-secondary">The API key goes in the field below.</p>
    </div>
  );
}
