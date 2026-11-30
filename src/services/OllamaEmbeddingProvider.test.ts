import { afterEach, describe, expect, it, vi } from 'vitest';

import { defaultOllamaEmbeddingModel, OllamaEmbeddingProvider } from './OllamaEmbeddingProvider';

function jsonResponse(body: unknown): Response {
  return Response.json(body);
}

describe('OllamaEmbeddingProvider', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('posts the texts to the local /api/embed endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({
        embeddings: [
          [0.1, 0.2],
          [0.3, 0.4],
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const provider = new OllamaEmbeddingProvider('nomic-embed-text', 'http://localhost:11434');

    const vectors = await provider.embed(['first', 'second']);

    expect(vectors).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);
    expect(fetchMock).toHaveBeenCalledWith('http://localhost:11434/api/embed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'nomic-embed-text', input: ['first', 'second'] }),
    });
    expect(provider.id).toBe('ollama(http://localhost:11434):nomic-embed-text');
  });

  it('sends large inputs in batches', async () => {
    const fetchMock = vi.fn((_url: string, init: { readonly body: string }) => {
      const { input } = JSON.parse(init.body) as { readonly input: ReadonlyArray<string> };
      return Promise.resolve(jsonResponse({ embeddings: input.map(() => [1]) }));
    });
    vi.stubGlobal('fetch', fetchMock);

    const vectors = await new OllamaEmbeddingProvider().embed(
      Array.from({ length: 70 }, (_, position) => `text ${position.toString()}`),
    );

    expect(vectors).toHaveLength(70);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('uses OLLAMA_EMBEDDING_MODEL, else the default model', () => {
    expect(new OllamaEmbeddingProvider().id).toContain(`:${defaultOllamaEmbeddingModel}`);
    vi.stubEnv('OLLAMA_EMBEDDING_MODEL', 'mxbai-embed-large');
    expect(new OllamaEmbeddingProvider().id).toContain(':mxbai-embed-large');
  });

  it('explains how to pull a missing model', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('model not found', { status: 404 })),
    );

    await expect(new OllamaEmbeddingProvider('nomic-embed-text').embed(['x'])).rejects.toThrow(
      /404.*model not found.*ollama pull nomic-embed-text/,
    );
  });

  it('rejects a response with the wrong number of vectors', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ embeddings: [[1]] })));

    await expect(new OllamaEmbeddingProvider().embed(['a', 'b'])).rejects.toThrow(
      'returned 1 embedding(s) for 2 text(s)',
    );
  });
});
