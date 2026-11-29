export type AiEffort = 'low' | 'medium' | 'high';

export const aiEffortLevels: ReadonlyArray<AiEffort> = ['low', 'medium', 'high'];

/** Tokens one AI call used, as the provider reported them. */
/** Most `cause` links followed when looking for the non-retryable marker. */
const maxCauseDepth = 5;

/**
 * Whether an AI failure, or an error it was wrapped in as `cause`, says it must not be retried
 * (`isRetryable: false`): retrying would send the same prompts again while the first request may
 * still run and be billed, as with a batch the provider accepted.
 */
export function isNonRetryableAiFailure(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < maxCauseDepth && current instanceof Error; depth += 1) {
    if ((current as { readonly isRetryable?: unknown }).isRetryable === false) return true;
    current = current.cause;
  }
  return false;
}

export interface AiTokenUsage {
  /** The model that answered, which can differ from the requested one after a fallback. */
  readonly model: string;
  /** Input tokens billed at the full input price (cache reads and writes excluded). */
  readonly inputTokens: number;
  /** Output tokens, including reasoning or thinking tokens. */
  readonly outputTokens: number;
  /** Input tokens served from the provider's prompt cache. */
  readonly cacheReadInputTokens?: number;
  /** Input tokens written to the provider's prompt cache. */
  readonly cacheWriteInputTokens?: number;
  /** The model runs locally (e.g. Ollama), so its calls cost nothing. */
  readonly isLocalModel?: boolean;
  /** The call went through the provider's batch API, which bills it at half price. */
  readonly isBatch?: boolean;
}

/** An AI response together with the tokens it used, when the provider reports them. */
export interface AiGeneration {
  readonly text: string;
  readonly usage?: AiTokenUsage;
  /**
   * True when the provider stopped because the response hit its output-token limit, so the
   * text is cut off. Undefined when the provider does not report why it stopped.
   */
  readonly isTruncated?: boolean;
}

/** A JSON schema the response must follow, for providers with native structured output. */
export interface AiResponseFormat {
  /** A short identifier for the schema (letters, digits, `_` and `-`). */
  readonly name: string;
  /**
   * A JSON schema in the strict subset providers accept: every object lists all its properties
   * as required (optional ones are nullable) and sets `additionalProperties: false`.
   */
  readonly jsonSchema: Readonly<Record<string, unknown>>;
}

/** Per-call options for `generateWithUsage`. */
export interface AiGenerationOptions {
  /**
   * Constrains the response to this schema where the provider supports structured output.
   * Providers without it ignore the option; callers validate the response either way.
   */
  readonly responseFormat?: AiResponseFormat;
  /**
   * Multiplies the effort's output-token limit (capped by `maxRetryOutputTokens`), used to
   * retry a truncated response with more room.
   */
  readonly outputTokenFactor?: number;
  /**
   * Context that stays the same across the calls of a run (such as the project overview every
   * aspect gets), sent ahead of the system prompt so providers can serve it from their prompt
   * cache. Providers with explicit cache markers mark it; others rely on automatic prefix
   * caching, which needs it to come first.
   */
  readonly sharedContext?: string;
}

export interface AiService {
  generate: (prompt: string, systemPrompt?: string) => Promise<string>;
  /**
   * Like `generate`, but also returns the tokens the call used, for cost tracking and the
   * AI budget. Optional, so custom services keep working: their calls are counted, but
   * without tokens or cost.
   */
  generateWithUsage?: (
    prompt: string,
    systemPrompt?: string,
    options?: AiGenerationOptions,
  ) => Promise<AiGeneration>;
  /**
   * Identifies the provider, model and effort this service currently uses, joined by colons;
   * self-hosted and resource-scoped providers include their endpoint, where model names are local.
   * The result cache keys AI aspect results on it, so switching model re-runs them. Optional,
   * so custom services keep working; without it the result cache falls back to the class
   * name, which does not notice a model switch.
   */
  describeConfiguration?: () => string;
  /**
   * Sends later calls through the provider's batch API: half price, but answered
   * asynchronously, so only for non-interactive runs. Optional; providers without a batch API
   * leave it out and keep calling directly.
   */
  enableBatchMode?: () => void;
  /**
   * Ends the service's background work at the end of a run, such as polling batches that an
   * aspect which timed out still waits for. Optional; services without such work leave it out.
   */
  shutdown?: () => Promise<void>;
  setModel: (model: string) => void;
  setEffort: (effort: AiEffort) => void;
  getAvailableModels: () => Promise<ReadonlyArray<string>>;
}
