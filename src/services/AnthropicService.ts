import Anthropic from '@anthropic-ai/sdk';
import { AIService } from './AIService';

export class AnthropicService implements AIService {
  private client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({
      apiKey: apiKey,
    });
  }

  async generate(prompt: string, systemPrompt?: string): Promise<string> {
    const modelsToTry = [
      process.env['ANTHROPIC_MODEL'],
      'claude-3-haiku-20240307',
      'claude-3-sonnet-20240229',
      'claude-2.1'
    ].filter((m): m is string => !!m); // Filter out undefined/null

    // Remove duplicates
    const uniqueModels = [...new Set(modelsToTry)];

    let lastError: unknown;

    for (const model of uniqueModels) {
      try {
        console.log(`Using Anthropic model: ${model}`);
        
        const message = await this.client.messages.create({
          model: model,
          max_tokens: 4096,
          messages: [
            { role: 'user', content: prompt }
          ],
          ...(systemPrompt ? { system: systemPrompt } : {}),
        });

        // Helper to extract text from ContentBlock
        const textContent = message.content.find(block => block.type === 'text');
        return textContent ? textContent.text : '';
      } catch (error: unknown) {
        const err = error as { message?: string; status?: number };
        console.error(`Failed with model ${model}: ${err.message || 'Unknown error'}`);
        lastError = error;
        
        // Only retry on 404 (Model Not Found) or 400 (Bad Request - sometimes invalid model)
        // For 401 (Unauthorized) or 429 (Rate Limit), we should stop.
        if (err.status !== 404 && err.status !== 400) {
           throw error;
        }
        console.log('Trying fallback model...');
      }
    }

    const err = lastError as { message?: string };
    throw new Error(`All models failed. Last error: ${err.message || 'Unknown error'}`);
  }
}
