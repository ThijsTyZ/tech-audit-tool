import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { isOllamaAvailable, OllamaService, resolveOllamaBaseUrl } from './OllamaService';

describe('OllamaService', () => {
  let service: OllamaService;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env['OLLAMA_HOST'];
    delete process.env['OLLAMA_MODEL'];
    service = new OllamaService();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['OLLAMA_HOST'];
    delete process.env['OLLAMA_MODEL'];
  });

  describe('resolveOllamaBaseUrl', () => {
    it('defaults to http://localhost:11434', () => {
      expect(resolveOllamaBaseUrl()).toBe('http://localhost:11434');
    });

    it('uses OLLAMA_HOST when set', () => {
      process.env['OLLAMA_HOST'] = 'http://my-host:11434';
      expect(resolveOllamaBaseUrl()).toBe('http://my-host:11434');
    });
  });

  describe('isOllamaAvailable', () => {
    it('returns true when the server responds ok', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));
      await expect(isOllamaAvailable('http://localhost:11434')).resolves.toBe(true);
    });

    it('returns false when the server responds with an error status', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));
      await expect(isOllamaAvailable('http://localhost:11434')).resolves.toBe(false);
    });

    it('returns false when the request throws (server not running)', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
      await expect(isOllamaAvailable('http://localhost:11434')).resolves.toBe(false);
    });
  });

  describe('generate', () => {
    it('returns message content from a successful chat call', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: (): Promise<unknown> =>
          Promise.resolve({ message: { role: 'assistant', content: 'Ollama says hi' } }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const result = await service.generate('Hello');
      expect(result).toBe('Ollama says hi');
    });

    it('returns empty string when message content is missing', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: (): Promise<unknown> => Promise.resolve({}),
        }),
      );

      const result = await service.generate('Hello');
      expect(result).toBe('');
    });

    it('posts to the /api/chat endpoint with the configured model and messages', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: (): Promise<unknown> =>
          Promise.resolve({ message: { role: 'assistant', content: 'ok' } }),
      });
      vi.stubGlobal('fetch', fetchMock);

      service.setModel('codellama');
      await service.generate('user prompt', 'Be helpful.');

      expect(fetchMock).toHaveBeenCalledWith(
        'http://localhost:11434/api/chat',
        expect.objectContaining({
          method: 'POST',
        }),
      );
      const call = fetchMock.mock.calls[0]?.[1] as { body: string };
      const body = JSON.parse(call.body) as {
        model: string;
        // eslint-disable-next-line @typescript-eslint/naming-convention -- Ollama API field name
        stream: boolean;
        messages: ReadonlyArray<{ role: string; content: string }>;
      };
      expect(body.model).toBe('codellama');
      expect(body.stream).toBe(false);
      expect(body.messages).toEqual([
        { role: 'system', content: 'Be helpful.' },
        { role: 'user', content: 'user prompt' },
      ]);
    });

    it('uses default system prompt when none is provided', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: (): Promise<unknown> =>
          Promise.resolve({ message: { role: 'assistant', content: 'ok' } }),
      });
      vi.stubGlobal('fetch', fetchMock);

      await service.generate('test');

      const call = fetchMock.mock.calls[0]?.[1] as { body: string };
      const body = JSON.parse(call.body) as {
        messages: ReadonlyArray<{ role: string; content: string }>;
      };
      expect(body.messages[0]).toEqual({
        role: 'system',
        content: 'You are a helpful assistant.',
      });
    });

    it('uses OLLAMA_MODEL environment variable when set at construction', async () => {
      process.env['OLLAMA_MODEL'] = 'mistral';
      service = new OllamaService();
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: (): Promise<unknown> =>
          Promise.resolve({ message: { role: 'assistant', content: 'ok' } }),
      });
      vi.stubGlobal('fetch', fetchMock);

      await service.generate('test');

      const call = fetchMock.mock.calls[0]?.[1] as { body: string };
      const body = JSON.parse(call.body) as { model: string };
      expect(body.model).toBe('mistral');
    });

    it('defaults to llama3 when no OLLAMA_MODEL env var is set', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: (): Promise<unknown> =>
          Promise.resolve({ message: { role: 'assistant', content: 'ok' } }),
      });
      vi.stubGlobal('fetch', fetchMock);

      await service.generate('test');

      const call = fetchMock.mock.calls[0]?.[1] as { body: string };
      const body = JSON.parse(call.body) as { model: string };
      expect(body.model).toBe('llama3');
    });

    it('throws a descriptive error when the server is unreachable', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(service.generate('test')).rejects.toThrow(/Failed to reach Ollama/);
    });

    it('throws when the API responds with a non-ok status', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          text: (): Promise<string> => Promise.resolve('model not found'),
        }),
      );
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await expect(service.generate('test')).rejects.toThrow('Failed to generate AI response');
    });
  });

  describe('getAvailableModels', () => {
    it('returns installed model names from the API', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: (): Promise<unknown> =>
            Promise.resolve({
              models: [{ name: 'llama3:latest' }, { name: 'codellama:latest' }],
            }),
        }),
      );

      const models = await service.getAvailableModels();
      expect(models).toEqual(['llama3:latest', 'codellama:latest']);
    });

    it('returns fallback static list when the API call fails', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network error')));
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const models = await service.getAvailableModels();
      expect(models.length).toBeGreaterThan(0);
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('Failed to fetch installed models'),
        expect.anything(),
      );
    });

    it('returns fallback static list when the API responds with an error status', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 500,
          statusText: 'Internal Server Error',
        }),
      );
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const models = await service.getAvailableModels();
      expect(models).toEqual(['llama3', 'codellama', 'mistral']);
    });
  });

  describe('describeConfiguration', () => {
    it('includes the server URL, so the same tag on another server is a different model', () => {
      const first = new OllamaService('http://host-a:11434');
      const second = new OllamaService('http://host-b:11434');

      expect(first.describeConfiguration()).toContain('http://host-a:11434');
      expect(first.describeConfiguration()).not.toBe(second.describeConfiguration());
    });
  });

  describe('setModel', () => {
    it('stores the model and uses it in subsequent generate calls', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: (): Promise<unknown> =>
          Promise.resolve({ message: { role: 'assistant', content: 'ok' } }),
      });
      vi.stubGlobal('fetch', fetchMock);

      service.setModel('mistral');
      await service.generate('prompt');

      const call = fetchMock.mock.calls[0]?.[1] as { body: string };
      const body = JSON.parse(call.body) as { model: string };
      expect(body.model).toBe('mistral');
    });
  });
});

describe('OllamaService generateWithUsage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('reports the tokens of a local model, which cost nothing', async () => {
    delete process.env['OLLAMA_MODEL'];
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: (): Promise<unknown> =>
          Promise.resolve({
            model: 'llama3:8b',
            message: { content: 'answer' },
            prompt_eval_count: 26,
            eval_count: 290,
          }),
      }),
    );

    const generation = await new OllamaService().generateWithUsage('prompt');

    expect(generation).toEqual({
      text: 'answer',
      usage: { model: 'llama3:8b', inputTokens: 26, outputTokens: 290, isLocalModel: true },
    });
  });
});
