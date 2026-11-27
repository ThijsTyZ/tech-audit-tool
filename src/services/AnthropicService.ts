import Anthropic from '@anthropic-ai/sdk';

import { defaultEffort, getEffortSettings, getOutputTokenLimit } from './aiEffort';
import {
  anthropicDefaultFamily,
  anthropicDefaultModel,
  anthropicStaticModels,
  getAnthropicThinkingSupport,
} from './aiModels';
import { delay, getRetryDelayMs, maxRateLimitRetries } from './aiRetry';
import {
  type AiEffort,
  type AiGeneration,
  type AiGenerationOptions,
  type AiService,
} from './AiService';
import { optionalUsage, usageFromAnthropicMessage } from './aiUsage';
import { AnthropicBatchQueue, type AnthropicBatchQueueOptions } from './anthropicBatchQueue';

type ThinkingMode = 'adaptive' | 'enabled' | 'disabled';

/** The API reports that the requested model does not exist (or is not available to the key). */
function isModelNotFound(error: unknown): boolean {
  const caughtError = error as { message?: string; status?: number };
  return caughtError.status === 404 || (caughtError.message ?? '').includes('not_found_error');
}

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The system prompt with the shared context in front, both as cache breakpoints: the shared
 * context is reused by every aspect, and the shared context plus an aspect's own system prompt
 * by that aspect's later calls (such as further chunks).
 */
function buildCachedSystem(
  sharedContext: string,
  systemPrompt: string | undefined,
): ReadonlyArray<Anthropic.TextBlockParam> {
  const cacheControl: Anthropic.CacheControlEphemeral = { type: 'ephemeral' };
  const blocks: Array<Anthropic.TextBlockParam> = [
    { type: 'text', text: sharedContext, cache_control: cacheControl },
  ];
  if (systemPrompt !== undefined && systemPrompt !== '') {
    blocks.push({ type: 'text', text: systemPrompt, cache_control: cacheControl });
  }
  return blocks;
}

/** A 400 caused by the structured-output format (an older model, or an unsupported schema). */
function isStructuredOutputRejection(errorMessage: string): boolean {
  return /output_config\.format|json_schema|structured output|schema/i.test(errorMessage);
}

export class AnthropicService implements AiService {
  private readonly client: Anthropic;
  private model: string | undefined;
  private effort: AiEffort = defaultEffort;
  /** The model that stands in for an unavailable built-in default, once found. */
  private defaultReplacement: string | undefined;
  /** The in-flight lookup of that replacement, shared by concurrent calls. */
  private defaultReplacementLookup: Promise<string | undefined> | undefined;
  /** Set once batch mode is on: requests then go through the Message Batches API. */
  private batchQueue: AnthropicBatchQueue | undefined;

  public constructor(
    apiKey: string,
    private readonly batchQueueOptions: AnthropicBatchQueueOptions = {},
  ) {
    this.client = new Anthropic({
      apiKey,
    });
  }

  /**
   * Sends later calls through the Message Batches API: half price, but each call waits until
   * its batch has ended (usually within an hour, at most 24 hours).
   */
  public enableBatchMode(): void {
    this.batchQueue ??= new AnthropicBatchQueue(this.client, this.batchQueueOptions);
  }

  /** Stops polling and cancels batches that have not ended; a no-op without batch mode. */
  public async shutdown(): Promise<void> {
    await this.batchQueue?.close();
  }

  /**
   * Identifies the provider, model and effort for result caching. The built-in default is
   * marked as such: it may be answered by a replacement model, so its results must not be
   * shared with a run that explicitly pins the same model id (which never falls back).
   */
  public describeConfiguration(): string {
    const model = this.configuredModel() ?? `default(${anthropicDefaultModel})`;
    return `anthropic:${model}:${this.effort}`;
  }

  public setModel(model: string): void {
    this.model = model;
  }

  public setEffort(effort: AiEffort): void {
    this.effort = effort;
  }

  public async getAvailableModels(): Promise<ReadonlyArray<string>> {
    try {
      return await this.listModels('claude');
    } catch (error) {
      console.warn(
        'Failed to fetch dynamic models from Anthropic, falling back to static list.',
        error,
      );
      return anthropicStaticModels;
    }
  }

  public async generate(prompt: string, systemPrompt?: string): Promise<string> {
    const { text } = await this.generateWithUsage(prompt, systemPrompt);
    return text;
  }

