import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AnthropicService } from './AnthropicService';

const { mockCreate, mockList } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockList: vi.fn(),
}));

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn(function makeAnthropicClient(): {
    messages: { create: ReturnType<typeof vi.fn> };
    models: { list: ReturnType<typeof vi.fn> };
  } {
    return {
      messages: { create: mockCreate },
      models: { list: mockList },
    };
  }),
}));

describe('AnthropicService', () => {
  let service: AnthropicService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new AnthropicService('test-api-key');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env['ANTHROPIC_MODEL'];
  });

  describe('generate', () => {
    it('returns text content from successful API call', async () => {
      mockCreate.mockResolvedValue({
        content: [{ type: 'text', text: 'Generated response' }],
      });

      const result = await service.generate('Hello');
      expect(result).toBe('Generated response');
    });

    it('returns empty string when response has no text content block', async () => {
      mockCreate.mockResolvedValue({ content: [] });

      const result = await service.generate('Hello');
      expect(result).toBe('');
    });

    it('passes system prompt to the API when provided', async () => {
      mockCreate.mockResolvedValue({
        content: [{ type: 'text', text: 'ok' }],
      });

      await service.generate('user prompt', 'system instructions');

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({ system: 'system instructions' }),
      );
    });

    it('omits system field when no system prompt is provided', async () => {
      mockCreate.mockResolvedValue({
        content: [{ type: 'text', text: 'ok' }],
      });

      await service.generate('user prompt');

      const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(call).not.toHaveProperty('system');
    });

    it('uses configured model set via setModel', async () => {
      mockCreate.mockResolvedValue({
        content: [{ type: 'text', text: 'ok' }],
      });

      service.setModel('claude-3-opus-20240229');
      await service.generate('test');

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'claude-3-opus-20240229' }),
      );
    });

    it('uses the base output budget and no thinking at default (low) effort', async () => {
      mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });

      await service.generate('test');

      const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(call['max_tokens']).toBe(4096);
      expect(call).not.toHaveProperty('thinking');
    });

    it('enables adaptive thinking and output_config for high effort on modern models', async () => {
      mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });

      service.setEffort('high');
      await service.generate('test');

      const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(call['max_tokens']).toBe(16_384);
      expect(call['thinking']).toEqual({ type: 'adaptive' });
      expect(call['output_config']).toEqual({ effort: 'high' });
    });

    it('enables budget thinking for high effort on legacy models', async () => {
      mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });

      service.setModel('claude-3-7-sonnet-20250219');
      service.setEffort('high');
      await service.generate('test');

      const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(call['max_tokens']).toBe(16_384);
      expect(call['thinking']).toEqual({ type: 'enabled', budget_tokens: 10_000 });
    });

    it('auto-adapts to adaptive thinking when API returns 400 requesting adaptive thinking', async () => {
      service.setModel('claude-3-7-sonnet-20250219');
      service.setEffort('high');

      const adaptiveError = Object.assign(
        new Error(
          '"thinking.type.enabled" is not supported for this model. Use "thinking.type.adaptive" and "output_config.effort" to control thinking behavior.',
        ),
        { status: 400 },
      );

      mockCreate.mockRejectedValueOnce(adaptiveError).mockResolvedValueOnce({
        content: [{ type: 'text', text: 'adapted response' }],
      });

      const result = await service.generate('test');
      expect(result).toBe('adapted response');
      expect(mockCreate).toHaveBeenCalledTimes(2);

      const secondCall = mockCreate.mock.calls[1]?.[0] as Record<string, unknown>;
      expect(secondCall['thinking']).toEqual({ type: 'adaptive' });
      expect(secondCall['output_config']).toEqual({ effort: 'high' });
    });

    it('auto-adapts to disabled thinking when model does not support thinking', async () => {
      service.setModel('claude-3-5-haiku-20241022');
      service.setEffort('high');

      const noThinkingError = Object.assign(new Error('thinking is not supported for this model'), {
        status: 400,
      });

      mockCreate.mockRejectedValueOnce(noThinkingError).mockResolvedValueOnce({
        content: [{ type: 'text', text: 'no thinking response' }],
      });

      const result = await service.generate('test');
      expect(result).toBe('no thinking response');
      expect(mockCreate).toHaveBeenCalledTimes(2);

      const secondCall = mockCreate.mock.calls[1]?.[0] as Record<string, unknown>;
      expect(secondCall).not.toHaveProperty('thinking');
    });

    it('uses ANTHROPIC_MODEL environment variable when set', async () => {
      process.env['ANTHROPIC_MODEL'] = 'claude-env-model';
      service = new AnthropicService('test-api-key');
      mockCreate.mockResolvedValue({
        content: [{ type: 'text', text: 'ok' }],
      });

      await service.generate('test');

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'claude-env-model' }),
      );
    });

    it('falls back to next model on 404 error', async () => {
      const notFoundError = Object.assign(new Error('Model not found'), { status: 404 });

      mockCreate.mockRejectedValueOnce(notFoundError).mockResolvedValueOnce({
        content: [{ type: 'text', text: 'fallback response' }],
      });

      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const result = await service.generate('test');
      expect(result).toBe('fallback response');
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('fallback'));
    });

    it('falls back to next model on 400 error when not related to thinking', async () => {
      const badRequestError = Object.assign(new Error('Invalid parameter xyz'), { status: 400 });

      mockCreate.mockRejectedValueOnce(badRequestError).mockResolvedValueOnce({
        content: [{ type: 'text', text: 'ok' }],
      });

      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const result = await service.generate('test');
      expect(result).toBe('ok');
    });

    it('throws immediately on non-404/400 errors without retrying model', async () => {
      const serverError = Object.assign(new Error('Internal server error'), { status: 500 });

      mockCreate.mockRejectedValue(serverError);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(service.generate('test')).rejects.toThrow('Internal server error');
      expect(mockCreate).toHaveBeenCalledTimes(1);
    });

    it('throws with aggregated message when all models fail', async () => {
      const notFoundError = Object.assign(new Error('Model not found'), { status: 404 });

      mockCreate.mockRejectedValue(notFoundError);
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(service.generate('test')).rejects.toThrow('All models failed');
    });

    it('retries on 429 rate limit error and eventually succeeds', async () => {
      const rateLimitError = Object.assign(new Error('Rate limited'), {
        status: 429,
        headers: new Headers(),
      });

      mockCreate.mockRejectedValueOnce(rateLimitError).mockResolvedValueOnce({
        content: [{ type: 'text', text: 'success after retry' }],
      });

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      // Override delay to avoid actual waiting in tests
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

      // Always reject with rate limit error
      mockCreate.mockRejectedValue(rateLimitError);

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const aiRetry = await import('./aiRetry');
      vi.spyOn(aiRetry, 'delay').mockResolvedValue(undefined);

      await expect(service.generate('test')).rejects.toThrow();
    });
  });

  describe('getAvailableModels', () => {
    it('returns sorted Claude models from the API', async () => {
      mockList.mockResolvedValue({
        data: [
          { id: 'claude-3-haiku-20240307', created_at: '2024-01-01T00:00:00Z' },
          { id: 'claude-3-5-sonnet-20240620', created_at: '2024-06-20T00:00:00Z' },
          { id: 'gpt-4o', created_at: '2024-05-01T00:00:00Z' },
        ],
      });

      const models = await service.getAvailableModels();
      expect(models).toContain('claude-3-5-sonnet-20240620');
      expect(models).toContain('claude-3-haiku-20240307');
      expect(models).not.toContain('gpt-4o');
      // Newer model should come first
      expect(models.indexOf('claude-3-5-sonnet-20240620')).toBeLessThan(
        models.indexOf('claude-3-haiku-20240307'),
      );
    });

    it('returns fallback static list when API call fails', async () => {
      mockList.mockRejectedValue(new Error('Network error'));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const models = await service.getAvailableModels();
      expect(models.length).toBeGreaterThan(0);
      expect(models[0]).toMatch(/^claude-/);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to fetch dynamic models'),
        expect.anything(),
      );
    });

    it('filters out non-claude models from API response', async () => {
      mockList.mockResolvedValue({
        data: [
          { id: 'claude-3-opus-20240229', created_at: '2024-02-29T00:00:00Z' },
          { id: 'other-model-v1', created_at: '2024-03-01T00:00:00Z' },
        ],
      });

      const models = await service.getAvailableModels();
      expect(models).toEqual(['claude-3-opus-20240229']);
    });
  });

  describe('describeConfiguration', () => {
    it('names the provider, the model and the effort', () => {
      service.setModel('claude-opus-5');
      service.setEffort('high');

      expect(service.describeConfiguration()).toBe('anthropic:claude-opus-5:high');
    });

    it('falls back to ANTHROPIC_MODEL when no model was set', () => {
      process.env['ANTHROPIC_MODEL'] = 'claude-env-model';

      expect(service.describeConfiguration()).toMatch(/^anthropic:claude-env-model:/);
    });
  });

  describe('setModel', () => {
    it('stores the model and uses it in subsequent generate calls', async () => {
      mockCreate.mockResolvedValue({
        content: [{ type: 'text', text: 'result' }],
      });

      service.setModel('claude-custom-model');
      await service.generate('prompt');

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'claude-custom-model' }),
      );
    });
  });
});

