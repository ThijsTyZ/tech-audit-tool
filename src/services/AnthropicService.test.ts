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

    it('enables thinking and a larger output budget for high effort', async () => {
      mockCreate.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });

      service.setEffort('high');
      await service.generate('test');

      const call = mockCreate.mock.calls[0]?.[0] as Record<string, unknown>;
      expect(call['max_tokens']).toBe(16_384);
      expect(call['thinking']).toEqual({ type: 'enabled', budget_tokens: 10_000 });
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

    it('falls back to next model on 400 error', async () => {
      const badRequestError = Object.assign(new Error('Bad request'), { status: 400 });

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
