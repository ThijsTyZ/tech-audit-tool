import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyAiBudgetOption, applyConcurrencyOption } from './auditProject';

describe('applyConcurrencyOption', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the config when --concurrency is not given', () => {
    const config = { concurrency: 3 };

    expect(applyConcurrencyOption(config, {})).toBe(config);
  });

  it('overrides the config concurrency with --concurrency', () => {
    expect(applyConcurrencyOption({ concurrency: 3, ignore: [] }, { concurrency: '8' })).toEqual({
      concurrency: 8,
      ignore: [],
    });
  });

  it.each(['0', '-2', '2.5', 'many'])('warns about and ignores --concurrency %s', (value) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const config = { concurrency: 3 };

    expect(applyConcurrencyOption(config, { concurrency: value })).toBe(config);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`"${value}"`));
  });
});

describe('applyAiBudgetOption', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the config when --ai-budget is not given', () => {
    const config = { aiCost: { budgetUsd: 3 } };

    expect(applyAiBudgetOption(config, {})).toBe(config);
  });

  it('overrides the config budget and keeps the configured prices', () => {
    const pricing = { 'gpt-4o': { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10 } };

    expect(applyAiBudgetOption({ aiCost: { budgetUsd: 3, pricing } }, { aiBudget: '0.5' })).toEqual(
      { aiCost: { budgetUsd: 0.5, pricing } },
    );
  });

  it.each(['0', '-1', 'cheap', ''])('warns about and ignores --ai-budget "%s"', (value) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const config = {};

    expect(applyAiBudgetOption(config, { aiBudget: value })).toBe(config);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('--ai-budget'));
  });
});
