import { resolveOllamaBaseUrl } from './OllamaService';

/** Turns texts into embedding vectors, one per text and in the same order. */
export interface EmbeddingProvider {
  /**
   * Identifies the provider and model. Vectors from different models are not comparable, so a
   * stored index built by another provider is rebuilt.
   */
  readonly id: string;
  readonly embed: (texts: ReadonlyArray<string>) => Promise<ReadonlyArray<ReadonlyArray<number>>>;
}

/** A small, widely available Ollama embedding model (`ollama pull nomic-embed-text`). */
export const defaultOllamaEmbeddingModel = 'nomic-embed-text';

/** Texts sent per request, so a large project does not become one huge request. */
const batchSize = 32;

interface OllamaEmbedResponse {
  readonly embeddings?: ReadonlyArray<ReadonlyArray<number>>;
}

function isVector(value: unknown): value is ReadonlyArray<number> {
  return (
    Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === 'number')
  );
}

/**
 * Embeddings from a local Ollama server (`/api/embed`): nothing leaves the machine. The model
 * comes from `OLLAMA_EMBEDDING_MODEL`, else {@link defaultOllamaEmbeddingModel}; the server
 * from `OLLAMA_HOST`, as for {@link OllamaService}.
 */
export class OllamaEmbeddingProvider implements EmbeddingProvider {
  public readonly id: string;
  private readonly baseUrl: string;
  private readonly model: string;

  public constructor(
    model: string = process.env['OLLAMA_EMBEDDING_MODEL'] ?? defaultOllamaEmbeddingModel,
    baseUrl: string = resolveOllamaBaseUrl(),
  ) {
    this.model = model;
    this.baseUrl = baseUrl;
    this.id = `ollama(${baseUrl}):${model}`;
  }

  public async embed(texts: ReadonlyArray<string>): Promise<ReadonlyArray<ReadonlyArray<number>>> {
    const vectors: Array<ReadonlyArray<number>> = [];
    for (let start = 0; start < texts.length; start += batchSize) {
      vectors.push(...(await this.embedBatch(texts.slice(start, start + batchSize))));
    }
    return vectors;
  }

  private async embedBatch(
    texts: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<ReadonlyArray<number>>> {
    const response = await fetch(`${this.baseUrl}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.model, input: texts }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      const detail = body.trim();
      const suffix = detail === '' ? '' : ` (${detail})`;
      throw new Error(
        `Ollama embeddings failed: ${response.status.toString()} ${response.statusText}${suffix}. ` +
          `Is the model pulled? Run \`ollama pull ${this.model}\`.`,
      );
    }
    const data = (await response.json()) as OllamaEmbedResponse;
    const embeddings = data.embeddings ?? [];
    if (embeddings.length !== texts.length || !embeddings.every((vector) => isVector(vector))) {
      throw new Error(
        `Ollama returned ${embeddings.length.toString()} embedding(s) for ${texts.length.toString()} text(s).`,
      );
    }
    return embeddings;
  }
}
