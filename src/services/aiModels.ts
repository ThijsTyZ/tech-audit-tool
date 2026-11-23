/**
 * Default models and model capabilities per provider, in one place. Update this file when a
 * provider ships a new model generation or retires one; the services read from here.
 *
 * Gemini, Grok and Ollama keep their defaults next to their service: their model lists are
 * not part of the fallback logic. Azure OpenAI uses deployment names, which the user chooses.
 */

/** Used when neither `--model`/the interactive selection nor `ANTHROPIC_MODEL` names one. */
export const anthropicDefaultModel = 'claude-sonnet-5-5';

/**
 * The family whose newest model replaces the default if the default is ever unavailable, so
 * the tool keeps working when the default is retired, without switching to another tier.
 */
export const anthropicDefaultFamily = 'claude-sonnet';

/** Offered in the interactive model picker when the models endpoint cannot be reached. */
export const anthropicStaticModels: ReadonlyArray<string> = [
  'claude-sonnet-5-5',
  'claude-opus-5-5',
  'claude-haiku-5-5',
  'claude-fable-5-2',
];

/** How a model takes extended thinking: adaptive (`effort`) or a fixed token budget. */
export type AnthropicThinkingSupport = 'adaptive' | 'budget';

/**
 * Thinking support per model family (matched as a prefix of the model id, after any provider
 * prefix such as `anthropic.`). A model that is not listed starts with budget thinking; the
 * service switches to adaptive or no thinking when the API rejects that.
 */
const anthropicThinkingByFamily: ReadonlyArray<{
  readonly family: string;
  readonly thinking: AnthropicThinkingSupport;
}> = [
  { family: 'claude-fable-5', thinking: 'adaptive' },
  { family: 'claude-mythos-5', thinking: 'adaptive' },
  { family: 'claude-opus-5', thinking: 'adaptive' },
  { family: 'claude-opus-4-8', thinking: 'adaptive' },
  { family: 'claude-opus-4-7', thinking: 'adaptive' },
  { family: 'claude-opus-4-6', thinking: 'adaptive' },
  { family: 'claude-sonnet-5', thinking: 'adaptive' },
  { family: 'claude-sonnet-4-6', thinking: 'adaptive' },
  { family: 'claude-haiku-5', thinking: 'adaptive' },
  { family: 'claude-haiku-4-5', thinking: 'budget' },
];

function withoutProviderPrefix(model: string): string {
  const lower = model.toLowerCase();
  const claudeIndex = lower.indexOf('claude-');
  return claudeIndex === -1 ? lower : lower.slice(claudeIndex);
}

export function getAnthropicThinkingSupport(model: string): AnthropicThinkingSupport {
  const id = withoutProviderPrefix(model);
  return (
    anthropicThinkingByFamily.find((entry) => id.startsWith(entry.family))?.thinking ?? 'budget'
  );
}

/** Used when neither `--model`/the interactive selection nor `OPENAI_MODEL` names one. */
export const openAiDefaultModel = 'gpt-5';

/** Offered in the interactive model picker when the models endpoint cannot be reached. */
export const openAiStaticModels: ReadonlyArray<string> = ['gpt-5', 'gpt-5-mini'];

/** Model families that accept `reasoning_effort` (matched as a prefix of the model id). */
const openAiReasoningFamilies: ReadonlyArray<string> = ['o1', 'o3', 'o4', 'gpt-5'];

export function isOpenAiReasoningModel(model: string): boolean {
  const id = model.toLowerCase();
  return openAiReasoningFamilies.some((family) => id.startsWith(family));
}

/** The OpenRouter model used when `OPENAI_COMPATIBLE_MODEL` is not set. */
export const openRouterDefaultModel = `openai/${openAiDefaultModel}`;
