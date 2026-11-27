import { describe, expect, it } from 'vitest';

import { estimateCallCostUsd, findModelPrice, normalizeModelId } from './aiPricing';

describe('normalizeModelId', () => {
  it.each([
    ['claude-opus-5-5', 'claude-opus-5-5'],
    ['Claude-Opus-5-5', 'claude-opus-5-5'],
    ['claude-opus-4-8-20260415', 'claude-opus-4-8'],
    ['claude-opus-4-5@20251101', 'claude-opus-4-5'],
    ['anthropic.claude-sonnet-5-5', 'claude-sonnet-5-5'],
    ['anthropic/claude-haiku-5-5', 'claude-haiku-5-5'],
    ['gpt-4o', 'gpt-4o'],
  ])('normalizes %s to %s', (model, expected) => {
    expect(normalizeModelId(model)).toBe(expected);
  });
});

describe('findModelPrice', () => {
  it('knows the built-in Claude prices, also for dated and routed ids', () => {
    expect(findModelPrice('claude-opus-5-5')).toMatchObject({
      inputPerMillionUsd: 4,
      outputPerMillionUsd: 20,
    });
    expect(findModelPrice('anthropic.claude-sonnet-5-5')?.inputPerMillionUsd).toBe(2);
  });

  it('returns undefined for a model without a price', () => {
    expect(findModelPrice('gpt-4o')).toBeUndefined();
  });

  it('prefers a configured price over the built-in one', () => {
    const pricing = { 'claude-opus-5-5': { inputPerMillionUsd: 1, outputPerMillionUsd: 2 } };

    expect(findModelPrice('claude-opus-5-5-20260901', pricing)).toEqual(pricing['claude-opus-5-5']);
    expect(
      findModelPrice('gpt-4o', { 'gpt-4o': { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10 } }),
    ).toEqual({ inputPerMillionUsd: 2.5, outputPerMillionUsd: 10 });
  });

  it('finds the configured base price for an OpenAI snapshot id', () => {
    const pricing = { 'gpt-4o': { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10 } };

    expect(normalizeModelId('gpt-4o-2024-08-06')).toBe('gpt-4o');
    expect(findModelPrice('gpt-4o-2024-08-06', pricing)).toEqual(pricing['gpt-4o']);
  });

  it('picks the exact configured id, then the base id, whatever the key order', () => {
    const base = { inputPerMillionUsd: 1, outputPerMillionUsd: 2 };
    const dated = { inputPerMillionUsd: 3, outputPerMillionUsd: 4 };
    const baseFirst = { 'claude-opus-5-5': base, 'claude-opus-5-5-20260901': dated };
    const datedFirst = { 'claude-opus-5-5-20260901': dated, 'claude-opus-5-5': base };

    for (const pricing of [baseFirst, datedFirst]) {
      expect(findModelPrice('claude-opus-5-5-20260901', pricing)).toEqual(dated);
      expect(findModelPrice('claude-opus-5-5', pricing)).toEqual(base);
      expect(findModelPrice('claude-opus-5-5-20270101', pricing)).toEqual(base);
    }
  });
});

describe('estimateCallCostUsd', () => {
  it('prices a batch API call at half of every token price', () => {
    const usage = {
      model: 'claude-opus-5-5',
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cacheReadInputTokens: 1_000_000,
    };

    expect(estimateCallCostUsd({ ...usage, isBatch: true })).toBeCloseTo(
      (estimateCallCostUsd(usage) ?? 0) / 2,
    );
  });

  it('prices input and output tokens per million', () => {
    const cost = estimateCallCostUsd({
      model: 'claude-opus-5-5',
      inputTokens: 1_000_000,
      outputTokens: 100_000,
    });

    expect(cost).toBeCloseTo(4 + 2);
  });

  it('prices cache reads at the model rate and cache writes at 1.25 times the input price', () => {
    const cost = estimateCallCostUsd({
      model: 'claude-opus-5-5',
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 1_000_000,
      cacheWriteInputTokens: 1_000_000,
    });

    expect(cost).toBeCloseTo(0.2 + 5);
  });

  it('defaults cache reads to a tenth of the input price', () => {
    const cost = estimateCallCostUsd({
      model: 'claude-opus-5',
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 1_000_000,
    });

    expect(cost).toBeCloseTo(0.5);
  });

  it('switches to the long-context rates above the threshold', () => {
    const short = estimateCallCostUsd({
      model: 'claude-haiku-5-5',
      inputTokens: 100_000,
      outputTokens: 0,
    });
    const long = estimateCallCostUsd({
      model: 'claude-haiku-5-5',
      inputTokens: 100_001,
      outputTokens: 1_000_000,
    });

    expect(short).toBeCloseTo(0.01);
    expect(long).toBeCloseTo((100_001 * 0.5) / 1_000_000 + 2.5);
  });

  it('costs nothing for a local model and is unknown for a model without a price', () => {
    expect(
      estimateCallCostUsd({
        model: 'llama3',
        inputTokens: 500,
        outputTokens: 500,
        isLocalModel: true,
      }),
    ).toBe(0);
    expect(
      estimateCallCostUsd({ model: 'gpt-4o', inputTokens: 500, outputTokens: 500 }),
    ).toBeUndefined();
  });
});
