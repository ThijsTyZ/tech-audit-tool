import OpenAI from 'openai';

import { defaultEffort, getEffortSettings, getOutputTokenLimit } from './aiEffort';
import { delay, getRetryDelayMs, maxRateLimitRetries } from './aiRetry';
import {
  type AiEffort,
  type AiGeneration,
  type AiGenerationOptions,
  type AiService,
} from './AiService';
import { optionalUsage, usageFromChatCompletion } from './aiUsage';

// Reasoning effort is only accepted by reasoning-capable models (o-series, gpt-5).
function isReasoningModel(model: string): boolean {
  const normalized = model.toLowerCase();
  return (
    normalized.startsWith('o1') || normalized.startsWith('o3') || normalized.startsWith('gpt-5')
  );
}

export class OpenAiService implements AiService {
  private readonly client: OpenAI;
  private model: string;
  private effort: AiEffort = defaultEffort;

  public constructor(apiKey: string) {
    this.client = new OpenAI({
      apiKey,
    });
    this.model = process.env['OPENAI_MODEL'] ?? 'gpt-4o';
  }

  public describeConfiguration(): string {
    return `openai:${this.model}:${this.effort}`;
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
      return response.data
        .filter((model) => model.id.toLowerCase().startsWith('gpt'))
        .toSorted((a, b) => b.created - a.created)
        .map((model) => model.id);
    } catch (error) {
      console.warn(
        'Failed to fetch dynamic models from OpenAI, falling back to static list.',
        error,
      );
      return ['gpt-4o', 'gpt-4-turbo', 'gpt-4', 'gpt-3.5-turbo'];
    }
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
    const { reasoningEffort } = getEffortSettings(this.effort);
    const maxTokens = getOutputTokenLimit(this.effort, options.outputTokenFactor);
    // Native structured output; dropped for models that reject it (validation still applies).
    let shouldUseStructuredOutput = options.responseFormat !== undefined;

    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const response = await this.client.chat.completions.create({
          model: this.model,
          max_completion_tokens: maxTokens,
          messages: [
            { role: 'system', content: systemPrompt ?? 'You are a helpful assistant.' },
            { role: 'user', content: prompt },
          ],
          ...(isReasoningModel(this.model) ? { reasoning_effort: reasoningEffort } : {}),
          ...(shouldUseStructuredOutput && options.responseFormat !== undefined
            ? {
                response_format: {
                  type: 'json_schema' as const,
                  json_schema: {
                    name: options.responseFormat.name,
                    schema: options.responseFormat.jsonSchema,
                    strict: true,
                  },
                },
              }
            : {}),
        });

        const choice = response.choices[0];
        return {
          text: choice?.message.content ?? '',
          ...optionalUsage(usageFromChatCompletion(response)),
          isTruncated: choice?.finish_reason === 'length',
        };
      } catch (error: unknown) {
        const caughtError = error as { message?: string; status?: number; headers?: Headers };

        // An older model, or a schema outside the strict subset: retry without the format.
        if (
          caughtError.status === 400 &&
          shouldUseStructuredOutput &&
          /response_format|json_schema|schema/i.test(caughtError.message ?? '')
        ) {
          shouldUseStructuredOutput = false;
          // Format negotiation must not use up a rate-limit retry; this happens at most once.
          attempt -= 1;
          continue;
        }

        if (caughtError.status === 429 && attempt < maxRateLimitRetries) {
          const retryDelay = getRetryDelayMs(caughtError.headers ?? new Headers(), attempt);
          console.warn(
            `Rate limited (429). Retrying in ${Math.round(retryDelay / 1000)}s (attempt ${(attempt + 1).toString()}/${maxRateLimitRetries.toString()})...`,
          );
          await delay(retryDelay);
          continue;
        }

        console.error('Error calling OpenAI API:', caughtError.message);
        throw new Error('Failed to generate AI response');
      }
    }

    throw new Error('Failed to generate AI response after rate limit retries');
  }
}
