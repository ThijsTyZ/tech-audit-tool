import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AzureOpenAiService } from './AzureOpenAiService';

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

describe('AzureOpenAiService', () => {
  let service: AzureOpenAiService;

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env['AZURE_OPENAI_DEPLOYMENT'];
    service = new AzureOpenAiService('azure-key', 'https://my-resource.openai.azure.com/openai/v1');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env['AZURE_OPENAI_DEPLOYMENT'];
  });

  it('configures the OpenAI client for Azure OpenAI', () => {
    expect(mockConstructorOptions).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: 'azure-key',
        baseURL: 'https://my-resource.openai.azure.com/openai/v1',
      }),
    );
  });

  it('uses the deployment name as the model', async () => {
    process.env['AZURE_OPENAI_DEPLOYMENT'] = 'my-gpt-4o-deployment';
    service = new AzureOpenAiService('azure-key', 'https://my-resource.openai.azure.com/openai/v1');
    mockCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

    await service.generate('test');

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'my-gpt-4o-deployment' }),
    );
  });

  it('falls back to the default deployment when the deployment env var is blank', async () => {
    process.env['AZURE_OPENAI_DEPLOYMENT'] = '';
    service = new AzureOpenAiService('azure-key', 'https://my-resource.openai.azure.com/openai/v1');
    mockCreate.mockResolvedValue({ choices: [{ message: { content: 'ok' } }] });

    await service.generate('test');

    expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ model: 'gpt-4o' }));
  });

  it('offers only the configured deployment, without listing base models', async () => {
    process.env['AZURE_OPENAI_DEPLOYMENT'] = 'my-gpt-4o-deployment';
    service = new AzureOpenAiService('azure-key', 'https://my-resource.openai.azure.com/openai/v1');
    mockList.mockResolvedValue({ data: [{ id: 'gpt-4o' }, { id: 'gpt-4.1' }] });

    const models = await service.getAvailableModels();

    expect(models).toEqual(['my-gpt-4o-deployment']);
    expect(mockList).not.toHaveBeenCalled();
  });

  it('returns chat completion text', async () => {
    mockCreate.mockResolvedValue({
      choices: [{ message: { content: 'azure response' } }],
    });

    const result = await service.generate('Hello');
    expect(result).toBe('azure response');
  });

  describe('describeConfiguration', () => {
    it('includes the endpoint, so the same model name on another endpoint is a different model', () => {
      const first = new AzureOpenAiService(
        'azure-key',
        'https://resource-a.openai.azure.com/openai/v1',
      );
      const second = new AzureOpenAiService(
        'azure-key',
        'https://resource-b.openai.azure.com/openai/v1',
      );
      first.setModel('shared-name');
      second.setModel('shared-name');

      expect(first.describeConfiguration()).toContain(
        'https://resource-a.openai.azure.com/openai/v1',
      );
      expect(first.describeConfiguration()).not.toBe(second.describeConfiguration());
    });
  });
});
