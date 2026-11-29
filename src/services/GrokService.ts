import OpenAI from 'openai';

import { defaultEffort, getEffortSettings } from './aiEffort';
import { delay, getRetryDelayMs, maxRateLimitRetries } from './aiRetry';
import {
  type AiEffort,
  type AiGeneration,
  type AiGenerationOptions,
  type AiService,
} from './AiService';
import { optionalUsage, usageFromResponse } from './aiUsage';
import { composeSystemPrompt } from './sharedContext';

const xAiBaseUrl = 'https://api.x.ai/v1';

const staticGrokModels: ReadonlyArray<string> = ['grok-4.7', 'grok-4.6', 'grok-4.3'];

function isGrokTextModel(modelId: string): boolean {
  const normalized = modelId.toLowerCase();
  if (!normalized.startsWith('grok-')) {
    return false;
  }
  if (normalized.includes('imagine') || normalized.includes('voice')) {
    return false;
  }
  return true;
}

function isGrokReasoningCapable(model: string): boolean {
  const normalized = model.toLowerCase();
  return isGrokTextModel(normalized) && !normalized.includes('non-reasoning');
}

export class GrokService implements AiService {
  private readonly client: OpenAI;
  private model: string;
  private effort: AiEffort = defaultEffort;

  public constructor(apiKey: string) {
    this.client = new OpenAI({
      apiKey,
      baseURL: xAiBaseUrl,
    });
    this.model = process.env['XAI_MODEL'] ?? 'grok-4.7';
  }

  public describeConfiguration(): string {
    return `grok:${this.model}:${this.effort}`;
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
        .filter((model) => isGrokTextModel(model.id))
        .toSorted((a, b) => b.created - a.created)
        .map((model) => model.id);
    } catch (error) {
      console.warn('Failed to fetch dynamic models from xAI, falling back to static list.', error);
      return staticGrokModels;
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
    const { maxTokens, reasoningEffort } = getEffortSettings(this.effort);
    const input: Array<{ role: 'system' | 'user'; content: string }> = [
      { role: 'system', content: composeSystemPrompt(systemPrompt, options.sharedContext) },
      { role: 'user', content: prompt },
    ];

    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const response = await this.client.responses.create({
          model: this.model,
          max_output_tokens: maxTokens,
          input,
          ...(isGrokReasoningCapable(this.model) ? { reasoning: { effort: reasoningEffort } } : {}),
        });

        return {
          text: typeof response.output_text === 'string' ? response.output_text : '',
          ...optionalUsage(usageFromResponse(response)),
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

        console.error('Error calling xAI API:', caughtError.message);
        throw new Error('Failed to generate AI response');
      }
    }

    throw new Error('Failed to generate AI response after rate limit retries');
  }
}
