import type Anthropic from '@anthropic-ai/sdk';
import { type GenerateContentResponse } from '@google/genai';
import type OpenAI from 'openai';
import { describe, expect, it } from 'vitest';

import {
  optionalUsage,
  usageFromAnthropicMessage,
  usageFromChatCompletion,
  usageFromGemini,
  usageFromResponse,
} from './aiUsage';

describe('usageFromAnthropicMessage', () => {
  it('maps input, output and cache tokens', () => {
    const message = {
      model: 'claude-opus-5-5',
      usage: {
        input_tokens: 120,
        output_tokens: 30,
        cache_read_input_tokens: 400,
        cache_creation_input_tokens: 50,
      } as Anthropic.Usage,
    };

    expect(usageFromAnthropicMessage(message)).toEqual({
      model: 'claude-opus-5-5',
      inputTokens: 120,
      outputTokens: 30,
      cacheReadInputTokens: 400,
      cacheWriteInputTokens: 50,
    });
  });

  it('returns undefined when the response has no usage', () => {
    expect(usageFromAnthropicMessage({ model: 'claude-opus-5-5' })).toBeUndefined();
  });
});

describe('usageFromChatCompletion', () => {
  it('splits cached tokens off the prompt tokens', () => {
    const response = {
      model: 'gpt-4o',
      usage: {
        prompt_tokens: 1000,
        completion_tokens: 200,
        total_tokens: 1200,
        prompt_tokens_details: { cached_tokens: 600 },
      },
    } as Pick<OpenAI.Chat.Completions.ChatCompletion, 'model' | 'usage'>;

    expect(usageFromChatCompletion(response)).toEqual({
      model: 'gpt-4o',
      inputTokens: 400,
      outputTokens: 200,
      cacheReadInputTokens: 600,
    });
  });

  it('returns undefined when the response has no usage', () => {
    expect(usageFromChatCompletion({ model: 'gpt-4o' })).toBeUndefined();
  });
});

describe('usageFromResponse', () => {
  it('splits cached tokens off the input tokens', () => {
    const response = {
      model: 'grok-4.7',
      usage: {
        input_tokens: 900,
        output_tokens: 100,
        total_tokens: 1000,
        input_tokens_details: { cached_tokens: 300 },
        output_tokens_details: { reasoning_tokens: 40 },
      },
    } as Pick<OpenAI.Responses.Response, 'model' | 'usage'>;

    expect(usageFromResponse(response)).toEqual({
      model: 'grok-4.7',
      inputTokens: 600,
      outputTokens: 100,
      cacheReadInputTokens: 300,
    });
  });
});

describe('usageFromGemini', () => {
  it('counts thinking tokens as output and splits off cached content', () => {
    const response = {
      modelVersion: 'gemini-2.5-flash-001',
      usageMetadata: {
        promptTokenCount: 800,
        cachedContentTokenCount: 200,
        candidatesTokenCount: 150,
        thoughtsTokenCount: 50,
      },
    } as Pick<GenerateContentResponse, 'modelVersion' | 'usageMetadata'>;

    expect(usageFromGemini(response, 'gemini-2.5-flash')).toEqual({
      model: 'gemini-2.5-flash-001',
      inputTokens: 600,
      outputTokens: 200,
      cacheReadInputTokens: 200,
    });
  });

  it('falls back to the requested model and returns undefined without metadata', () => {
    expect(usageFromGemini({}, 'gemini-2.5-flash')).toBeUndefined();
    expect(
      usageFromGemini({ usageMetadata: { promptTokenCount: 10 } }, 'gemini-2.5-flash')?.model,
    ).toBe('gemini-2.5-flash');
  });
});

describe('optionalUsage', () => {
  it('leaves the field out when there is no usage', () => {
    expect(optionalUsage(undefined)).toEqual({});
    const usage = { model: 'm', inputTokens: 1, outputTokens: 2 };
    expect(optionalUsage(usage)).toEqual({ usage });
  });
});
