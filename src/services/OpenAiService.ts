import OpenAI from 'openai';

import { defaultEffort, getEffortSettings } from './aiEffort';
import { delay, getRetryDelayMs, maxRateLimitRetries } from './aiRetry';
import { type AiEffort, type AiGeneration, type AiService } from './AiService';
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

  public async generateWithUsage(prompt: string, systemPrompt?: string): Promise<AiGeneration> {
    const { maxTokens, reasoningEffort } = getEffortSettings(this.effort);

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
        });

        return {
          text: response.choices[0]?.message.content ?? '',
          ...optionalUsage(usageFromChatCompletion(response)),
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

        console.error('Error calling OpenAI API:', caughtError.message);
        throw new Error('Failed to generate AI response');
      }
    }

    throw new Error('Failed to generate AI response after rate limit retries');
  }
}
