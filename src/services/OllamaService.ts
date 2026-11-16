import { defaultEffort, getEffortSettings } from './aiEffort';
import { type AiEffort, type AiGeneration, type AiService } from './AiService';

const defaultBaseUrl = 'http://localhost:11434';
const defaultModel = 'llama3';
const availabilityCheckTimeoutMs = 1000;

interface OllamaChatResponse {
  readonly model?: string;
  readonly message?: { readonly content?: string };
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Ollama API field
  readonly prompt_eval_count?: number;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Ollama API field
  readonly eval_count?: number;
}

interface OllamaTagsResponse {
  readonly models?: ReadonlyArray<{ readonly name?: string }>;
}

/**
 * Resolves the Ollama server URL: explicit `OLLAMA_HOST` env var, or the default
 * localhost address Ollama listens on.
 */
export function resolveOllamaBaseUrl(): string {
  return process.env['OLLAMA_HOST'] ?? defaultBaseUrl;
}

/**
 * Checks whether an Ollama server is reachable at `baseUrl` within a short timeout.
 * Used for automatic local-provider detection when no cloud API key is configured.
 */
export async function isOllamaAvailable(
  baseUrl: string = resolveOllamaBaseUrl(),
): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/api/tags`, {
      signal: AbortSignal.timeout(availabilityCheckTimeoutMs),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export class OllamaService implements AiService {
  private readonly baseUrl: string;
  private model: string;
  private effort: AiEffort = defaultEffort;

  public constructor(baseUrl: string = resolveOllamaBaseUrl()) {
    this.baseUrl = baseUrl;
    this.model = process.env['OLLAMA_MODEL'] ?? defaultModel;
  }

  public describeConfiguration(): string {
    // Each Ollama server has its own models behind a tag, so the URL is part of the identity.
    return `ollama(${this.baseUrl}):${this.model}:${this.effort}`;
  }

  public setModel(model: string): void {
    this.model = model;
  }

  public setEffort(effort: AiEffort): void {
    this.effort = effort;
  }

  public async getAvailableModels(): Promise<ReadonlyArray<string>> {
    try {
      const response = await fetch(`${this.baseUrl}/api/tags`);
      if (!response.ok) {
        throw new Error(`Ollama API error: ${String(response.status)} ${response.statusText}`);
      }
      const data = (await response.json()) as OllamaTagsResponse;
      return (data.models ?? [])
        .map((model) => model.name)
        .filter((name): name is string => name !== undefined);
    } catch (error) {
      console.warn(
        'Failed to fetch installed models from Ollama, falling back to static list.',
        error,
      );
      return ['llama3', 'codellama', 'mistral'];
    }
  }

  public async generate(prompt: string, systemPrompt?: string): Promise<string> {
    const { text } = await this.generateWithUsage(prompt, systemPrompt);
    return text;
  }

  /** Ollama runs locally, so its calls are reported with tokens but no cost. */
  public async generateWithUsage(prompt: string, systemPrompt?: string): Promise<AiGeneration> {
    const { maxTokens } = getEffortSettings(this.effort);

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: this.model,
          messages: [
            { role: 'system', content: systemPrompt ?? 'You are a helpful assistant.' },
            { role: 'user', content: prompt },
          ],
          stream: false,
          options: { num_predict: maxTokens },
        }),
      });
    } catch (error) {
      console.error(`Error reaching Ollama at ${this.baseUrl}:`, error);
      throw new Error(
        `Failed to reach Ollama at ${this.baseUrl}. Is it running? Start it with \`ollama serve\`.`,
      );
    }

    if (!response.ok) {
      const errorText = await response.text();
      console.error('Error calling Ollama API:', errorText);
      throw new Error('Failed to generate AI response');
    }

    const data = (await response.json()) as OllamaChatResponse;
    return {
      text: data.message?.content ?? '',
      usage: {
        model: data.model ?? this.model,
        inputTokens: data.prompt_eval_count ?? 0,
        outputTokens: data.eval_count ?? 0,
        isLocalModel: true,
      },
    };
  }
}
