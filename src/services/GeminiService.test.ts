import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GeminiService } from './GeminiService';

const { mockGenerateContent, mockGetGenerativeModel } = vi.hoisted(() => ({
  mockGenerateContent: vi.fn(),
  mockGetGenerativeModel: vi.fn(),
}));

vi.mock('@google/generative-ai', () => ({
  GoogleGenerativeAI: vi.fn(function makeGoogleClient(): {
    getGenerativeModel: ReturnType<typeof vi.fn>;
  } {
    return {
      getGenerativeModel: mockGetGenerativeModel,
    };
  }),
}));

describe('GeminiService', () => {
  let service: GeminiService;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env['GEMINI_MODEL'];
    mockGetGenerativeModel.mockReturnValue({
      generateContent: mockGenerateContent,
    });
    service = new GeminiService('gemini-test-key');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env['GEMINI_MODEL'];
  });

  it('returns text from generateContent', async () => {
    mockGenerateContent.mockResolvedValue({
      response: {
        text: () => 'gemini response',
      },
    });

    const result = await service.generate('Hello');
    expect(result).toBe('gemini response');
  });

  it('passes system instruction and max output tokens from effort', async () => {
    mockGenerateContent.mockResolvedValue({
      response: { text: () => 'ok' },
    });

    service.setEffort('high');
    await service.generate('user prompt', 'Be precise.');

    const callArgument = mockGetGenerativeModel.mock.calls[0]?.[0] as {
      systemInstruction: string;
      generationConfig: { maxOutputTokens: number };
    };
    expect(callArgument.systemInstruction).toBe('Be precise.');
    expect(callArgument.generationConfig.maxOutputTokens).toBe(16_384);
  });

  it('returns a static model list', async () => {
    const models = await service.getAvailableModels();
    expect(models).toContain('gemini-2.5-flash');
  });
});
