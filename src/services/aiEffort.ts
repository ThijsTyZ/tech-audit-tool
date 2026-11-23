import { type AiEffort } from './AiService';

export interface EffortSettings {
  readonly maxTokens: number;
  // Anthropic extended thinking budget in tokens. Undefined when thinking is disabled.
  readonly thinkingBudgetTokens: number | undefined;
  // OpenAI reasoning effort value passed through directly.
  readonly reasoningEffort: AiEffort;
}

// Maps an effort level to concrete output-token and reasoning budgets shared by
// all providers. Higher effort means longer answers and deeper reasoning.
const effortSettingsByLevel: Readonly<Record<AiEffort, EffortSettings>> = {
  low: { maxTokens: 4096, thinkingBudgetTokens: undefined, reasoningEffort: 'low' },
  medium: { maxTokens: 8192, thinkingBudgetTokens: 4096, reasoningEffort: 'medium' },
  high: { maxTokens: 16_384, thinkingBudgetTokens: 10_000, reasoningEffort: 'high' },
};

export const defaultEffort: AiEffort = 'low';

/**
 * The largest output-token limit a retry asks for. The Anthropic SDK refuses non-streaming
 * requests whose `max_tokens` could take longer than ten minutes (about 21,000 tokens).
 */
export const maxRetryOutputTokens = 20_000;

export function getEffortSettings(effort: AiEffort): EffortSettings {
  return effortSettingsByLevel[effort];
}

/**
 * The output-token limit for one call: the effort's limit, multiplied by `outputTokenFactor`
 * for a retry and then capped at `maxRetryOutputTokens` (never below the effort's own limit).
 */
export function getOutputTokenLimit(effort: AiEffort, outputTokenFactor = 1): number {
  const { maxTokens } = getEffortSettings(effort);
  if (outputTokenFactor <= 1) return maxTokens;
  return Math.max(
    maxTokens,
    Math.min(Math.round(maxTokens * outputTokenFactor), maxRetryOutputTokens),
  );
}
