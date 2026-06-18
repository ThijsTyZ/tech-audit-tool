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

export function getEffortSettings(effort: AiEffort): EffortSettings {
  return effortSettingsByLevel[effort];
}
