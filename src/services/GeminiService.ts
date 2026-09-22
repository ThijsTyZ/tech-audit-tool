import { GoogleGenerativeAI } from '@google/generative-ai';

import { defaultEffort, getEffortSettings } from './aiEffort';
import { delay, getRetryDelayMs, maxRateLimitRetries } from './aiRetry';
import { type AiEffort, type AiService } from './AiService';

const staticGeminiModels: ReadonlyArray<string> = [
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.0-flash',
  'gemini-1.5-pro',
];

export class GeminiService implements AiService {
  private readonly client: GoogleGenerativeAI;
  private model: string;
  private effort: AiEffort = defaultEffort;

  public constructor(apiKey: string) {
    this.client = new GoogleGenerativeAI(apiKey);
    this.model = process.env['GEMINI_MODEL'] ?? 'gemini-2.5-flash';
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
    const { maxTokens } = getEffortSettings(this.effort);
    const generativeModel = this.client.getGenerativeModel({
      model: this.model,
      systemInstruction: systemPrompt ?? 'You are a helpful assistant.',
      generationConfig: {
        maxOutputTokens: maxTokens,
      },
    });

    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const result = await generativeModel.generateContent(prompt);
        const text = result.response.text();
        return text;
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
