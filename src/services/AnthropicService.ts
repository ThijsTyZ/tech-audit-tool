import Anthropic from '@anthropic-ai/sdk';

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

export class AnthropicService implements AiService {
  private readonly client: Anthropic;
  private model: string | undefined;

  public constructor(apiKey: string) {
    this.client = new Anthropic({
      apiKey,
    });
  }

  public setModel(model: string): void {
    this.model = model;
  }

  public async getAvailableModels(): Promise<ReadonlyArray<string>> {
    try {
      const response = await this.client.models.list();
      return response.data
        .filter((model) => model.id.toLowerCase().startsWith('claude'))
        .toSorted((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .map((model) => model.id);
    } catch (error) {
      console.warn(
        'Failed to fetch dynamic models from Anthropic, falling back to static list.',
        error,
      );
      return [
        'claude-3-5-sonnet-20240620',
        'claude-3-opus-20240229',
        'claude-3-sonnet-20240229',
        'claude-3-haiku-20240307',
      ];
    }
  }

  public async generate(prompt: string, systemPrompt?: string): Promise<string> {
    const configuredModels: Array<string | undefined> = [
      this.model,
      process.env['ANTHROPIC_MODEL'],
      'claude-3-5-sonnet-20240620',
      'claude-3-haiku-20240307',
      'claude-3-opus-20240229',
    ];

    const modelsToTry: Array<string> = configuredModels.filter(Boolean) as Array<string>;

    // Remove duplicates
    const uniqueModels: Array<string> = [...new Set(modelsToTry)];

    let lastError: unknown;

    for (const model of uniqueModels) {
      for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
        try {
          const message = await this.client.messages.create({
            model,
            max_tokens: 4096,
            messages: [{ role: 'user', content: prompt }],
            ...(systemPrompt ? { system: systemPrompt } : {}),
          });

          // Helper to extract text from ContentBlock
          const textContent = message.content.find((block) => block.type === 'text');
          return textContent ? textContent.text : '';
        } catch (error: unknown) {
          const caughtError = error as { message?: string; status?: number; headers?: Headers };
          console.error(`Failed with model ${model}: ${caughtError.message ?? 'Unknown error'}`);
          lastError = error;

          if (caughtError.status === 429 && attempt < maxRateLimitRetries) {
            const retryDelay = getRetryDelayMs(caughtError.headers ?? new Headers(), attempt);
            console.warn(
              `Rate limited (429). Retrying in ${Math.round(retryDelay / 1000)}s (attempt ${(attempt + 1).toString()}/${maxRateLimitRetries.toString()})...`,
            );
            await delay(retryDelay);
            continue;
          }

          // Only retry on 404 (Model Not Found) or 400 (Bad Request - sometimes invalid model)
          // For 401 (Unauthorized) or persistent 429, we should stop.
          if (caughtError.status !== 404 && caughtError.status !== 400) {
            throw error;
          }
          console.log('Trying fallback model...');
          break;
        }
      }
    }

    const error = lastError as { message?: string };
    throw new Error(`All models failed. Last error: ${error.message ?? 'Unknown error'}`);
  }
}
