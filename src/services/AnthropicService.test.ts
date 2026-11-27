import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AnthropicService } from './AnthropicService';

const { mockCreate, mockList, mockBatchCreate, mockBatchRetrieve, mockBatchResults } = vi.hoisted(
  () => ({
    mockCreate: vi.fn(),
    mockList: vi.fn(),
    mockBatchCreate: vi.fn(),
    mockBatchRetrieve: vi.fn(),
    mockBatchResults: vi.fn(),
  }),
);

vi.mock('@anthropic-ai/sdk', () => ({
  default: vi.fn(function makeAnthropicClient(): {
    messages: {
      create: ReturnType<typeof vi.fn>;
      batches: Record<string, ReturnType<typeof vi.fn>>;
    };
    models: { list: ReturnType<typeof vi.fn> };
  } {
    return {
      messages: {
        create: mockCreate,
        batches: {
          create: mockBatchCreate,
          retrieve: mockBatchRetrieve,
          results: mockBatchResults,
        },
      },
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

      service.setModel('claude-opus-5-5');
      await service.generate('test');

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'claude-opus-5-5' }),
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

      service.setModel('claude-haiku-4-5-20251001');
      service.setEffort('high');
      await service.generate('test');

      const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(call['max_tokens']).toBe(16_384);
      expect(call['thinking']).toEqual({ type: 'enabled', budget_tokens: 10_000 });
    });

    it('auto-adapts to adaptive thinking when API returns 400 requesting adaptive thinking', async () => {
      service.setModel('claude-unlisted-model');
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
      service.setModel('claude-unlisted-model');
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

    it('sends the default model when none is configured', async () => {
      mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });

      await service.generate('test');

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({ model: 'claude-sonnet-5-5' }),
      );
    });

    it('replaces an unavailable default with the newest model of its family, and says so', async () => {
      const notFoundError = Object.assign(new Error('not_found_error: model'), { status: 404 });
      mockCreate.mockRejectedValueOnce(notFoundError).mockResolvedValueOnce({
        content: [{ type: 'text', text: 'fallback response' }],
      });
      mockList.mockResolvedValue({
        data: [
          { id: 'claude-opus-6', created_at: '2027-02-01T00:00:00Z' },
          { id: 'claude-sonnet-6', created_at: '2027-01-01T00:00:00Z' },
          { id: 'claude-sonnet-5-5', created_at: '2026-06-01T00:00:00Z' },
        ],
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const result = await service.generate('test');

      expect(result).toBe('fallback response');
      expect(mockCreate.mock.calls[1]?.[0]).toMatchObject({ model: 'claude-sonnet-6' });
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('using "claude-sonnet-6"'));
    });

    it('reuses the replacement for later calls and shares one lookup between concurrent calls', async () => {
      const notFoundError = Object.assign(new Error('not_found_error: model'), { status: 404 });
      mockCreate.mockImplementation(({ model }: { model: string }) =>
        model === 'claude-sonnet-5-5'
          ? Promise.reject(notFoundError)
          : Promise.resolve({ content: [{ type: 'text', text: model }] }),
      );
      mockList.mockResolvedValue({
        data: [{ id: 'claude-sonnet-6', created_at: '2027-01-01T00:00:00Z' }],
      });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const concurrent = await Promise.all([service.generate('a'), service.generate('b')]);
      const later = await service.generate('c');

      expect([...concurrent, later]).toEqual([
        'claude-sonnet-6',
        'claude-sonnet-6',
        'claude-sonnet-6',
      ]);
      expect(mockList).toHaveBeenCalledTimes(1);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      // Two concurrent tries of the default, then the later call goes straight to the replacement.
      const defaultTries = mockCreate.mock.calls.filter(
        ([params]) => (params as { model: string }).model === 'claude-sonnet-5-5',
      );
      expect(defaultTries).toHaveLength(2);
    });

    it('does not fall back from an explicitly configured model that does not exist', async () => {
      const notFoundError = Object.assign(new Error('model: claude-retired'), { status: 404 });
      mockCreate.mockRejectedValue(notFoundError);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      service.setModel('claude-retired');

      await expect(service.generate('test')).rejects.toThrow(
        'Anthropic model "claude-retired" is not available',
      );
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(mockList).not.toHaveBeenCalled();
    });

    it('does not fall back from ANTHROPIC_MODEL either', async () => {
      process.env['ANTHROPIC_MODEL'] = 'claude-retired';
      mockCreate.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(service.generate('test')).rejects.toThrow('"claude-retired" is not available');
      expect(mockCreate).toHaveBeenCalledTimes(1);
    });

    it('does not retry a 400 such as a prompt that is too long on another model', async () => {
      const tooLongError = Object.assign(
        new Error('prompt is too long: 1200000 tokens > 1000000'),
        {
          status: 400,
        },
      );
      mockCreate.mockRejectedValue(tooLongError);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(service.generate('test')).rejects.toThrow('prompt is too long');
      expect(mockCreate).toHaveBeenCalledTimes(1);
      expect(mockList).not.toHaveBeenCalled();
    });

    it('throws immediately on server errors without trying another model', async () => {
      const serverError = Object.assign(new Error('Internal server error'), { status: 500 });

      mockCreate.mockRejectedValue(serverError);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(service.generate('test')).rejects.toThrow('Internal server error');
      expect(mockCreate).toHaveBeenCalledTimes(1);
    });

    it('fails clearly when the default is unavailable and no replacement exists', async () => {
      mockCreate.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
      mockList.mockResolvedValue({ data: [] });
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(service.generate('test')).rejects.toThrow(
        'The default Anthropic model "claude-sonnet-5-5" is not available',
      );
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
          { id: 'claude-haiku-4-5-20251001', created_at: '2024-01-01T00:00:00Z' },
          { id: 'claude-sonnet-5-5', created_at: '2024-06-20T00:00:00Z' },
          { id: 'gpt-4o', created_at: '2024-05-01T00:00:00Z' },
        ],
      });

      const models = await service.getAvailableModels();
      expect(models).toContain('claude-sonnet-5-5');
      expect(models).toContain('claude-haiku-4-5-20251001');
      expect(models).not.toContain('gpt-4o');
      // Newer model should come first
      expect(models.indexOf('claude-sonnet-5-5')).toBeLessThan(
        models.indexOf('claude-haiku-4-5-20251001'),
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
          { id: 'claude-opus-5-5', created_at: '2024-02-29T00:00:00Z' },
          { id: 'other-model-v1', created_at: '2024-03-01T00:00:00Z' },
        ],
      });

      const models = await service.getAvailableModels();
      expect(models).toEqual(['claude-opus-5-5']);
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

    it('distinguishes the implicit default from the same model pinned explicitly', () => {
      const implicitDefault = service.describeConfiguration();
      service.setModel('claude-sonnet-5-5');

      expect(implicitDefault).toBe('anthropic:default(claude-sonnet-5-5):low');
      expect(service.describeConfiguration()).toBe('anthropic:claude-sonnet-5-5:low');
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

async function* batchResultsOf(entries: ReadonlyArray<unknown>): AsyncGenerator {
  for (const entry of entries) yield await Promise.resolve(entry);
}

describe('AnthropicService prompt caching and batch mode', () => {
  const message = {
    model: 'claude-opus-5-5',
    content: [{ type: 'text', text: 'answer' }],
    stop_reason: 'end_turn',
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cache_read_input_tokens: 900,
      cache_creation_input_tokens: 0,
    },
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('marks the shared context and the system prompt as cache breakpoints', async () => {
    mockCreate.mockResolvedValue(message);

    await new AnthropicService('key').generateWithUsage('prompt', 'system', {
      sharedContext: 'project overview',
    });

    const params = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(params['system']).toEqual([
      { type: 'text', text: 'project overview', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'system', cache_control: { type: 'ephemeral' } },
    ]);
  });

  it('keeps a plain system prompt without shared context', async () => {
    mockCreate.mockResolvedValue(message);

    await new AnthropicService('key').generateWithUsage('prompt', 'system');

    const params = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(params['system']).toBe('system');
  });

  it('returns the same generation through the batch API, marked as a batch call', async () => {
    mockCreate.mockResolvedValue(message);
    const direct = await new AnthropicService('key').generateWithUsage('prompt', 'system');

    mockBatchCreate.mockResolvedValue({ id: 'batch_1', processing_status: 'in_progress' });
    mockBatchRetrieve.mockResolvedValue({ id: 'batch_1', processing_status: 'ended' });
    mockBatchResults.mockResolvedValue(
      batchResultsOf([{ custom_id: 'request-1', result: { type: 'succeeded', message } }]),
    );
    const service = new AnthropicService('key', { collectWindowMs: 0, pollIntervalMs: 0 });
    service.enableBatchMode();
    const batched = await service.generateWithUsage('prompt', 'system');

    expect(mockCreate).toHaveBeenCalledTimes(1);
    const batchRequests = (mockBatchCreate.mock.calls[0]?.[0] as { requests: Array<unknown> })
      .requests;
    expect(batchRequests).toEqual([
      { custom_id: 'request-1', params: mockCreate.mock.calls[0]?.[0] as unknown },
    ]);
    expect(batched).toEqual({
      ...direct,
      ...(direct.usage === undefined ? {} : { usage: { ...direct.usage, isBatch: true } }),
    });
  });

  it('adapts to a 400 from a batch request like on a direct call', async () => {
    mockBatchCreate
      .mockResolvedValueOnce({ id: 'batch_1', processing_status: 'ended' })
      .mockResolvedValueOnce({ id: 'batch_2', processing_status: 'ended' });
    mockBatchResults
      .mockResolvedValueOnce(
        batchResultsOf([
          {
            custom_id: 'request-1',
            result: {
              type: 'errored',
              error: {
                type: 'error',
                error: { type: 'invalid_request_error', message: 'output_config.format: bad' },
              },
            },
          },
        ]),
      )
      .mockResolvedValueOnce(
        batchResultsOf([{ custom_id: 'request-2', result: { type: 'succeeded', message } }]),
      );
    const service = new AnthropicService('key', { collectWindowMs: 0, pollIntervalMs: 0 });
    service.enableBatchMode();

    const generation = await service.generateWithUsage('prompt', 'system', {
      responseFormat: {
        name: 'findings',
        jsonSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
      },
    });

    expect(generation.text).toBe('answer');
    const retried = (
      mockBatchCreate.mock.calls[1]?.[0] as {
        requests: Array<{ params: Record<string, unknown> }>;
      }
    ).requests[0]?.params;
    expect(retried?.['output_config']).toBeUndefined();
  });
});
