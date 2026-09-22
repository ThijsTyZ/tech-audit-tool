import { afterEach, describe, expect, it } from 'vitest';

import {
  resolveAzureOpenAiCredentials,
  resolveOpenAiCompatibleCredentials,
  resolveGeminiApiKeyFromOptions,
} from './aiProviderCredentials';

describe('aiProviderCredentials', () => {
  afterEach(() => {
    delete process.env['OPENAI_COMPATIBLE_API_KEY'];
    delete process.env['OPENAI_COMPATIBLE_BASE_URL'];
    delete process.env['AZURE_OPENAI_API_KEY'];
    delete process.env['AZURE_OPENAI_ENDPOINT'];
    delete process.env['GEMINI_API_KEY'];
    delete process.env['GOOGLE_API_KEY'];
  });

  describe('resolveOpenAiCompatibleCredentials', () => {
    it('returns credentials when key and base URL are set', () => {
      process.env['OPENAI_COMPATIBLE_API_KEY'] = 'key';
      process.env['OPENAI_COMPATIBLE_BASE_URL'] = 'https://api.mistral.ai/v1/';

      const credentials = resolveOpenAiCompatibleCredentials({});
      expect(credentials).toEqual({
        apiKey: 'key',
        baseUrl: 'https://api.mistral.ai/v1',
      });
    });

    it('returns undefined when base URL is missing', () => {
      process.env['OPENAI_COMPATIBLE_API_KEY'] = 'key';

      expect(resolveOpenAiCompatibleCredentials({})).toBeUndefined();
    });
  });

  describe('resolveAzureOpenAiCredentials', () => {
    it('appends /openai/v1 when the endpoint is a resource root', () => {
      process.env['AZURE_OPENAI_API_KEY'] = 'azure-key';
      process.env['AZURE_OPENAI_ENDPOINT'] = 'https://my-resource.openai.azure.com';

      const credentials = resolveAzureOpenAiCredentials({});
      expect(credentials?.endpoint).toBe('https://my-resource.openai.azure.com/openai/v1');
    });

    it('keeps endpoint unchanged when it already includes /openai/v1', () => {
      process.env['AZURE_OPENAI_API_KEY'] = 'azure-key';
      process.env['AZURE_OPENAI_ENDPOINT'] = 'https://my-resource.openai.azure.com/openai/v1';

      const credentials = resolveAzureOpenAiCredentials({});
      expect(credentials?.endpoint).toBe('https://my-resource.openai.azure.com/openai/v1');
    });
  });

  describe('resolveGeminiApiKeyFromOptions', () => {
    it('prefers GEMINI_API_KEY over GOOGLE_API_KEY', () => {
      process.env['GEMINI_API_KEY'] = 'gemini-key';
      process.env['GOOGLE_API_KEY'] = 'google-key';

      expect(resolveGeminiApiKeyFromOptions({})).toBe('gemini-key');
    });
  });
});
