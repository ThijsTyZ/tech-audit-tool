import { afterEach, describe, expect, it, vi } from 'vitest';

import { type AiGeneration, type AiService } from '../services/AiService';
import { type AspectId } from '../types';
import { AiBudgetExceededError, AiUsageTracker, formatCount, formatUsd } from './AiUsageTracker';

function makeAspect(id: string): { readonly id: AspectId; readonly name: string } {
  return { id: id as AspectId, name: `Aspect ${id}` };
}

/** An AI service whose calls each use the given tokens on the given model. */
function makeService(
  usage: AiGeneration['usage'],
  overrides: Partial<Pick<AiService, 'getAvailableModels'>> = {},
): AiService {
  return {
    generate: vi.fn().mockResolvedValue('plain'),
    generateWithUsage: vi.fn().mockResolvedValue({ text: 'answer', ...(usage ? { usage } : {}) }),
    setModel: vi.fn(),
    setEffort: vi.fn(),
    getAvailableModels: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

/** The same service as a custom implementation without `generateWithUsage`. */
function withoutUsageReporting(service: AiService): AiService {
  return {
    generate: service.generate,
    setModel: service.setModel,
    setEffort: service.setEffort,
    getAvailableModels: service.getAvailableModels,
  };
}

/** One call on claude-opus-5-5 with 100k input and 10k output tokens costs $0.60. */
const sixtyCentCall = { model: 'claude-opus-5-5', inputTokens: 100_000, outputTokens: 10_000 };

describe('AiUsageTracker', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('attributes tokens and cost to the aspect that made the call', async () => {
    const tracker = new AiUsageTracker();
    const service = makeService(sixtyCentCall);

    const first = tracker.serviceFor(makeAspect('architecture'), service);
    const second = tracker.serviceFor(makeAspect('naming'), service);
    expect(await first.generate('prompt', 'system')).toBe('answer');
    await first.generate('prompt');
    await second.generateWithUsage?.('prompt');

    const report = tracker.report();
    expect(report?.aspects).toEqual([
      expect.objectContaining({
        aspectId: 'architecture',
        aspectName: 'Aspect architecture',
        callCount: 2,
        inputTokens: 200_000,
        outputTokens: 20_000,
        models: ['claude-opus-5-5'],
        isLimitedByBudget: false,
      }),
      expect.objectContaining({ aspectId: 'naming', callCount: 1 }),
    ]);
    expect(report?.aspects[0]?.estimatedCostUsd).toBeCloseTo(1.2);
    expect(report?.total.callCount).toBe(3);
    expect(report?.total.estimatedCostUsd).toBeCloseTo(1.8);
    expect(report?.budget).toBeUndefined();
    expect(service.generateWithUsage).toHaveBeenCalledWith('prompt', 'system', undefined);
  });

  it('counts calls of a service without usage reporting as unpriced', async () => {
    const tracker = new AiUsageTracker();
    const service = withoutUsageReporting(makeService(undefined));

    expect(await tracker.serviceFor(makeAspect('docs'), service).generate('prompt')).toBe('plain');

    expect(tracker.report()?.total).toMatchObject({
      callCount: 1,
      inputTokens: 0,
      estimatedCostUsd: 0,
      unpricedCallCount: 1,
    });
  });

  it('warns once per model without a price, and uses configured prices', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const unpriced = new AiUsageTracker();
    const service = makeService({ model: 'gpt-4o', inputTokens: 1_000_000, outputTokens: 0 });
    const tracked = unpriced.serviceFor(makeAspect('docs'), service);
    await tracked.generate('a');
    await tracked.generate('b');

    expect(unpriced.report()?.total.unpricedCallCount).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"gpt-4o"'));

    const priced = new AiUsageTracker({
      pricing: { 'gpt-4o': { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10 } },
    });
    await priced.serviceFor(makeAspect('docs'), service).generate('a');
    expect(priced.report()?.total.estimatedCostUsd).toBeCloseTo(2.5);
  });

  it('refuses calls once the budget is used up and reports it', async () => {
    const tracker = new AiUsageTracker({ budgetUsd: 1 });
    const service = makeService(sixtyCentCall);
    const tracked = tracker.serviceFor(makeAspect('architecture'), service);

    await tracked.generate('first');
    expect(tracker.isBudgetExhausted()).toBe(false);
    // The second call starts below the budget and is allowed to overshoot it.
    await tracked.generate('second');
    expect(tracker.isBudgetExhausted()).toBe(true);
    await expect(tracked.generate('third')).rejects.toBeInstanceOf(AiBudgetExceededError);

    expect(service.generateWithUsage).toHaveBeenCalledTimes(2);
    expect(tracker.isLimited('architecture' as AspectId)).toBe(true);
    const report = tracker.report();
    expect(report?.budget).toMatchObject({ limitUsd: 1, isExhausted: true, blockedCallCount: 1 });
    expect(report?.budget?.spentUsd).toBeCloseTo(1.2);
    expect(report?.aspects[0]?.isLimitedByBudget).toBe(true);
  });

  it('treats the budget as reached despite floating-point rounding of the spend', async () => {
    // Three $0.60 calls sum to 1.7999999999999998, a hair below the $1.80 budget.
    const tracker = new AiUsageTracker({ budgetUsd: 1.8 });
    const service = makeService(sixtyCentCall);
    const tracked = tracker.serviceFor(makeAspect('architecture'), service);

    await tracked.generate('first');
    await tracked.generate('second');
    expect(tracker.isBudgetExhausted()).toBe(false);
    await tracked.generate('third');

    expect(tracker.isBudgetExhausted()).toBe(true);
    await expect(tracked.generate('fourth')).rejects.toBeInstanceOf(AiBudgetExceededError);
    expect(service.generateWithUsage).toHaveBeenCalledTimes(3);
    expect(tracker.report()?.budget).toMatchObject({ isExhausted: true, blockedCallCount: 1 });
  });

  it('reports a budget even when no aspect used AI, and nothing without one', () => {
    expect(new AiUsageTracker().report()).toBeUndefined();
    const report = new AiUsageTracker({ budgetUsd: 2 }).report();
    expect(report?.aspects).toEqual([]);
    expect(report?.total.callCount).toBe(0);
    expect(report?.budget).toEqual({
      limitUsd: 2,
      spentUsd: 0,
      isExhausted: false,
      blockedCallCount: 0,
    });
  });

  it('records aspects marked as limited without calls', () => {
    const tracker = new AiUsageTracker({ budgetUsd: 1 });
    tracker.markLimited(makeAspect('naming'));

    expect(tracker.report()?.aspects).toEqual([
      expect.objectContaining({ aspectId: 'naming', callCount: 0, isLimitedByBudget: true }),
    ]);
  });

  it('reports calls still in flight as pending until they answer', async () => {
    let answer: (generation: AiGeneration) => void = (_generation) => undefined;
    const service: AiService = {
      ...makeService(sixtyCentCall),
      generateWithUsage: vi.fn(
        () =>
          new Promise<AiGeneration>((resolve) => {
            answer = resolve;
          }),
      ),
    };
    const tracker = new AiUsageTracker();
    const call = tracker.serviceFor(makeAspect('naming'), service).generate('prompt');

    expect(tracker.report()).toEqual(expect.objectContaining({ pendingCallCount: 1, aspects: [] }));

    answer({ text: 'late', usage: sixtyCentCall });
    await call;

    const report = tracker.report();
    expect(report?.pendingCallCount).toBeUndefined();
    expect(report?.total.estimatedCostUsd).toBeCloseTo(0.6);
  });

  it('stops counting a call as pending when it fails', async () => {
    const service: AiService = {
      ...makeService(sixtyCentCall),
      generateWithUsage: vi.fn().mockRejectedValue(new Error('provider down')),
    };
    const tracker = new AiUsageTracker({ budgetUsd: 1 });

    await expect(
      tracker.serviceFor(makeAspect('naming'), service).generate('prompt'),
    ).rejects.toThrow('provider down');

    expect(tracker.report()?.pendingCallCount).toBeUndefined();
  });

  it('passes model, effort and model listing through to the wrapped service', async () => {
    const service = makeService(undefined, {
      getAvailableModels: vi.fn().mockResolvedValue(['m1']),
    });
    const tracked = new AiUsageTracker().serviceFor(makeAspect('docs'), service);

    tracked.setModel('m1');
    tracked.setEffort('high');

    expect(service.setModel).toHaveBeenCalledWith('m1');
    expect(service.setEffort).toHaveBeenCalledWith('high');
    expect(await tracked.getAvailableModels()).toEqual(['m1']);
  });
});

describe('formatUsd and formatCount', () => {
  it('shows small amounts with four decimals and counts with separators', () => {
    expect(formatUsd(0)).toBe('$0.00');
    expect(formatUsd(0.0042)).toBe('$0.0042');
    expect(formatUsd(1.256)).toBe('$1.26');
    expect(formatCount(45_210)).toBe('45,210');
  });
});
