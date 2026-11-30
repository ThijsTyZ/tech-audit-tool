import chalk from 'chalk';

import { isNonInteractiveMode, type CliOptions } from '../cli/options';
import { defaultEffort } from '../services/aiEffort';
import {
  hasAnyCloudAiCredentials,
  resolveAzureOpenAiCredentials,
  resolveGeminiApiKeyFromOptions,
  resolveOpenAiCompatibleCredentials,
} from '../services/aiProviderCredentials';
import { aiEffortLevels, type AiEffort, type AiService } from '../services/AiService';
import { AnthropicService } from '../services/AnthropicService';
import { AzureOpenAiService } from '../services/AzureOpenAiService';
import { GeminiService } from '../services/GeminiService';
import { GrokService } from '../services/GrokService';
import { isOllamaAvailable, OllamaService } from '../services/OllamaService';
import { OpenAiCompatibleService } from '../services/OpenAiCompatibleService';
import { OpenAiService } from '../services/OpenAiService';
import { type AiConsensusConfig } from '../types';

function buildAiServiceForProvider(
  selectedProvider: string,
  options: CliOptions,
): AiService | undefined {
  const anthropicKey = options.anthropicKey ?? process.env['ANTHROPIC_API_KEY'];
  const openaiKey = options.openaiKey ?? process.env['OPENAI_API_KEY'];
  const grokKey = options.grokKey ?? process.env['XAI_API_KEY'];
  const geminiKey = resolveGeminiApiKeyFromOptions(options);
  const openAiCompatibleCredentials = resolveOpenAiCompatibleCredentials(options);
  const azureOpenAiCredentials = resolveAzureOpenAiCredentials(options);

  if (selectedProvider === 'ollama') {
    return new OllamaService();
  }
  if (selectedProvider === 'openai' && openaiKey) {
    return new OpenAiService(openaiKey);
  }
  if (selectedProvider === 'anthropic' && anthropicKey) {
    return new AnthropicService(anthropicKey);
  }
  if (selectedProvider === 'grok' && grokKey) {
    return new GrokService(grokKey);
  }
  if (selectedProvider === 'gemini' && geminiKey) {
    return new GeminiService(geminiKey);
  }
  if (selectedProvider === 'azure-openai' && azureOpenAiCredentials) {
    return new AzureOpenAiService(azureOpenAiCredentials.apiKey, azureOpenAiCredentials.endpoint);
  }
  if (selectedProvider === 'openai-compatible' && openAiCompatibleCredentials) {
    return new OpenAiCompatibleService(
      openAiCompatibleCredentials.apiKey,
      openAiCompatibleCredentials.baseUrl,
    );
  }
  return undefined;
}

export function getAiService(options: CliOptions): AiService | undefined {
  const anthropicKey = options.anthropicKey || process.env['ANTHROPIC_API_KEY'];
  const openaiKey = options.openaiKey || process.env['OPENAI_API_KEY'];
  const grokKey = options.grokKey || process.env['XAI_API_KEY'];
  const geminiKey = resolveGeminiApiKeyFromOptions(options);
  const openAiCompatibleCredentials = resolveOpenAiCompatibleCredentials(options);
  const azureOpenAiCredentials = resolveAzureOpenAiCredentials(options);
  const provider = options.provider || process.env['AI_PROVIDER'] || 'anthropic';

  const explicitService = buildAiServiceForProvider(provider, options);
  if (explicitService) {
    return explicitService;
  }

  if (anthropicKey) {
    return new AnthropicService(anthropicKey);
  }
  if (openaiKey) {
    return new OpenAiService(openaiKey);
  }
  if (grokKey) {
    return new GrokService(grokKey);
  }
  if (geminiKey) {
    return new GeminiService(geminiKey);
  }
  if (azureOpenAiCredentials) {
    return new AzureOpenAiService(azureOpenAiCredentials.apiKey, azureOpenAiCredentials.endpoint);
  }
  if (openAiCompatibleCredentials) {
    return new OpenAiCompatibleService(
      openAiCompatibleCredentials.apiKey,
      openAiCompatibleCredentials.baseUrl,
    );
  }

  console.warn(
    chalk.yellow(
      'Warning: No AI API Key provided, and no --provider ollama requested. AI-powered aspects will be skipped.',
    ),
  );
  console.warn(
    chalk.yellow(
      'Set a cloud AI key (Anthropic, OpenAI, xAI, Gemini, Azure OpenAI, or OpenAI-compatible), or pass --provider ollama for a local model.',
    ),
  );
  return undefined;
}

