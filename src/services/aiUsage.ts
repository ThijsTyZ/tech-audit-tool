import type Anthropic from '@anthropic-ai/sdk';
import { type GenerateContentResponse } from '@google/genai';
import type OpenAI from 'openai';

import { type AiTokenUsage } from './AiService';

/**
 * Usage of a Claude message. `input_tokens` already excludes cache reads and writes, and
 * `output_tokens` includes thinking. Gateways may leave `usage` out, so it is optional here.
 */
export function usageFromAnthropicMessage(
  message: Pick<Anthropic.Message, 'model'> & { readonly usage?: Anthropic.Usage },
): AiTokenUsage | undefined {
  const { usage } = message;
  if (usage === undefined) return undefined;
  return {
    model: message.model,
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
    cacheWriteInputTokens: usage.cache_creation_input_tokens ?? 0,
  };
}

/**
 * Usage of an OpenAI-style chat completion (OpenAI, Azure OpenAI, OpenAI-compatible
 * endpoints). `prompt_tokens` includes cached tokens, which are billed separately, so they
 * are split off; `completion_tokens` already includes reasoning tokens.
 */
export function usageFromChatCompletion(
  response: Pick<OpenAI.Chat.Completions.ChatCompletion, 'model' | 'usage'>,
): AiTokenUsage | undefined {
  const { usage } = response;
  if (usage === undefined) return undefined;
  const cachedTokens = usage.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    model: response.model,
    inputTokens: Math.max(0, usage.prompt_tokens - cachedTokens),
    outputTokens: usage.completion_tokens,
    cacheReadInputTokens: cachedTokens,
  };
}

/** Usage of an OpenAI-style Responses API call (xAI Grok); split like a chat completion. */
export function usageFromResponse(
  response: Pick<OpenAI.Responses.Response, 'model' | 'usage'>,
): AiTokenUsage | undefined {
  const { usage } = response;
  if (usage === undefined) return undefined;
  const cachedTokens = usage.input_tokens_details.cached_tokens;
  return {
    model: response.model,
    inputTokens: Math.max(0, usage.input_tokens - cachedTokens),
    outputTokens: usage.output_tokens,
    cacheReadInputTokens: cachedTokens,
  };
}

/**
 * Usage of a Gemini call. `promptTokenCount` includes cached content, and thinking tokens
 * are reported apart from the candidates but billed as output.
 */
export function usageFromGemini(
  response: Pick<GenerateContentResponse, 'modelVersion' | 'usageMetadata'>,
  requestedModel: string,
): AiTokenUsage | undefined {
  const metadata = response.usageMetadata;
  if (metadata === undefined) return undefined;
  const cachedTokens = metadata.cachedContentTokenCount ?? 0;
  return {
    model: response.modelVersion ?? requestedModel,
    inputTokens: Math.max(0, (metadata.promptTokenCount ?? 0) - cachedTokens),
    outputTokens: (metadata.candidatesTokenCount ?? 0) + (metadata.thoughtsTokenCount ?? 0),
    cacheReadInputTokens: cachedTokens,
  };
}

/** The usage field of a generation, left out when the provider reported no usage (it is optional, not nullable). */
export function optionalUsage(usage: AiTokenUsage | undefined): { readonly usage?: AiTokenUsage } {
  return usage === undefined ? {} : { usage };
}
