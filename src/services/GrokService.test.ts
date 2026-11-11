import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GrokService } from './GrokService';

const { mockCreate, mockList, mockConstructorOptions } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockList: vi.fn(),
  mockConstructorOptions: vi.fn(),
}));

vi.mock('openai', () => ({
  default: vi.fn(function makeOpenAiClient(options: Record<string, unknown>): {
    responses: { create: ReturnType<typeof vi.fn> };
    models: { list: ReturnType<typeof vi.fn> };
  } {
    mockConstructorOptions(options);
    return {
      responses: { create: mockCreate },
      models: { list: mockList },
    };
  }),
}));

describe('GrokService', () => {
  let service: GrokService;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env['XAI_MODEL'];
    service = new GrokService('test-api-key');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env['XAI_MODEL'];
  });

  it('configures the OpenAI client for the xAI API', () => {
    expect(mockConstructorOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: 'test-api-key',
        baseURL: 'https://api.x.ai/v1',
      }),
    );
  });

  describe('generate', () => {
    it('returns text content from successful API call', async () => {
      mockCreate.mockResolvedValue({ output_text: 'AI generated text' });

      const result = await service.generate('Hello');
      expect(result).toBe('AI generated text');
    });

    it('returns empty string when output_text is missing', async () => {
      mockCreate.mockResolvedValue({});

      const result = await service.generate('Hello');
      expect(result).toBe('');
    });

    it('sends the effort output budget and reasoning for reasoning-capable models', async () => {
      mockCreate.mockResolvedValue({ output_text: 'ok' });

      service.setModel('grok-4.7');
      service.setEffort('high');
      await service.generate('Hello');

      const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(call['max_output_tokens']).toBe(16_384);
      expect(call['reasoning']).toEqual({ effort: 'high' });
    });

    it('omits reasoning for non-reasoning Grok models', async () => {
      mockCreate.mockResolvedValue({ output_text: 'ok' });

      service.setModel('grok-4.20-0309-non-reasoning');
      service.setEffort('high');
      await service.generate('Hello');

      const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(call).not.toHaveProperty('reasoning');
    });

    it('passes user prompt as user role message', async () => {
      mockCreate.mockResolvedValue({ output_text: 'ok' });

      await service.generate('My user prompt');

      const callArgument = mockCreate.mock.calls[0]?.[0] as {
        input: Array<{ role: string; content: string }>;
      };
      const userMessage = callArgument.input.find((message) => message.role === 'user');
      expect(userMessage?.content).toBe('My user prompt');
    });

    it('passes system prompt as system role message when provided', async () => {
      mockCreate.mockResolvedValue({ output_text: 'ok' });

      await service.generate('user prompt', 'Be helpful.');

      const callArgument = mockCreate.mock.calls[0]?.[0] as {
        input: Array<{ role: string; content: string }>;
      };
      const systemMessage = callArgument.input.find((message) => message.role === 'system');
      expect(systemMessage?.content).toBe('Be helpful.');
    });

    it('uses default system prompt when no system prompt provided', async () => {
      mockCreate.mockResolvedValue({ output_text: 'ok' });

      await service.generate('test');

      const callArgument = mockCreate.mock.calls[0]?.[0] as {
        input: Array<{ role: string; content: string }>;
      };
      const systemMessage = callArgument.input.find((message) => message.role === 'system');
      expect(systemMessage?.content).toBe('You are a helpful assistant.');
    });

    it('uses XAI_MODEL environment variable when set at construction', async () => {
      process.env['XAI_MODEL'] = 'grok-4.6';
      service = new GrokService('test-api-key');
      mockCreate.mockResolvedValue({ output_text: 'ok' });

      await service.generate('test');

      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'grok-4.6' }));
    });

    it('defaults to grok-4.7 when no XAI_MODEL env var is set', async () => {
      mockCreate.mockResolvedValue({ output_text: 'ok' });

      await service.generate('test');

      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'grok-4.7' }));
    });

    it('uses model set via setModel', async () => {
      mockCreate.mockResolvedValue({ output_text: 'ok' });

      service.setModel('grok-4.3');
      await service.generate('test');

      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'grok-4.3' }));
    });

    it('retries on 429 rate limit error and eventually succeeds', async () => {
      const rateLimitError = Object.assign(new Error('Rate limited'), {
        status: 429,
        headers: new Headers(),
      });

      mockCreate.mockRejectedValueOnce(rateLimitError).mockResolvedValueOnce({
        output_text: 'success after retry',
      });

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const aiRetry = await import('./aiRetry');
      const delaySpy = vi.spyOn(aiRetry, 'delay').mockResolvedValue(undefined);

      const result = await service.generate('test');
      expect(result).toBe('success after retry');
      delaySpy.mockRestore();
    });

    it('throws after exhausting all rate limit retries', async () => {
      const rateLimitError = Object.assign(new Error('Rate limited'), {
        status: 429,
        headers: new Headers(),
      });

      mockCreate.mockRejectedValue(rateLimitError);

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const aiRetry = await import('./aiRetry');
      vi.spyOn(aiRetry, 'delay').mockResolvedValue(undefined);

      await expect(service.generate('test')).rejects.toThrow('Failed to generate AI response');
    });

    it('throws on non-rate-limit errors without retrying', async () => {
      const serverError = Object.assign(new Error('Server error'), { status: 500 });

      mockCreate.mockRejectedValue(serverError);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(service.generate('test')).rejects.toThrow('Failed to generate AI response');
      expect(mockCreate).toHaveBeenCalledTimes(1);
    });
  });

  describe('getAvailableModels', () => {
    it('returns sorted Grok text models from the API', async () => {
      mockList.mockResolvedValue({
        data: [
          { id: 'grok-4.3', created: 1_680_000_000 },
          { id: 'grok-4.7', created: 1_700_000_000 },
          { id: 'grok-imagine-image', created: 1_690_000_000 },
          { id: 'gpt-4o', created: 1_690_000_000 },
        ],
      });

      const models = await service.getAvailableModels();
      expect(models).toContain('grok-4.3');
      expect(models).toContain('grok-4.7');
      expect(models).not.toContain('grok-imagine-image');
      expect(models).not.toContain('gpt-4o');
      expect(models.indexOf('grok-4.7')).toBeLessThan(models.indexOf('grok-4.3'));
    });

    it('returns fallback static list when API call fails', async () => {
      mockList.mockRejectedValue(new Error('Network error'));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const models = await service.getAvailableModels();
      expect(models).toEqual(['grok-4.7', 'grok-4.6', 'grok-4.3']);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to fetch dynamic models'),
        expect.anything(),
      );
    });

    it('filters out voice models from API response', async () => {
      mockList.mockResolvedValue({
        data: [
          { id: 'grok-4.7', created: 1_700_000_000 },
          { id: 'grok-voice-think-fast-2.0', created: 1_690_000_000 },
        ],
      });

      const models = await service.getAvailableModels();
      expect(models).toEqual(['grok-4.7']);
    });
  });

  describe('setModel', () => {
    it('stores the model and uses it in subsequent generate calls', async () => {
      mockCreate.mockResolvedValue({ output_text: 'result' });

      service.setModel('grok-build-0.1');
      await service.generate('prompt');

      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'grok-build-0.1' }));
    });
  });
});

describe('GrokService generateWithUsage', () => {
  it('returns the reported tokens of a Responses API call', async () => {
    vi.clearAllMocks();
    mockCreate.mockResolvedValue({
      model: 'grok-4.7',
      output_text: 'answer',
      usage: { input_tokens: 70, output_tokens: 9, input_tokens_details: { cached_tokens: 20 } },
    });

    const generation = await new GrokService('key').generateWithUsage('prompt');

    expect(generation).toEqual({
      text: 'answer',
      usage: { model: 'grok-4.7', inputTokens: 50, outputTokens: 9, cacheReadInputTokens: 20 },
    });
  });
});
