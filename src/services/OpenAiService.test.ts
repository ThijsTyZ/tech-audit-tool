import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OpenAiService } from './OpenAiService';

const { mockCreate, mockList } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockList: vi.fn(),
}));

vi.mock('openai', () => ({
  default: vi.fn(function makeOpenAiClient(): {
    chat: { completions: { create: ReturnType<typeof vi.fn> } };
    models: { list: ReturnType<typeof vi.fn> };
  } {
    return {
      chat: { completions: { create: mockCreate } },
      models: { list: mockList },
    };
  }),
}));

describe('OpenAiService', () => {
  let service: OpenAiService;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env['OPENAI_MODEL'];
    service = new OpenAiService('test-api-key');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env['OPENAI_MODEL'];
  });

  describe('generate', () => {
    it('returns text content from successful API call', async () => {
      mockCreate.mockResolvedValue({
        choices: [{ message: { content: 'AI generated text' } }],
      });

      const result = await service.generate('Hello');
      expect(result).toBe('AI generated text');
    });

    it('returns empty string when choices array is empty', async () => {
      mockCreate.mockResolvedValue({ choices: [] });

      const result = await service.generate('Hello');
      expect(result).toBe('');
    });

    it('returns empty string when message content is null', async () => {
      mockCreate.mockResolvedValue({
        choices: [{ message: { content: null } }],
      });

      const result = await service.generate('Hello');
      expect(result).toBe('');
    });

    it('sends the effort output budget and omits reasoning_effort for non-reasoning models', async () => {
      mockCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

      service.setModel('gpt-4o');
      service.setEffort('high');
      await service.generate('Hello');

      const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(call['max_completion_tokens']).toBe(16_384);
      expect(call).not.toHaveProperty('reasoning_effort');
    });

    it('passes reasoning_effort for reasoning-capable models', async () => {
      mockCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

      service.setModel('o3-mini');
      service.setEffort('medium');
      await service.generate('Hello');

      const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(call['reasoning_effort']).toBe('medium');
    });

    it('passes user prompt as user role message', async () => {
      mockCreate.mockResolvedValue({
        choices: [{ message: { content: 'ok' } }],
      });

      await service.generate('My user prompt');

      const callArgument = mockCreate.mock.calls[0]?.[0] as {
        messages: Array<{ role: string; content: string }>;
      };
      const userMessage = callArgument.messages.find((m) => m.role === 'user');
      expect(userMessage?.content).toBe('My user prompt');
    });

    it('passes system prompt as system role message when provided', async () => {
      mockCreate.mockResolvedValue({
        choices: [{ message: { content: 'ok' } }],
      });

      await service.generate('user prompt', 'Be helpful.');

      const callArgument = mockCreate.mock.calls[0]?.[0] as {
        messages: Array<{ role: string; content: string }>;
      };
      const systemMessage = callArgument.messages.find((m) => m.role === 'system');
      expect(systemMessage?.content).toBe('Be helpful.');
    });

    it('puts the shared context first in the system message, for prefix caching', async () => {
      mockCreate.mockResolvedValue({
        choices: [{ message: { content: 'ok' } }],
      });

      await service.generateWithUsage('user prompt', 'Be helpful.', {
        sharedContext: 'Project overview',
      });

      const callArgument = mockCreate.mock.calls[0]?.[0] as {
        messages: Array<{ role: string; content: string }>;
      };
      const systemMessage = callArgument.messages.find((m) => m.role === 'system');
      expect(systemMessage?.content).toBe('Project overview\n\nBe helpful.');
    });

    it('uses default system prompt when no system prompt provided', async () => {
      mockCreate.mockResolvedValue({
        choices: [{ message: { content: 'ok' } }],
      });

      await service.generate('test');

      const callArgument = mockCreate.mock.calls[0]?.[0] as {
        messages: Array<{ role: string; content: string }>;
      };
      const systemMessage = callArgument.messages.find((m) => m.role === 'system');
      expect(systemMessage?.content).toBe('You are a helpful assistant.');
    });

    it('uses OPENAI_MODEL environment variable when set at construction', async () => {
      process.env['OPENAI_MODEL'] = 'gpt-5-mini';
      service = new OpenAiService('test-api-key');
      mockCreate.mockResolvedValue({
        choices: [{ message: { content: 'ok' } }],
      });

      await service.generate('test');

      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-5-mini' }));
    });

    it('defaults to gpt-5 when no OPENAI_MODEL env var is set', async () => {
      mockCreate.mockResolvedValue({
        choices: [{ message: { content: 'ok' } }],
      });

      await service.generate('test');

      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-5' }));
    });

    it('uses model set via setModel', async () => {
      mockCreate.mockResolvedValue({
        choices: [{ message: { content: 'ok' } }],
      });

      service.setModel('gpt-4.1');
      await service.generate('test');

      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-4.1' }));
    });

    it('retries on 429 rate limit error and eventually succeeds', async () => {
      const rateLimitError = Object.assign(new Error('Rate limited'), {
        status: 429,
        headers: new Headers(),
      });

      mockCreate.mockRejectedValueOnce(rateLimitError).mockResolvedValueOnce({
        choices: [{ message: { content: 'success after retry' } }],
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
    it('returns sorted GPT models from the API', async () => {
      mockList.mockResolvedValue({
        data: [
          { id: 'gpt-4.1', created: 1_680_000_000 },
          { id: 'gpt-4o', created: 1_700_000_000 },
          { id: 'claude-opus-5-5', created: 1_690_000_000 },
        ],
      });

      const models = await service.getAvailableModels();
      expect(models).toContain('gpt-4.1');
      expect(models).toContain('gpt-4o');
      expect(models).not.toContain('claude-opus-5-5');
      // Newer model should come first
      expect(models.indexOf('gpt-4o')).toBeLessThan(models.indexOf('gpt-4.1'));
    });

    it('returns fallback static list when API call fails', async () => {
      mockList.mockRejectedValue(new Error('Network error'));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const models = await service.getAvailableModels();
      expect(models.length).toBeGreaterThan(0);
      expect(models[0]).toMatch(/^gpt-/);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to fetch dynamic models'),
        expect.anything(),
      );
    });

    it('filters out non-gpt models from API response', async () => {
      mockList.mockResolvedValue({
        data: [
          { id: 'gpt-4o', created: 1_700_000_000 },
          { id: 'davinci-002', created: 1_690_000_000 },
        ],
      });

      const models = await service.getAvailableModels();
      expect(models).toEqual(['gpt-4o']);
    });
  });

  describe('describeConfiguration', () => {
    it('changes when the model changes', () => {
      const before = service.describeConfiguration();
      service.setModel('gpt-5-mini');

      expect(service.describeConfiguration()).not.toBe(before);
      expect(service.describeConfiguration()).toMatch(/^openai:gpt-5-mini:/);
    });
  });

  describe('setModel', () => {
    it('stores the model and uses it in subsequent generate calls', async () => {
      mockCreate.mockResolvedValue({
        choices: [{ message: { content: 'result' } }],
      });

      service.setModel('gpt-5-nano');
      await service.generate('prompt');

      expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-5-nano' }));
    });
  });
});

describe('OpenAiService generateWithUsage', () => {
  it('returns the reported tokens with cached input split off', async () => {
    vi.clearAllMocks();
    mockCreate.mockResolvedValue({
      model: 'gpt-4o-2024-08-06',
      choices: [{ message: { content: 'answer' } }],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        prompt_tokens_details: { cached_tokens: 40 },
      },
    });

    const generation = await new OpenAiService('key').generateWithUsage('prompt');

    expect(generation).toEqual({
      text: 'answer',
      usage: {
        model: 'gpt-4o-2024-08-06',
        inputTokens: 60,
        outputTokens: 20,
        cacheReadInputTokens: 40,
      },
      isTruncated: false,
    });
  });
});

