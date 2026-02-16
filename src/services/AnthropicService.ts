import Anthropic from '@anthropic-ai/sdk';

import { type AiService } from './AiService';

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

  public getAvailableModels(): Promise<ReadonlyArray<string>> {
    return Promise.resolve([
      'claude-3-5-sonnet-20240620',
      'claude-3-opus-20240229',
      'claude-3-sonnet-20240229',
      'claude-3-haiku-20240307',
    ]);
  }

  public async generate(prompt: string, systemPrompt?: string): Promise<string> {
    const modelsToTry = this.model
      ? [this.model]
      : ([
          process.env['ANTHROPIC_MODEL'],
          'claude-3-5-sonnet-20240620',
          'claude-3-haiku-20240307',
          'claude-3-opus-20240229',
        ].filter(Boolean) as Array<string>);

    // Remove duplicates
    const uniqueModels = [...new Set(modelsToTry)];

    let lastError: unknown;

    for (const model of uniqueModels) {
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
        const caughtError = error as { message?: string; status?: number };
        console.error(`Failed with model ${model}: ${caughtError.message ?? 'Unknown error'}`);
        lastError = error;

        // Only retry on 404 (Model Not Found) or 400 (Bad Request - sometimes invalid model)
        // For 401 (Unauthorized) or 429 (Rate Limit), we should stop.
        if (caughtError.status !== 404 && caughtError.status !== 400) {
          throw error;
        }
        console.log('Trying fallback model...');
      }
    }

    const error = lastError as { message?: string };
    throw new Error(`All models failed. Last error: ${error.message ?? 'Unknown error'}`);
  }
}
