import Anthropic from '@anthropic-ai/sdk';

import { defaultEffort, getEffortSettings, getOutputTokenLimit } from './aiEffort';
import { delay, getRetryDelayMs, maxRateLimitRetries } from './aiRetry';
import {
  type AiEffort,
  type AiGeneration,
  type AiGenerationOptions,
  type AiService,
} from './AiService';
import { optionalUsage, usageFromAnthropicMessage } from './aiUsage';

type ThinkingMode = 'adaptive' | 'enabled' | 'disabled';

/** A 400 caused by the structured-output format (an older model, or an unsupported schema). */
function isStructuredOutputRejection(errorMessage: string): boolean {
  return /output_config\.format|json_schema|structured output|schema/i.test(errorMessage);
}

export class AnthropicService implements AiService {
  private readonly client: Anthropic;
  private model: string | undefined;
  private effort: AiEffort = defaultEffort;

  public constructor(apiKey: string) {
    this.client = new Anthropic({
      apiKey,
    });
  }

  public describeConfiguration(): string {
    return `anthropic:${this.model ?? process.env['ANTHROPIC_MODEL'] ?? 'default'}:${this.effort}`;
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
      return [
        'claude-sonnet-5',
        'claude-3-7-sonnet-latest',
        'claude-3-5-sonnet-latest',
        'claude-3-5-haiku-latest',
      ];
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
    // Fall back to the floating model-family aliases (not dated snapshots) so
    // this list doesn't silently go stale as older dated snapshots reach
    // end-of-life and start 404ing.
    const configuredModels: Array<string | undefined> = [
      this.model,
      process.env['ANTHROPIC_MODEL'],
      'claude-sonnet-5',
      'claude-3-7-sonnet-latest',
      'claude-3-5-sonnet-latest',
      'claude-3-5-haiku-latest',
      'claude-opus-5',
    ];

    const uniqueModels: Array<string> = [
      ...new Set(configuredModels.filter(Boolean) as Array<string>),
    ];

    let lastError: unknown;

    for (const model of uniqueModels) {
      try {
        return await this.tryModelWithRetries(model, prompt, systemPrompt, options);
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

  private isAdaptiveThinkingModel(model: string): boolean {
    const lower = model.toLowerCase();
    return (
      lower.includes('claude-5') ||
      lower.includes('claude-sonnet-5') ||
      lower.includes('claude-opus-5') ||
      lower.includes('claude-haiku-5') ||
      lower.includes('claude-4-7') ||
      lower.includes('claude-opus-4-7')
    );
  }

  private async tryModelWithRetries(
    model: string,
    prompt: string,
    systemPrompt: string | undefined,
    options: AiGenerationOptions,
  ): Promise<AiGeneration> {
    const { thinkingBudgetTokens } = getEffortSettings(this.effort);
    const maxTokens = getOutputTokenLimit(this.effort, options.outputTokenFactor);
    // Native structured output; dropped for models that reject it (validation still applies).
    let shouldUseStructuredOutput = options.responseFormat !== undefined;
    let thinkingMode: ThinkingMode = 'disabled';
    if (thinkingBudgetTokens !== undefined) {
      thinkingMode = this.isAdaptiveThinkingModel(model) ? 'adaptive' : 'enabled';
    }

    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const createParams: Record<string, unknown> = {
          model,
          max_tokens: maxTokens,
          messages: [{ role: 'user', content: prompt }],
          ...(systemPrompt ? { system: systemPrompt } : {}),
        };

        const outputConfig: Record<string, unknown> = {};
        if (thinkingMode === 'adaptive') {
          createParams['thinking'] = { type: 'adaptive' };
          outputConfig['effort'] = this.effort;
        } else if (thinkingMode === 'enabled' && thinkingBudgetTokens !== undefined) {
          createParams['thinking'] = { type: 'enabled', budget_tokens: thinkingBudgetTokens };
        }
        if (shouldUseStructuredOutput && options.responseFormat !== undefined) {
          outputConfig['format'] = {
            type: 'json_schema',
            schema: options.responseFormat.jsonSchema,
          };
        }
        if (Object.keys(outputConfig).length > 0) {
          createParams['output_config'] = outputConfig;
        }

        const message = (await this.client.messages.create(
          createParams as unknown as Anthropic.MessageCreateParamsNonStreaming,
        )) as Anthropic.Message;

        const textContent = message.content.find((block) => block.type === 'text');
        return {
          text: textContent ? textContent.text : '',
          ...optionalUsage(usageFromAnthropicMessage(message)),
          isTruncated: message.stop_reason === 'max_tokens',
        };
      } catch (error: unknown) {
        const caughtError = error as { message?: string; status?: number; headers?: Headers };
        const errorMessage = caughtError.message ?? '';

        // Check if 400 is due to thinking mode incompatibility and adapt immediately
        if (caughtError.status === 400) {
          // Checked first: a rejected output format also mentions `output_config`.
          if (shouldUseStructuredOutput && isStructuredOutputRejection(errorMessage)) {
            shouldUseStructuredOutput = false;
            // Format negotiation must not use up a rate-limit retry; this happens at most once.
            attempt -= 1;
            continue;
          }

          if (
            thinkingMode !== 'adaptive' &&
            (errorMessage.includes('thinking.type.adaptive') ||
              errorMessage.includes('output_config.effort'))
          ) {
            thinkingMode = 'adaptive';
            continue;
          }

          if (
            thinkingMode !== 'enabled' &&
            thinkingBudgetTokens !== undefined &&
            (errorMessage.includes('thinking.type.enabled') ||
              errorMessage.includes('budget_tokens'))
          ) {
            thinkingMode = 'enabled';
            continue;
          }

          if (
            thinkingMode !== 'disabled' &&
            (errorMessage.includes('thinking') || errorMessage.includes('output_config'))
          ) {
            thinkingMode = 'disabled';
            continue;
          }
        }

        console.error(`Failed with model ${model}: ${errorMessage || 'Unknown error'}`);

        if (caughtError.status === 429 && attempt < maxRateLimitRetries) {
          const retryDelay = getRetryDelayMs(caughtError.headers ?? new Headers(), attempt);
          console.warn(
            `Rate limited (429). Retrying in ${Math.round(retryDelay / 1000).toString()}s (attempt ${(attempt + 1).toString()}/${maxRateLimitRetries.toString()})...`,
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
