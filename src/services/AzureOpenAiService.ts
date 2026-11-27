import OpenAI from 'openai';

import { defaultEffort, getOutputTokenLimit } from './aiEffort';
import { firstNonBlank } from './aiProviderCredentials';
import { delay, getRetryDelayMs, maxRateLimitRetries } from './aiRetry';
import {
  type AiEffort,
  type AiGeneration,
  type AiGenerationOptions,
  type AiService,
} from './AiService';
import { optionalUsage, usageFromChatCompletion } from './aiUsage';
import { composeSystemPrompt } from './sharedContext';

const defaultAzureDeployment = 'gpt-4o';

export class AzureOpenAiService implements AiService {
  private readonly client: OpenAI;
  private model: string;
  private effort: AiEffort = defaultEffort;

  public constructor(
    apiKey: string,
    private readonly endpoint: string,
  ) {
    this.client = new OpenAI({
      apiKey,
      baseURL: endpoint,
    });
    this.model = firstNonBlank(process.env['AZURE_OPENAI_DEPLOYMENT']) ?? defaultAzureDeployment;
  }

  public describeConfiguration(): string {
    // Deployment names are local to an Azure resource, so the endpoint is part of the identity.
    return `azure-openai(${this.endpoint}):${this.model}:${this.effort}`;
  }

  public setModel(model: string): void {
    this.model = model;
  }

  public setEffort(effort: AiEffort): void {
    this.effort = effort;
  }

  public getAvailableModels(): Promise<ReadonlyArray<string>> {
    // Azure's `/models` endpoint lists base model IDs, not the resource's deployment names, and
    // chat requests must target a deployment. Only the configured deployment is a valid choice.
    return Promise.resolve([this.model]);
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
    const maxTokens = getOutputTokenLimit(this.effort, options.outputTokenFactor);

    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const response = await this.client.chat.completions.create({
          model: this.model,
          max_completion_tokens: maxTokens,
          messages: [
            { role: 'system', content: composeSystemPrompt(systemPrompt, options.sharedContext) },
            { role: 'user', content: prompt },
          ],
        });

        const choice = response.choices[0];
        return {
          text: choice?.message.content ?? '',
          ...optionalUsage(usageFromChatCompletion(response)),
          isTruncated: choice?.finish_reason === 'length',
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

        console.error('Error calling Azure OpenAI API:', caughtError.message);
        throw new Error('Failed to generate AI response');
      }
    }

    throw new Error('Failed to generate AI response after rate limit retries');
  }
}
