import OpenAI from 'openai';
import { type AiService } from './AiService';

export class OpenAiService implements AiService {
  private readonly client: OpenAI;

  public constructor(apiKey: string) {
    this.client = new OpenAI({
      apiKey: apiKey,
    });
  }

  public async generate(prompt: string, systemPrompt?: string): Promise<string> {
    try {
      const model = process.env['OPENAI_MODEL'] || 'gpt-4o';
      console.log(`Using OpenAI model: ${model}`);

      const response = await this.client.chat.completions.create({
        model: model,
        messages: [
          { role: 'system', content: systemPrompt || 'You are a helpful assistant.' },
          { role: 'user', content: prompt },
        ],
      });

      return response.choices[0]?.message.content || '';
    } catch (error: unknown) {
      const caughtError = error as { message?: string };
      console.error('Error calling OpenAI API:', caughtError.message);
      throw new Error('Failed to generate AI response');
    }
  }
}