async function selectAiModel(aiService: AiService): Promise<void> {
  if (isNonInteractiveMode()) return;
  try {
    const availableModels = await aiService.getAvailableModels();
    if (availableModels.length === 0) return;

    const inquirerModule = await import('inquirer');
    const inquirer = inquirerModule.default;
    const { selectedModel } = (await inquirer.prompt([
      {
        type: 'list',
        name: 'selectedModel',
        message: 'Select AI Model:',
        choices: availableModels,
        default: availableModels[0],
      },
    ])) as { selectedModel: string };

    aiService.setModel(selectedModel);
    console.log(chalk.blue(`AI Model set to: ${selectedModel}`));
  } catch (error) {
    console.warn(
      chalk.yellow(
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        `Warning: Failed to fetch available AI models. Using default. (${error})`,
      ),
    );
  }
}

async function selectAiEffort(aiService: AiService): Promise<void> {
  if (isNonInteractiveMode()) return;

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { selectedEffort } = (await inquirer.prompt([
    {
      type: 'list',
      name: 'selectedEffort',
      message: 'Select AI effort (reasoning depth and response length):',
      choices: aiEffortLevels,
      default: defaultEffort,
    },
  ])) as { selectedEffort: AiEffort };

  aiService.setEffort(selectedEffort);
  console.log(chalk.blue(`AI effort set to: ${selectedEffort}`));
}

function countConfiguredCloudProviders(options: CliOptions): number {
  let count = 0;
  if (options.anthropicKey ?? process.env['ANTHROPIC_API_KEY']) {
    count += 1;
  }
  if (options.openaiKey ?? process.env['OPENAI_API_KEY']) {
    count += 1;
  }
  if (options.grokKey ?? process.env['XAI_API_KEY']) {
    count += 1;
  }
  if (resolveGeminiApiKeyFromOptions(options)) {
    count += 1;
  }
  if (resolveAzureOpenAiCredentials(options)) {
    count += 1;
  }
  if (resolveOpenAiCompatibleCredentials(options)) {
    count += 1;
  }
  return count;
}

function inferDefaultCloudProvider(options: CliOptions): string | undefined {
  if (options.anthropicKey ?? process.env['ANTHROPIC_API_KEY']) {
    return 'anthropic';
  }
  if (options.openaiKey ?? process.env['OPENAI_API_KEY']) {
    return 'openai';
  }
  if (options.grokKey ?? process.env['XAI_API_KEY']) {
    return 'grok';
  }
  if (resolveGeminiApiKeyFromOptions(options)) {
    return 'gemini';
  }
  if (resolveAzureOpenAiCredentials(options)) {
    return 'azure-openai';
  }
  if (resolveOpenAiCompatibleCredentials(options)) {
    return 'openai-compatible';
  }
  return undefined;
}

