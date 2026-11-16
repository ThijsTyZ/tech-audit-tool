export type AiEffort = 'low' | 'medium' | 'high';

export const aiEffortLevels: ReadonlyArray<AiEffort> = ['low', 'medium', 'high'];

/** Tokens one AI call used, as the provider reported them. */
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
}

/** An AI response together with the tokens it used, when the provider reports them. */
export interface AiGeneration {
  readonly text: string;
  readonly usage?: AiTokenUsage;
}

export interface AiService {
  generate: (prompt: string, systemPrompt?: string) => Promise<string>;
  /**
   * Like `generate`, but also returns the tokens the call used, for cost tracking and the
   * AI budget. Optional, so custom services keep working: their calls are counted, but
   * without tokens or cost.
   */
  generateWithUsage?: (prompt: string, systemPrompt?: string) => Promise<AiGeneration>;
  /**
   * Identifies the provider, model and effort this service currently uses, joined by colons;
   * self-hosted and resource-scoped providers include their endpoint, where model names are local.
   * The result cache keys AI aspect results on it, so switching model re-runs them. Optional,
   * so custom services keep working; without it the result cache falls back to the class
   * name, which does not notice a model switch.
   */
  describeConfiguration?: () => string;
  setModel: (model: string) => void;
  setEffort: (effort: AiEffort) => void;
  getAvailableModels: () => Promise<ReadonlyArray<string>>;
}
