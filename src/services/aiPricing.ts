import { type AiTokenUsage } from './AiService';
import { type AiModelPrice } from '../types';

/** A built-in price, which can switch to higher rates for long prompts. */
interface BuiltInModelPrice extends AiModelPrice {
  readonly longContext?: {
    /** Prompts with more input tokens than this are billed at the long-context rates. */
    readonly thresholdInputTokens: number;
    readonly inputPerMillionUsd: number;
    readonly outputPerMillionUsd: number;
  };
}

/** Cache reads cost a tenth of the input price unless a model says otherwise. */
const defaultCacheReadFactor = 0.1;
/** Cache writes (5-minute TTL) cost 1.25 times the input price. */
const defaultCacheWriteFactor = 1.25;
const tokensPerMillion = 1_000_000;
/** Batch API calls cost half of every token price, cache reads and writes included. */
const batchDiscountFactor = 0.5;

/**
 * Anthropic first-party API prices in USD per million tokens, as published in October 2026.
 * Other providers change prices too often and too differently to ship a table that stays
 * right: add them under `aiCost.pricing` in `.techauditrc.json`.
 */
const builtInPrices: Readonly<Record<string, BuiltInModelPrice>> = {
  'claude-fable-5-1': {
    inputPerMillionUsd: 10,
    outputPerMillionUsd: 50,
    cacheReadPerMillionUsd: 0.25,
  },
  'claude-mythos-5-1': {
    inputPerMillionUsd: 10,
    outputPerMillionUsd: 50,
    cacheReadPerMillionUsd: 0.25,
  },
  'claude-fable-5': { inputPerMillionUsd: 10, outputPerMillionUsd: 50, cacheReadPerMillionUsd: 1 },
  'claude-mythos-5': { inputPerMillionUsd: 10, outputPerMillionUsd: 50, cacheReadPerMillionUsd: 1 },
  'claude-opus-5-5': {
    inputPerMillionUsd: 4,
    outputPerMillionUsd: 20,
    cacheReadPerMillionUsd: 0.2,
  },
  'claude-opus-5': { inputPerMillionUsd: 5, outputPerMillionUsd: 25 },
  'claude-opus-4-8': { inputPerMillionUsd: 5, outputPerMillionUsd: 25 },
  'claude-opus-4-7': { inputPerMillionUsd: 5, outputPerMillionUsd: 25 },
  'claude-opus-4-6': { inputPerMillionUsd: 5, outputPerMillionUsd: 25 },
  'claude-sonnet-5-5': {
    inputPerMillionUsd: 2,
    outputPerMillionUsd: 10,
    cacheReadPerMillionUsd: 0.2,
  },
  'claude-sonnet-5': { inputPerMillionUsd: 2, outputPerMillionUsd: 10 },
  'claude-sonnet-4-6': { inputPerMillionUsd: 3, outputPerMillionUsd: 15 },
  'claude-haiku-5-5': {
    inputPerMillionUsd: 0.1,
    outputPerMillionUsd: 0.5,
    longContext: {
      thresholdInputTokens: 100_000,
      inputPerMillionUsd: 0.5,
      outputPerMillionUsd: 2.5,
    },
  },
  'claude-haiku-4-5': { inputPerMillionUsd: 1, outputPerMillionUsd: 5 },
};

/**
 * The model id without provider prefixes (`anthropic.`, `anthropic/`) and snapshot dates
 * (`-20260101`, `@20260101`, `-2026-01-01`), lowercased, so dated and routed ids find the
 * base price.
 */
export function normalizeModelId(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/^anthropic[./]/u, '')
    .replace(/(?:[@-]\d{8}|-\d{4}-\d{2}-\d{2})$/u, '');
}

/**
 * The price of `model`: a configured price wins over the built-in table. Among configured
 * prices the exact id wins, then the base id, then any id with the same base, so the result
 * never depends on the order of the configured keys. Undefined when no table knows the model.
 */
export function findModelPrice(
  model: string,
  configuredPrices?: Readonly<Record<string, AiModelPrice>>,
): BuiltInModelPrice | undefined {
  const normalized = normalizeModelId(model);
  if (configuredPrices !== undefined) {
    for (const candidate of [model, normalized]) {
      if (Object.hasOwn(configuredPrices, candidate)) return configuredPrices[candidate];
    }
    const configured = Object.entries(configuredPrices).find(
      ([configuredModel]) => normalizeModelId(configuredModel) === normalized,
    );
    if (configured !== undefined) return configured[1];
  }
  return builtInPrices[normalized];
}

/**
 * Estimated cost of one call in USD, or undefined when the model's price is unknown.
 * Local models cost nothing; batch API calls cost half.
 */
export function estimateCallCostUsd(
  usage: AiTokenUsage,
  configuredPrices?: Readonly<Record<string, AiModelPrice>>,
): number | undefined {
  if (usage.isLocalModel === true) return 0;
  const price = findModelPrice(usage.model, configuredPrices);
  if (price === undefined) return undefined;

  const cacheReadTokens = usage.cacheReadInputTokens ?? 0;
  const cacheWriteTokens = usage.cacheWriteInputTokens ?? 0;
  const promptTokens = usage.inputTokens + cacheReadTokens + cacheWriteTokens;
  const { longContext } = price;
  const isLongContext =
    longContext !== undefined && promptTokens > longContext.thresholdInputTokens;
  const inputPrice = isLongContext ? longContext.inputPerMillionUsd : price.inputPerMillionUsd;
  const outputPrice = isLongContext ? longContext.outputPerMillionUsd : price.outputPerMillionUsd;
  const cacheReadPrice = price.cacheReadPerMillionUsd ?? inputPrice * defaultCacheReadFactor;
  const cacheWritePrice = price.cacheWritePerMillionUsd ?? inputPrice * defaultCacheWriteFactor;

  const cost =
    (usage.inputTokens * inputPrice +
      usage.outputTokens * outputPrice +
      cacheReadTokens * cacheReadPrice +
      cacheWriteTokens * cacheWritePrice) /
    tokensPerMillion;
  return usage.isBatch === true ? cost * batchDiscountFactor : cost;
}
