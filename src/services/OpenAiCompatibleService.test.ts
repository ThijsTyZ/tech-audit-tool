import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { OpenAiCompatibleService } from './OpenAiCompatibleService';

const { mockCreate, mockList, mockConstructorOptions } = vi.hoisted(() => ({
  mockCreate: vi.fn(),
  mockList: vi.fn(),
  mockConstructorOptions: vi.fn(),
}));

vi.mock('openai', () => ({
  default: vi.fn(function makeOpenAiClient(options: Record<string, unknown>): {
    chat: { completions: { create: ReturnType<typeof vi.fn> } };
    models: { list: ReturnType<typeof vi.fn> };
  } {
    mockConstructorOptions(options);
    return {
      chat: { completions: { create: mockCreate } },
      models: { list: mockList },
    };
  }),
}));

describe('OpenAiCompatibleService', () => {
  let service: OpenAiCompatibleService;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env['OPENAI_COMPATIBLE_MODEL'];
    service = new OpenAiCompatibleService('compatible-key', 'https://openrouter.ai/api/v1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env['OPENAI_COMPATIBLE_MODEL'];
  });

  it('configures the OpenAI client with a custom base URL', () => {
    expect(mockConstructorOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: 'compatible-key',
        baseURL: 'https://openrouter.ai/api/v1',
      }),
    );
  });

  it('returns chat completion text', async () => {
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: 'compatible response' } }],
    });

    const result = await service.generate('Hello');
    expect(result).toBe('compatible response');
  });

  it('omits reasoning_effort for compatible endpoints', async () => {
    mockCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

    service.setEffort('high');
    await service.generate('Hello');

    const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call).not.toHaveProperty('reasoning_effort');
  });

  it('sends max_tokens instead of the OpenAI-specific max_completion_tokens', async () => {
    mockCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

    service.setEffort('high');
    await service.generate('Hello');

    const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(call['max_tokens']).toBe(16_384);
    expect(call).not.toHaveProperty('max_completion_tokens');
  });

  it('falls back to the configured model when model listing fails', async () => {
    mockList.mockRejectedValue(new Error('Network error'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const models = await service.getAvailableModels();
    expect(models).toEqual(['openai/gpt-4o']);
  });

  it('has no default model for endpoints other than OpenRouter', async () => {
    service = new OpenAiCompatibleService('compatible-key', 'https://api.mistral.ai/v1');
    mockList.mockRejectedValue(new Error('Network error'));
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(await service.getAvailableModels()).toEqual([]);
    await expect(service.generate('Hello')).rejects.toThrow('OPENAI_COMPATIBLE_MODEL');
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it('uses OPENAI_COMPATIBLE_MODEL for any endpoint', async () => {
    process.env['OPENAI_COMPATIBLE_MODEL'] = 'mistral-large-latest';
    service = new OpenAiCompatibleService('compatible-key', 'https://api.mistral.ai/v1');
    mockCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

    await service.generate('Hello');

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'mistral-large-latest' }),
    );
  });

  it('uses a model selected interactively when no default exists', async () => {
    service = new OpenAiCompatibleService('compatible-key', 'http://localhost:1234/v1');
    service.setModel('local-model');
    mockCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

    await service.generate('Hello');

    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'local-model' }));
  });

  describe('describeConfiguration', () => {
    it('includes the endpoint, so the same model name on another endpoint is a different model', () => {
      const first = new OpenAiCompatibleService('compatible-key', 'https://server-a.example/v1');
      const second = new OpenAiCompatibleService('compatible-key', 'https://server-b.example/v1');
      first.setModel('shared-name');
      second.setModel('shared-name');

      expect(first.describeConfiguration()).toContain('https://server-a.example/v1');
      expect(first.describeConfiguration()).not.toBe(second.describeConfiguration());
    });
  });
});
