import { describe, expect, it } from 'vitest';

import {
  anthropicDefaultModel,
  anthropicStaticModels,
  getAnthropicThinkingSupport,
  isOpenAiReasoningModel,
  openAiDefaultModel,
  openAiStaticModels,
} from './aiModels';

describe('getAnthropicThinkingSupport', () => {
  it.each([
    ['claude-sonnet-5-5', 'adaptive'],
    ['claude-opus-5', 'adaptive'],
    ['claude-fable-5-2', 'adaptive'],
    ['claude-haiku-5-5', 'adaptive'],
    ['claude-opus-4-6', 'adaptive'],
    ['anthropic.claude-sonnet-4-6', 'adaptive'],
    ['claude-haiku-4-5-20251001', 'budget'],
    ['claude-sonnet-4-5', 'budget'],
    ['some-unlisted-model', 'budget'],
  ] as const)('%s uses %s thinking', (model, expected) => {
    expect(getAnthropicThinkingSupport(model)).toBe(expected);
  });
});

describe('isOpenAiReasoningModel', () => {
  it('recognises the reasoning families only', () => {
    expect(isOpenAiReasoningModel('gpt-5-mini')).toBe(true);
    expect(isOpenAiReasoningModel('o3')).toBe(true);
    expect(isOpenAiReasoningModel('o4-mini')).toBe(true);
    expect(isOpenAiReasoningModel('gpt-4.1')).toBe(false);
  });
});

describe('defaults', () => {
  it('list the default model first in the static fallback lists', () => {
    expect(anthropicStaticModels[0]).toBe(anthropicDefaultModel);
    expect(openAiStaticModels[0]).toBe(openAiDefaultModel);
  });
});
