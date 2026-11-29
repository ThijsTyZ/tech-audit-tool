import { afterEach, describe, expect, it, vi } from 'vitest';

import { type AiUsageReport, type AspectId } from '../types';
import { printAiUsageSummary } from './aiUsageSummary';

const total = {
  callCount: 2,
  inputTokens: 40_000,
  outputTokens: 2000,
  cacheReadInputTokens: 5000,
  cacheWriteInputTokens: 0,
  estimatedCostUsd: 0.25,
  unpricedCallCount: 0,
};

describe('printAiUsageSummary', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('prints calls, tokens and the estimated cost, and the budget left', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    printAiUsageSummary({
      aspects: [],
      total,
      budget: { limitUsd: 1, spentUsd: 0.25, isExhausted: false, blockedCallCount: 0 },
    });

    expect(log).toHaveBeenCalledWith(
      'AI usage: 2 calls, 45,000 input and 2,000 output tokens, estimated $0.25; 11% of input tokens (5,000) were read from the prompt cache',
    );
    expect(log).toHaveBeenCalledWith('AI budget: $0.25 of $1.00 used.');
  });

  it('leaves the prompt cache out when nothing was read from it', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);

    printAiUsageSummary({ aspects: [], total: { ...total, cacheReadInputTokens: 0 } });

    expect(log).toHaveBeenCalledWith(
      'AI usage: 2 calls, 40,000 input and 2,000 output tokens, estimated $0.25',
    );
  });

  it('names the models that answered', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const aspect = { ...total, isLimitedByBudget: false };

    printAiUsageSummary({
      aspects: [
        { ...aspect, aspectId: 'naming' as AspectId, aspectName: 'Naming', models: ['b-model'] },
        {
          ...aspect,
          aspectId: 'architecture' as AspectId,
          aspectName: 'Architecture',
          models: ['a-model', 'b-model'],
        },
      ],
      total,
    });

    expect(log).toHaveBeenCalledWith('AI models used: a-model, b-model');
  });

  it('warns when the budget ran out and notes calls without a price', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const report: AiUsageReport = {
      aspects: [
        {
          ...total,
          aspectId: 'naming' as AspectId,
          aspectName: 'Naming',
          models: [],
          isLimitedByBudget: true,
        },
      ],
      total: { ...total, callCount: 1, unpricedCallCount: 1 },
      budget: { limitUsd: 0.2, spentUsd: 0.25, isExhausted: true, blockedCallCount: 3 },
    };

    printAiUsageSummary(report);

    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 call,'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('(1 without a known price)'));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('1 aspect(s) ran without AI or were skipped, 3 AI call(s) refused'),
    );
  });

  it('warns when calls of timed-out aspects are missing from the usage', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    printAiUsageSummary({ aspects: [], total, pendingCallCount: 2 });

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('AI usage is incomplete: 2 AI call(s)'),
    );
  });
});
