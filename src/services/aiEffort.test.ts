import { describe, expect, it } from 'vitest';

import { defaultEffort, getEffortSettings } from './aiEffort';
import { aiEffortLevels } from './AiService';

describe('aiEffort', () => {
  it('defaults to low effort', () => {
    expect(defaultEffort).toBe('low');
  });

  it('disables thinking for low effort and keeps the base output budget', () => {
    const settings = getEffortSettings('low');
    expect(settings.thinkingBudgetTokens).toBeUndefined();
    expect(settings.maxTokens).toBe(4096);
    expect(settings.reasoningEffort).toBe('low');
  });

  it('increases output and reasoning budgets as effort rises', () => {
    const low = getEffortSettings('low');
    const medium = getEffortSettings('medium');
    const high = getEffortSettings('high');

    expect(medium.maxTokens).toBeGreaterThan(low.maxTokens);
    expect(high.maxTokens).toBeGreaterThan(medium.maxTokens);
    expect(medium.thinkingBudgetTokens ?? 0).toBeGreaterThan(0);
    expect(high.thinkingBudgetTokens ?? 0).toBeGreaterThan(medium.thinkingBudgetTokens ?? 0);
  });

  it('keeps the thinking budget below max output tokens for every level', () => {
    for (const level of aiEffortLevels) {
      const settings = getEffortSettings(level);
      if (settings.thinkingBudgetTokens !== undefined) {
        expect(settings.thinkingBudgetTokens).toBeLessThan(settings.maxTokens);
      }
    }
  });
});