describe('AnthropicService generateWithUsage', () => {
  it('returns the tokens of the model that answered', async () => {
    vi.clearAllMocks();
    mockCreate.mockResolvedValue({
      model: 'claude-opus-5-5',
      content: [{ type: 'text', text: 'answer' }],
      usage: {
        input_tokens: 120,
        output_tokens: 30,
        cache_read_input_tokens: null,
        cache_creation_input_tokens: 5,
      },
    });

    const generation = await new AnthropicService('key').generateWithUsage('prompt');

    expect(generation).toEqual({
      text: 'answer',
      usage: {
        model: 'claude-opus-5-5',
        inputTokens: 120,
        outputTokens: 30,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 5,
      },
      isTruncated: false,
    });
  });
});

describe('AnthropicService structured output and truncation', () => {
  const responseFormat = {
    name: 'findings',
    jsonSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('sends the response format as output_config.format and reports a max_tokens stop', async () => {
    mockCreate.mockResolvedValue({
      content: [{ type: 'text', text: '{"a":' }],
      stop_reason: 'max_tokens',
    });

    const generation = await new AnthropicService('key').generateWithUsage('prompt', 'system', {
      responseFormat,
    });

    expect(generation.isTruncated).toBe(true);
    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        max_tokens: 4096,
        output_config: { format: { type: 'json_schema', schema: responseFormat.jsonSchema } },
      }),
    );
  });

  it('raises the output-token limit for a retry, capped for non-streaming requests', async () => {
    mockCreate.mockResolvedValue({
      content: [{ type: 'text', text: '{}' }],
      stop_reason: 'end_turn',
    });
    const service = new AnthropicService('key');
    service.setEffort('high');

    const generation = await service.generateWithUsage('prompt', 'system', {
      outputTokenFactor: 2,
    });

    expect(generation.isTruncated).toBe(false);
    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ max_tokens: 20_000 }));
  });

  it('retries without the format when the model rejects structured output', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockCreate
      .mockRejectedValueOnce({
        status: 400,
        message: 'output_config.format: structured outputs are not supported by this model',
      })
      .mockResolvedValueOnce({ content: [{ type: 'text', text: '{}' }], stop_reason: 'end_turn' });

    const generation = await new AnthropicService('key').generateWithUsage('prompt', 'system', {
      responseFormat,
    });

    expect(generation.text).toBe('{}');
    expect(mockCreate).toHaveBeenCalledTimes(2);
    expect(mockCreate.mock.calls[1]?.[0]).not.toHaveProperty('output_config');
  });
});
