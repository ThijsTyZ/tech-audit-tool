import OpenAI from 'openai';

import { type AiService } from './AiService';

const maxRateLimitRetries = 3;
const initialBackoffMs = 5000;

function getRetryDelayMs(headers: Headers, attempt: number): number {
  const retryAfter = headers.get('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (!Number.isNaN(seconds) && seconds > 0) {
      return seconds * 1000;
    }
  }
  return initialBackoffMs * 2 ** attempt;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class OpenAiService implements AiService {
  private readonly client: OpenAI;
  private model: string;

  public constructor(apiKey: string) {
    this.client = new OpenAI({
      apiKey,
    });
    this.model = process.env['OPENAI_MODEL'] ?? 'gpt-4o';
  }

  public setModel(model: string): void {
    this.model = model;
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
    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const response = await this.client.chat.completions.create({
          model: this.model,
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

        console.error('Error calling OpenAI API:', caughtError.message);
        throw new Error('Failed to generate AI response');
      }
    }

    throw new Error('Failed to generate AI response after rate limit retries');
  }
}
