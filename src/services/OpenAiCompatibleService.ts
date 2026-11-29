import OpenAI from 'openai';

import { defaultEffort, getOutputTokenLimit } from './aiEffort';
import { openRouterDefaultModel } from './aiModels';
import { firstNonBlank } from './aiProviderCredentials';
import { delay, getRetryDelayMs, maxRateLimitRetries } from './aiRetry';
import {
  type AiEffort,
  type AiGeneration,
  type AiGenerationOptions,
  type AiService,
} from './AiService';
import { optionalUsage, usageFromChatCompletion } from './aiUsage';
import { composeSystemPrompt } from './sharedContext';

/**
 * Model ids are provider-specific, so a default is only safe when the endpoint is known.
 * For any other endpoint the model must come from OPENAI_COMPATIBLE_MODEL or interactive selection.
 */
function getDefaultModelForBaseUrl(baseUrl: string): string | undefined {
  try {
    return new URL(baseUrl).hostname === 'openrouter.ai' ? openRouterDefaultModel : undefined;
  } catch {
    return undefined;
  }
}

export class OpenAiCompatibleService implements AiService {
  private readonly client: OpenAI;
  private model: string | undefined;
  private effort: AiEffort = defaultEffort;

  public constructor(
    apiKey: string,
    private readonly baseUrl: string,
  ) {
    this.client = new OpenAI({
      apiKey,
      baseURL: baseUrl,
    });
    this.model =
      firstNonBlank(process.env['OPENAI_COMPATIBLE_MODEL']) ?? getDefaultModelForBaseUrl(baseUrl);
  }

  public describeConfiguration(): string {
    // Each server maps model ids to its own models, so the base URL is part of the identity.
    return `openai-compatible(${this.baseUrl}):${this.model ?? 'default'}:${this.effort}`;
  }

  public setModel(model: string): void {
    this.model = model;
  }

  public setEffort(effort: AiEffort): void {
    this.effort = effort;
  }

  public async getAvailableModels(): Promise<ReadonlyArray<string>> {
    try {
      const response = await this.client.models.list();
      const models = response.data
        .toSorted((a, b) => b.created - a.created)
        .map((model) => model.id);
      if (models.length > 0) {
        return models;
      }
    } catch (error) {
      console.warn(
        'Failed to fetch dynamic models from OpenAI-compatible endpoint, falling back to configured model.',
        error,
      );
    }
    return this.model === undefined ? [] : [this.model];
  }

  public async generate(prompt: string, systemPrompt?: string): Promise<string> {
    const { text } = await this.generateWithUsage(prompt, systemPrompt);
    return text;
  }

  public async generateWithUsage(
    prompt: string,
    systemPrompt?: string,
    options: AiGenerationOptions = {},
  ): Promise<AiGeneration> {
    const model = this.model;
    if (model === undefined) {
      throw new Error(
        'No model configured for the OpenAI-compatible endpoint. Set OPENAI_COMPATIBLE_MODEL (or the openai-compatible-model action input).',
      );
    }
    const maxTokens = getOutputTokenLimit(this.effort, options.outputTokenFactor);

    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const response = await this.client.chat.completions.create({
          model,
          // Compatible endpoints (Mistral, LM Studio, vLLM, ...) implement the classic
          // `max_tokens` field; the newer `max_completion_tokens` is OpenAI-specific.
          // eslint-disable-next-line @typescript-eslint/no-deprecated -- deprecated only on OpenAI itself
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: composeSystemPrompt(systemPrompt, options.sharedContext) },
            { role: 'user', content: prompt },
          ],
        });

        const choice = response.choices[0];
        return {
          text: choice?.message.content ?? '',
          ...optionalUsage(usageFromChatCompletion(response)),
          isTruncated: choice?.finish_reason === 'length',
        };
      } catch (error: unknown) {
        const caughtError = error as { message?: string; status?: number; headers?: Headers };

        if (caughtError.status === 429 && attempt < maxRateLimitRetries) {
          const retryDelay = getRetryDelayMs(caughtError.headers ?? new Headers(), attempt);
          console.warn(
            `Rate limited (429). Retrying in ${Math.round(retryDelay / 1000)}s (attempt ${(attempt + 1).toString()}/${maxRateLimitRetries.toString()})...`,
          );
          await delay(retryDelay);
          continue;
        }

        console.error('Error calling OpenAI-compatible API:', caughtError.message);
        throw new Error('Failed to generate AI response');
      }
    }

    throw new Error('Failed to generate AI response after rate limit retries');
  }
}