describe('OpenAiService structured output and truncation', () => {
  const responseFormat = {
    name: 'findings',
    jsonSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env['OPENAI_MODEL'];
  });

  it('sends a strict json_schema response format and reports a length stop', async () => {
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: '{"a":' }, finish_reason: 'length' }],
    });

    const generation = await new OpenAiService('key').generateWithUsage('prompt', 'system', {
      responseFormat,
    });

    expect(generation.isTruncated).toBe(true);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'findings', schema: responseFormat.jsonSchema, strict: true },
        },
      }),
    );
  });

  it('retries without the format when the model rejects it', async () => {
    mockCreate
      .mockRejectedValueOnce({ status: 400, message: "Invalid parameter: 'response_format'" })
      .mockResolvedValueOnce({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });

    const generation = await new OpenAiService('key').generateWithUsage('prompt', 'system', {
      responseFormat,
    });

    expect(generation).toMatchObject({ text: '{}', isTruncated: false });
    expect(mockCreate.mock.calls[1]?.[0]).not.toHaveProperty('response_format');
  });

  it('does not let the format fallback use up a rate-limit retry', async () => {
    const rateLimitError = Object.assign(new Error('Rate limited'), {
      status: 429,
      headers: new Headers(),
    });
    mockCreate
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce(rateLimitError)
      .mockRejectedValueOnce({ status: 400, message: "Invalid parameter: 'response_format'" })
      .mockResolvedValueOnce({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }] });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const aiRetry = await import('./aiRetry');
    const delaySpy = vi.spyOn(aiRetry, 'delay').mockResolvedValue(undefined);

    const generation = await new OpenAiService('key').generateWithUsage('prompt', 'system', {
      responseFormat,
    });

    expect(generation.text).toBe('{}');
    expect(mockCreate).toHaveBeenCalledTimes(5);
    delaySpy.mockRestore();
    warnSpy.mockRestore();
  });
});
