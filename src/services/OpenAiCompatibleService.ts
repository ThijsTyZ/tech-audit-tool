import OpenAI from 'openai';

import { defaultEffort, getEffortSettings } from './aiEffort';
import { delay, getRetryDelayMs, maxRateLimitRetries } from './aiRetry';
import { type AiEffort, type AiService } from './AiService';

const defaultCompatibleModel = 'openai/gpt-4o';

export class OpenAiCompatibleService implements AiService {
  private readonly client: OpenAI;
  private model: string;
  private effort: AiEffort = defaultEffort;

  public constructor(apiKey: string, baseUrl: string) {
    this.client = new OpenAI({
      apiKey,
      baseURL: baseUrl,
    });
    this.model = process.env['OPENAI_COMPATIBLE_MODEL'] ?? defaultCompatibleModel;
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
    return [this.model];
  }

  public async generate(prompt: string, systemPrompt?: string): Promise<string> {
    const { maxTokens } = getEffortSettings(this.effort);

    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const response = await this.client.chat.completions.create({
          model: this.model,
          // Compatible endpoints (Mistral, LM Studio, vLLM, ...) implement the classic
          // `max_tokens` field; the newer `max_completion_tokens` is OpenAI-specific.
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: systemPrompt ?? 'You are a helpful assistant.' },
            { role: 'user', content: prompt },
          ],
        });

        return response.choices[0]?.message.content ?? '';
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
