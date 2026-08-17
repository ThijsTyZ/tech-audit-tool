import Anthropic from '@anthropic-ai/sdk';

import { defaultEffort, getEffortSettings } from './aiEffort';
import { delay, getRetryDelayMs, maxRateLimitRetries } from './aiRetry';
import { type AiEffort, type AiService } from './AiService';

export class AnthropicService implements AiService {
  private readonly client: Anthropic;
  private model: string | undefined;
  private effort: AiEffort = defaultEffort;

  public constructor(apiKey: string) {
    this.client = new Anthropic({
      apiKey,
    });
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
        .filter((model) => model.id.toLowerCase().startsWith('claude'))
        .toSorted((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
        .map((model) => model.id);
    } catch (error) {
      console.warn(
        'Failed to fetch dynamic models from Anthropic, falling back to static list.',
        error,
      );
      return ['claude-sonnet-5', 'claude-opus-5', 'claude-haiku-4-5-20251001'];
    }
  }

  public async generate(prompt: string, systemPrompt?: string): Promise<string> {
    // Fall back to the floating model-family aliases (not dated snapshots) so
    // this list doesn't silently go stale as older dated snapshots reach
    // end-of-life and start 404ing.
    const configuredModels: Array<string | undefined> = [
      this.model,
      process.env['ANTHROPIC_MODEL'],
      'claude-sonnet-5',
      'claude-haiku-4-5-20251001',
      'claude-opus-5',
    ];

    const uniqueModels: Array<string> = [
      ...new Set(configuredModels.filter(Boolean) as Array<string>),
    ];

    let lastError: unknown;

    for (const model of uniqueModels) {
      try {
        return await this.tryModelWithRetries(model, prompt, systemPrompt);
      } catch (error: unknown) {
        const caughtError = error as { message?: string; status?: number };
        lastError = error;

        // Only try fallback on 404 (Model Not Found) or 400 (Bad Request)
        if (caughtError.status !== 404 && caughtError.status !== 400) {
          throw error;
        }
        console.log('Trying fallback model...');
      }
    }

    const error = lastError as { message?: string };
    throw new Error(`All models failed. Last error: ${error.message ?? 'Unknown error'}`);
  }

  private async tryModelWithRetries(
    model: string,
    prompt: string,
    systemPrompt: string | undefined,
  ): Promise<string> {
    const { maxTokens, thinkingBudgetTokens } = getEffortSettings(this.effort);

    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const message = await this.client.messages.create({
          model,
          max_tokens: maxTokens,
          messages: [{ role: 'user', content: prompt }],
          ...(systemPrompt ? { system: systemPrompt } : {}),
          ...(thinkingBudgetTokens === undefined
            ? {}
            : { thinking: { type: 'enabled', budget_tokens: thinkingBudgetTokens } }),
        });

        const textContent = message.content.find((block) => block.type === 'text');
        return textContent ? textContent.text : '';
      } catch (error: unknown) {
        const caughtError = error as { message?: string; status?: number; headers?: Headers };
        console.error(`Failed with model ${model}: ${caughtError.message ?? 'Unknown error'}`);

        if (caughtError.status === 429 && attempt < maxRateLimitRetries) {
          const retryDelay = getRetryDelayMs(caughtError.headers ?? new Headers(), attempt);
          console.warn(
            `Rate limited (429). Retrying in ${Math.round(retryDelay / 1000)}s (attempt ${(attempt + 1).toString()}/${maxRateLimitRetries.toString()})...`,
          );
          await delay(retryDelay);
          continue;
        }

        throw error;
      }
    }

    throw new Error(`All retry attempts exhausted for model ${model}`);
  }
}
