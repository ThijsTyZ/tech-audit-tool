import { GoogleGenAI } from '@google/genai';

import { defaultEffort, getEffortSettings } from './aiEffort';
import { delay, getRetryDelayMs, maxRateLimitRetries } from './aiRetry';
import {
  type AiEffort,
  type AiGeneration,
  type AiGenerationOptions,
  type AiService,
} from './AiService';
import { optionalUsage, usageFromGemini } from './aiUsage';
import { composeSystemPrompt } from './sharedContext';

const staticGeminiModels: ReadonlyArray<string> = ['gemini-2.5-pro', 'gemini-2.5-flash'];

export class GeminiService implements AiService {
  private readonly client: GoogleGenAI;
  private model: string;
  private effort: AiEffort = defaultEffort;

  public constructor(apiKey: string) {
    this.client = new GoogleGenAI({ apiKey });
    this.model = process.env['GEMINI_MODEL'] ?? 'gemini-2.5-flash';
  }

  public describeConfiguration(): string {
    return `gemini:${this.model}:${this.effort}`;
  }

  public setModel(model: string): void {
    this.model = model;
  }

  public setEffort(effort: AiEffort): void {
    this.effort = effort;
  }

  public getAvailableModels(): Promise<ReadonlyArray<string>> {
    if (staticGeminiModels.includes(this.model)) {
      return Promise.resolve(staticGeminiModels);
    }
    return Promise.resolve([this.model, ...staticGeminiModels]);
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
    const { maxTokens } = getEffortSettings(this.effort);

    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const response = await this.client.models.generateContent({
          model: this.model,
          contents: prompt,
          config: {
            systemInstruction: composeSystemPrompt(systemPrompt, options.sharedContext),
            maxOutputTokens: maxTokens,
          },
        });
        return {
          text: response.text ?? '',
          ...optionalUsage(usageFromGemini(response, this.model)),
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

        console.error('Error calling Gemini API:', caughtError.message);
        throw new Error('Failed to generate AI response');
      }
    }

    throw new Error('Failed to generate AI response after rate limit retries');
  }
}