export async function selectAiProvider(options: CliOptions): Promise<AiService | undefined> {
  const hasCloudKey = hasAnyCloudAiCredentials(options);

  let selectedProvider = options.provider ?? process.env['AI_PROVIDER'];

  if (!selectedProvider && !hasCloudKey) {
    // No explicit provider and no cloud key: fall back to a local Ollama server if one
    // is reachable, before giving up on AI entirely.
    if (await isOllamaAvailable()) {
      selectedProvider = 'ollama';
      console.log(chalk.blue('No cloud AI API key found — detected a local Ollama server.'));
    } else {
      console.warn(
        chalk.yellow(
          'Warning: No AI API Key provided, and no local Ollama server detected. AI-powered aspects will be skipped.',
        ),
      );
      console.warn(
        chalk.yellow(
          'Set a cloud AI key, start Ollama (`ollama serve`), or pass --provider ollama.',
        ),
      );
      return undefined;
    }
  }

  if (!selectedProvider && isNonInteractiveMode()) {
    selectedProvider = inferDefaultCloudProvider(options);
  }

  if (!selectedProvider) {
    const cloudKeyCount = countConfiguredCloudProviders(options);
    if (cloudKeyCount >= 2) {
      const ollamaAvailable = await isOllamaAvailable();
      const providerChoices: Array<{ name: string; value: string }> = [];
      if (options.anthropicKey ?? process.env['ANTHROPIC_API_KEY']) {
        providerChoices.push({ name: 'Anthropic (Claude)', value: 'anthropic' });
      }
      if (options.openaiKey ?? process.env['OPENAI_API_KEY']) {
        providerChoices.push({ name: 'OpenAI (GPT)', value: 'openai' });
      }
      if (options.grokKey ?? process.env['XAI_API_KEY']) {
        providerChoices.push({ name: 'xAI (Grok)', value: 'grok' });
      }
      if (resolveGeminiApiKeyFromOptions(options)) {
        providerChoices.push({ name: 'Google (Gemini)', value: 'gemini' });
      }
      if (resolveAzureOpenAiCredentials(options)) {
        providerChoices.push({ name: 'Azure OpenAI', value: 'azure-openai' });
      }
      if (resolveOpenAiCompatibleCredentials(options)) {
        providerChoices.push({
          name: 'OpenAI-compatible (custom endpoint)',
          value: 'openai-compatible',
        });
      }
      if (ollamaAvailable) {
        providerChoices.push({ name: 'Ollama (local)', value: 'ollama' });
      }
      const inquirerModule = await import('inquirer');
      const inquirer = inquirerModule.default;
      const { provider } = (await inquirer.prompt([
        {
          type: 'list',
          name: 'provider',
          message: 'Select AI Provider:',
          choices: providerChoices,
          default: providerChoices[0]?.value ?? 'anthropic',
        },
      ])) as { provider: string };
      selectedProvider = provider;
    } else {
      selectedProvider = inferDefaultCloudProvider(options);
    }
  }

  const aiService = selectedProvider
    ? buildAiServiceForProvider(selectedProvider, options)
    : undefined;

  if (!aiService) {
    console.warn(chalk.yellow('Warning: Could not initialize AI service despite having keys.'));
    return undefined;
  }

  console.log(chalk.blue(`Using AI Provider: ${selectedProvider}`));
  await selectAiModel(aiService);
  await selectAiEffort(aiService);
  return aiService;
}

/**
 * Applies `--ai-batch`: switches the AI service to its provider's batch API (half price, but
 * answers can take up to 24 hours). Providers without one keep calling directly, with a
 * warning, and the flag is cleared so the batch timeouts do not apply either.
 */
export function applyAiBatchMode(aiService: AiService | undefined, options: CliOptions): void {
  if (options.aiBatch !== true) return;
  if (aiService?.enableBatchMode === undefined) {
    console.warn(
      chalk.yellow(
        aiService === undefined
          ? 'Warning: --ai-batch has no effect without an AI provider.'
          : 'Warning: --ai-batch is only supported with the Anthropic provider; AI calls are made directly.',
      ),
    );
    options.aiBatch = false;
    return;
  }
  aiService.enableBatchMode();
  console.warn(
    chalk.blue(
      'AI batch mode: AI calls go through the Message Batches API at half price; answers can take up to 24 hours.',
    ),
  );
}

/** The provider id of a configured AI service (`anthropic`, `azure-openai`, …), if known. */
function providerOf(aiService: AiService): string | undefined {
  return /^[a-z-]+/.exec(aiService.describeConfiguration?.() ?? '')?.[0];
}

/**
 * Builds the second model for `ai.consensus`: the configured provider (or the audit's own),
 * with the configured model. Returns undefined, with a warning, when there is no audit AI
 * service or the provider has no credentials; qualifying findings then gate as they would
 * without consensus.
 */
export function createConsensusVerifier(
  consensus: AiConsensusConfig | undefined,
  aiService: AiService | undefined,
  options: CliOptions,
): AiService | undefined {
  if (consensus === undefined) return undefined;
  if (aiService === undefined) {
    console.warn(chalk.yellow('Warning: ai.consensus has no effect without an AI provider.'));
    return undefined;
  }
  const provider = consensus.provider ?? providerOf(aiService);
  const verifier =
    provider === undefined ? undefined : buildAiServiceForProvider(provider, options);
  if (verifier === undefined) {
    console.warn(
      chalk.yellow(
        `Warning: ai.consensus could not set up the "${provider ?? 'unknown'}" provider (missing credentials?); AI findings are not verified by a second model.`,
      ),
    );
    return undefined;
  }
  if (consensus.model !== undefined) verifier.setModel(consensus.model);
  if (consensus.provider === undefined && consensus.model === undefined) {
    console.warn(
      chalk.yellow(
        'Warning: ai.consensus sets neither a provider nor a model, so the same model verifies its own findings. Set ai.consensus.model or ai.consensus.provider for an independent second opinion.',
      ),
    );
  }
  return verifier;
}
