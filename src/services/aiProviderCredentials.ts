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

export function resolveOpenAiCompatibleCredentials(
  options: AiKeyOptions,
): OpenAiCompatibleCredentials | undefined {
  const apiKey = options.openAiCompatibleKey ?? process.env['OPENAI_COMPATIBLE_API_KEY'];
  const baseUrl = process.env['OPENAI_COMPATIBLE_BASE_URL'];
  if (apiKey === undefined || apiKey === '' || baseUrl === undefined || baseUrl.trim() === '') {
    return undefined;
  }
  return {
    apiKey,
    baseUrl: baseUrl.replace(/\/$/, ''),
  };
}

export function resolveAzureOpenAiCredentials(
  options: AiKeyOptions,
): AzureOpenAiCredentials | undefined {
  const apiKey = options.azureOpenAiKey ?? process.env['AZURE_OPENAI_API_KEY'];
  const rawEndpoint = process.env['AZURE_OPENAI_ENDPOINT'];
  if (
    apiKey === undefined ||
    apiKey === '' ||
    rawEndpoint === undefined ||
    rawEndpoint.trim() === ''
  ) {
    return undefined;
  }
  const trimmed = rawEndpoint.replace(/\/$/, '');
  const endpoint = trimmed.endsWith('/openai/v1') ? trimmed : `${trimmed}/openai/v1`;
  return { apiKey, endpoint };
}

export function resolveGeminiApiKeyFromOptions(options: AiKeyOptions): string | undefined {
  const apiKey =
    options.geminiKey ?? process.env['GEMINI_API_KEY'] ?? process.env['GOOGLE_API_KEY'];
  if (apiKey === undefined || apiKey === '') {
    return undefined;
  }
  return apiKey;
}

export function hasAnyCloudAiCredentials(options: AiKeyOptions): boolean {
  return Boolean(
    options.anthropicKey ??
    process.env['ANTHROPIC_API_KEY'] ??
    options.openaiKey ??
    process.env['OPENAI_API_KEY'] ??
    options.grokKey ??
    process.env['XAI_API_KEY'] ??
    resolveGeminiApiKeyFromOptions(options) ??
    resolveAzureOpenAiCredentials(options) ??
    resolveOpenAiCompatibleCredentials(options),
  );
}
