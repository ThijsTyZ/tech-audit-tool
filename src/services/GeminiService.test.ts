import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GeminiService } from './GeminiService';

const { mockGenerateContent } = vi.hoisted(() => ({
  mockGenerateContent: vi.fn(),
}));

vi.mock('@google/genai', () => ({
  GoogleGenAI: vi.fn(function makeGoogleClient(): {
    models: { generateContent: ReturnType<typeof vi.fn> };
  } {
    return {
      models: { generateContent: mockGenerateContent },
    };
  }),
}));

describe('GeminiService', () => {
  let service: GeminiService;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env['GEMINI_MODEL'];
    service = new GeminiService('gemini-test-key');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env['GEMINI_MODEL'];
  });

  it('returns text from generateContent', async () => {
    mockGenerateContent.mockResolvedValue({ text: 'gemini response' });

    const result = await service.generate('Hello');
    expect(result).toBe('gemini response');
  });

  it('passes system instruction and max output tokens from effort', async () => {
    mockGenerateContent.mockResolvedValue({ text: 'ok' });

    service.setEffort('high');
    await service.generate('user prompt', 'Be precise.');

    const callArgument = mockGenerateContent.mock.calls[0]?.[0] as {
      model: string;
      contents: string;
      config: { systemInstruction: string; maxOutputTokens: number };
    };
    expect(callArgument.model).toBe('gemini-2.5-flash');
    expect(callArgument.contents).toBe('user prompt');
    expect(callArgument.config.systemInstruction).toBe('Be precise.');
    expect(callArgument.config.maxOutputTokens).toBe(16_384);
  });

  it('returns a static model list', async () => {
    const models = await service.getAvailableModels();
    expect(models).toContain('gemini-2.5-flash');
    expect(models).not.toContain('gemini-1.5-pro');
    expect(models).not.toContain('gemini-2.0-flash');
  });

  it('returns an empty string when the response has no text', async () => {
    mockGenerateContent.mockResolvedValue({ text: undefined });

    const result = await service.generate('Hello');
    expect(result).toBe('');
  });
});

describe('GeminiService generateWithUsage', () => {
  it('returns the reported tokens, thinking counted as output', async () => {
    vi.clearAllMocks();
    delete process.env['GEMINI_MODEL'];
    mockGenerateContent.mockResolvedValue({
      text: 'answer',
      modelVersion: 'gemini-2.5-flash',
      usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 10, thoughtsTokenCount: 5 },
    });

    const generation = await new GeminiService('key').generateWithUsage('prompt');

    expect(generation.usage).toEqual({
      model: 'gemini-2.5-flash',
      inputTokens: 50,
      outputTokens: 15,
      cacheReadInputTokens: 0,
    });
  });
});
