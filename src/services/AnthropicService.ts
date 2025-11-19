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
    try {
      const message = await this.client.messages.create({
        model: 'claude-3-5-sonnet-20241022',
        max_tokens: 4096,
        system: systemPrompt,
        messages: [
          { role: 'user', content: prompt }
        ],
      });

      // Helper to extract text from ContentBlock
      const textContent = message.content.find(block => block.type === 'text');
      return textContent ? textContent.text : '';
    } catch (error) {
      console.error('Error calling Anthropic API:', error);
      throw new Error('Failed to generate AI response');
    }
  }
}
