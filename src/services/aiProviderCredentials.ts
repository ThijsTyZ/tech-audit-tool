export interface AiKeyOptions {
  readonly anthropicKey?: string;
  readonly openaiKey?: string;
  readonly grokKey?: string;
  readonly geminiKey?: string;
  readonly openAiCompatibleKey?: string;
  readonly azureOpenAiKey?: string;
}

export interface OpenAiCompatibleCredentials {
  readonly apiKey: string;
  readonly baseUrl: string;
}

export interface AzureOpenAiCredentials {
  readonly apiKey: string;
  readonly endpoint: string;
}

/**
 * Returns the first value that is set and not blank. GitHub Actions passes unset inputs as empty
 * strings, so `??` alone would let an empty value mask a configured fallback.
 */
export function firstNonBlank(...values: ReadonlyArray<string | undefined>): string | undefined {
  return values.find((value) => value !== undefined && value.trim() !== '');
}

/**
 * Local servers such as LM Studio accept unauthenticated requests, but the OpenAI client refuses
 * to start without a non-empty key, so a harmless placeholder is sent instead.
 */
const unauthenticatedApiKeyPlaceholder = 'not-needed';

export function resolveOpenAiCompatibleCredentials(
  options: AiKeyOptions,
): OpenAiCompatibleCredentials | undefined {
  const baseUrl = firstNonBlank(process.env['OPENAI_COMPATIBLE_BASE_URL']);
  if (baseUrl === undefined) {
    return undefined;
  }
  return {
    apiKey:
      firstNonBlank(options.openAiCompatibleKey, process.env['OPENAI_COMPATIBLE_API_KEY']) ??
      unauthenticatedApiKeyPlaceholder,
    baseUrl: baseUrl.replace(/\/$/, ''),
  };
}

export function resolveAzureOpenAiCredentials(
  options: AiKeyOptions,
): AzureOpenAiCredentials | undefined {
  const apiKey = firstNonBlank(options.azureOpenAiKey, process.env['AZURE_OPENAI_API_KEY']);
  const rawEndpoint = firstNonBlank(process.env['AZURE_OPENAI_ENDPOINT']);
  if (apiKey === undefined || rawEndpoint === undefined) {
    return undefined;
  }
  const trimmed = rawEndpoint.replace(/\/$/, '');
  const endpoint = trimmed.endsWith('/openai/v1') ? trimmed : `${trimmed}/openai/v1`;
  return { apiKey, endpoint };
}

export function resolveGeminiApiKeyFromOptions(options: AiKeyOptions): string | undefined {
  return firstNonBlank(
    options.geminiKey,
    process.env['GEMINI_API_KEY'],
    process.env['GOOGLE_API_KEY'],
  );
}

export function hasAnyCloudAiCredentials(options: AiKeyOptions): boolean {
  return (
    firstNonBlank(
      options.anthropicKey,
      process.env['ANTHROPIC_API_KEY'],
      options.openaiKey,
      process.env['OPENAI_API_KEY'],
      options.grokKey,
      process.env['XAI_API_KEY'],
      resolveGeminiApiKeyFromOptions(options),
    ) !== undefined ||
    resolveAzureOpenAiCredentials(options) !== undefined ||
    resolveOpenAiCompatibleCredentials(options) !== undefined
  );
}