  /**
   * Generates with the configured model. An explicitly configured model (`setModel`,
   * `ANTHROPIC_MODEL`) is never swapped for another one: if it does not exist the call fails.
   * Only the built-in default falls back, and only when the API says the model is not found,
   * to the newest model of the same family; that switch is logged and the answering model is
   * recorded in the usage. Any other error, such as a 400 for a prompt that is too long, is
   * thrown as is: sending the same request to another model would fail the same way. Once a
   * replacement is found it is used directly for the rest of the service's lifetime.
   */
  public async generateWithUsage(
    prompt: string,
    systemPrompt?: string,
    options: AiGenerationOptions = {},
  ): Promise<AiGeneration> {
    const configuredModel = this.configuredModel();
    if (configuredModel !== undefined) {
      try {
        return await this.tryModelWithRetries(configuredModel, prompt, systemPrompt, options);
      } catch (error: unknown) {
        if (!isModelNotFound(error)) throw error;
        throw new Error(
          `Anthropic model "${configuredModel}" is not available: ${errorMessageOf(error)}. ` +
            `Configure a current model id (--model or ANTHROPIC_MODEL), e.g. ${anthropicDefaultModel}.`,
          { cause: error },
        );
      }
    }

    if (this.defaultReplacement !== undefined) {
      return this.tryModelWithRetries(this.defaultReplacement, prompt, systemPrompt, options);
    }

    try {
      return await this.tryModelWithRetries(anthropicDefaultModel, prompt, systemPrompt, options);
    } catch (error: unknown) {
      if (!isModelNotFound(error)) throw error;
      this.defaultReplacementLookup ??= this.findReplacementForDefault();
      const replacement = await this.defaultReplacementLookup;
      if (replacement === undefined) {
        // Let a later call look again, e.g. after a transient models.list() failure.
        this.defaultReplacementLookup = undefined;
        throw new Error(
          `The default Anthropic model "${anthropicDefaultModel}" is not available and no other ` +
            `${anthropicDefaultFamily} model was found. Configure a model with --model or ANTHROPIC_MODEL.`,
          { cause: error },
        );
      }
      this.adoptDefaultReplacement(replacement);
      return this.tryModelWithRetries(replacement, prompt, systemPrompt, options);
    }
  }

  private configuredModel(): string | undefined {
    const environmentModel = process.env['ANTHROPIC_MODEL']?.trim();
    return this.model ?? (environmentModel === '' ? undefined : environmentModel);
  }

  /** Model ids starting with `prefix`, newest first. */
  private async listModels(prefix: string): Promise<ReadonlyArray<string>> {
    const response = await this.client.models.list();
    return response.data
      .filter((model) => model.id.toLowerCase().startsWith(prefix))
      .toSorted((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
      .map((model) => model.id);
  }

  /** Remembers the replacement for later calls; warns once, however many calls found it. */
  private adoptDefaultReplacement(replacement: string): void {
    if (this.defaultReplacement === replacement) return;
    this.defaultReplacement = replacement;
    console.warn(
      `The default Anthropic model "${anthropicDefaultModel}" is not available; using "${replacement}" instead.`,
    );
  }

  private async findReplacementForDefault(): Promise<string | undefined> {
    try {
      const models = await this.listModels(anthropicDefaultFamily);
      return models.find((model) => model !== anthropicDefaultModel);
    } catch {
      return undefined;
    }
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
      thinkingMode = getAnthropicThinkingSupport(model) === 'adaptive' ? 'adaptive' : 'enabled';
    }

    for (let attempt = 0; attempt <= maxRateLimitRetries; attempt++) {
      try {
        const createParams: Record<string, unknown> = {
          model,
          max_tokens: maxTokens,
          messages: [{ role: 'user', content: prompt }],
        };
        if (options.sharedContext !== undefined) {
          createParams['system'] = buildCachedSystem(options.sharedContext, systemPrompt);
        } else if (systemPrompt) {
          createParams['system'] = systemPrompt;
        }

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

        const params = createParams as unknown as Anthropic.MessageCreateParamsNonStreaming;
        const isBatch = this.batchQueue !== undefined;
        const message =
          this.batchQueue === undefined
            ? ((await this.client.messages.create(params)) as Anthropic.Message)
            : await this.batchQueue.submit(params);

        const textContent = message.content.find((block) => block.type === 'text');
        const usage = usageFromAnthropicMessage(message);
        return {
          text: textContent ? textContent.text : '',
          ...optionalUsage(usage === undefined || !isBatch ? usage : { ...usage, isBatch }),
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
