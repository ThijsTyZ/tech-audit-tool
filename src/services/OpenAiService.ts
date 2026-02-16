import OpenAI from 'openai';

import { type AiService } from './AiService';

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
      const caughtError = error as { message?: string };
      console.error('Error calling OpenAI API:', caughtError.message);
      throw new Error('Failed to generate AI response');
    }
  }
}
