#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';
import path from 'node:path';

import {
  type CliOptions,
  auditProject,
  discoverProjects,
  getAiService,
  selectAspectIds,
  selectIssuesOnly,
  selectLevelFilter,
  selectProjectsToAudit,
} from './shared';
import { type AspectMetadata, getAvailableAspects } from '../config/aspects';
import { detectProjectProfile, formatProfileSummary } from '../core/ProjectProfileDetector';
import { defaultEffort } from '../services/aiEffort';
import { aiEffortLevels, type AiEffort, type AiService } from '../services/AiService';
import { type AspectId, type Severity } from '../types';
import { allSeverityLevels } from '../utils/levelFilter';
import {
  getProjectChoices,
  getProjectHistoryEntry,
  saveSelectedAspects,
} from '../utils/projectHistory';

// Load environment variables
dotenv.config();

async function resolveProjectDirectory(directory: string | undefined): Promise<string> {
  if (directory) {
    return path.resolve(process.cwd(), directory);
  }

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;

  const historyChoices = getProjectChoices();
  const choices = [...historyChoices, { name: '[Enter new path manually]', value: '__manual__' }];

  if (choices.length === 1) {
    const { manualPath } = (await inquirer.prompt([
      {
        type: 'input',
        name: 'manualPath',
        message: 'Enter project directory path:',
        default: '.',
      },
    ])) as { manualPath: string };
    return path.resolve(process.cwd(), manualPath);
  }

  const { selectedPath } = (await inquirer.prompt([
    {
      type: 'list',
      name: 'selectedPath',
      message: 'Select a project to audit:',
      choices,
    },
  ])) as { selectedPath: string };

  if (selectedPath === '__manual__') {
    const { manualPath } = (await inquirer.prompt([
      {
        type: 'input',
        name: 'manualPath',
        message: 'Enter project directory path:',
        default: '.',
      },
    ])) as { manualPath: string };
    return path.resolve(process.cwd(), manualPath);
  }

  return selectedPath;
}

async function selectReportFormat(): Promise<string> {
  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { format } = (await inquirer.prompt([
    {
      type: 'list',
      name: 'format',
      message: 'Select report format:',
      choices: [
        { name: 'Markdown', value: 'markdown' },
        { name: 'HTML', value: 'html' },
        { name: 'AI Prompt', value: 'prompt' },
      ],
      default: 'markdown',
    },
  ])) as { format: string };
  return format;
}

async function determineProvider(
  options: CliOptions,
  anthropicKey: string | undefined,
  openaiKey: string | undefined,
): Promise<string | undefined> {
  const fromConfig = options.provider ?? process.env['AI_PROVIDER'];
  if (fromConfig) return fromConfig;

  if (anthropicKey && openaiKey) {
    const inquirerModule = await import('inquirer');
    const inquirer = inquirerModule.default;
    const { provider } = (await inquirer.prompt([
      {
        type: 'list',
        name: 'provider',
        message: 'Select AI Provider:',
        choices: [
          { name: 'Anthropic (Claude)', value: 'anthropic' },
          { name: 'OpenAI (GPT)', value: 'openai' },
        ],
        default: 'anthropic',
      },
    ])) as { provider: string };
    return provider;
  }

  if (anthropicKey) return 'anthropic';
  if (openaiKey) return 'openai';
  return undefined;
}

async function selectModel(aiService: AiService): Promise<void> {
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
}

async function selectEffort(aiService: AiService): Promise<void> {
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

async function initializeAiService(
  options: CliOptions,
  selectedAspectIds: ReadonlyArray<AspectId>,
  availableAspects: ReadonlyArray<AspectMetadata>,
): Promise<AiService | undefined> {
  const anthropicKey = options.anthropicKey ?? process.env['ANTHROPIC_API_KEY'];
  const openaiKey = options.openaiKey ?? process.env['OPENAI_API_KEY'];
  const hasAi = Boolean(anthropicKey || openaiKey);

  const selectedAspects = availableAspects.filter((a) => selectedAspectIds.includes(a.id));
  const hasAiAspects = selectedAspects.some((a) => {
    const instance = a.create();
    return instance.aiMode !== undefined;
  });

  if (!hasAiAspects || !hasAi) return getAiService(options);

  const { AnthropicService } = await import('../services/AnthropicService');
  const { OpenAiService } = await import('../services/OpenAiService');

  const selectedProvider = await determineProvider(options, anthropicKey, openaiKey);

  let aiService: AiService | undefined;
  if (selectedProvider === 'openai' && openaiKey) {
    aiService = new OpenAiService(openaiKey);
  } else if (selectedProvider === 'anthropic' && anthropicKey) {
    aiService = new AnthropicService(anthropicKey);
  }

  if (!aiService) {
    console.warn(chalk.yellow('Warning: Could not initialize AI service despite having keys.'));
    return undefined;
  }

  console.log(chalk.blue(`Using AI Provider: ${selectedProvider}`));

  try {
    await selectModel(aiService);
    await selectEffort(aiService);
  } catch (error) {
    console.warn(
      chalk.yellow(
        `Warning: Failed to fetch available AI models. Using default. (${(error as Error).message})`,
      ),
    );
  }

  return aiService;
}

const program = new Command();

program
  .name('tech-audit')
  .description('AI-powered tech audit tool for frontend projects')
  .version('1.0.0')
  .argument('[directory]', 'Directory to audit')
  .option('--anthropic-key <key>', 'Anthropic API Key')
  .option('--openai-key <key>', 'OpenAI API Key')
  .option('--provider <provider>', 'AI Provider (anthropic or openai)')
  .option('--output <file>', 'Output report filename')
  .option('--report <type>', 'Report format (markdown, html, prompt, json, sarif)')
  .option('--pr-base <branch>', 'Base branch for Pull Request review (e.g., main)')
  .option('--pr-head <branch>', 'Head branch for Pull Request review (defaults to HEAD)')
  .option('--github-token <token>', 'GitHub Token for posting PR comments')
  .option('--pr-number <number>', 'Pull Request number for posting comments')
  .option(
    '--level <levels>',
    'Comma-separated list of issue levels to include (critical,high,medium,low,info)',
  )
  .option('--review', 'Run AI review of the audit report after completion')
  .option('--suggest-fixes', 'Generate AI-powered fix suggestions for found issues')
  .option(
    '--explain-score',
    'Generate an AI-written non-technical summary of the audit for stakeholders',
  )
  .option('--no-history', 'Disable saving score history after audit')
  .option('--projects <names>', 'Comma-separated project names to audit (for monorepos)')
  .option(
    '--update-baseline',
    'Record all current issues as the baseline and exit (suppresses them in future runs)',
  )
  .option('--baseline <path>', 'Path to the baseline file (overrides config)')
  .option(
    '--min-confidence <level>',
    'Hide issues below this confidence (low|medium|high); overrides config gate.minConfidence',
  )
  .option(
    '--issues-only',
    'Only output issues; omit scores, summaries, roadmap and passing info (markdown & html)',
  )
  .action(async (directory: string | undefined, options: CliOptions): Promise<void> => {
    const rootDirectory = await resolveProjectDirectory(directory);
    console.log(chalk.blue(`Initializing audit at: ${rootDirectory}`));

    const hasAiKeys = Boolean(
      options.anthropicKey ??
      process.env['ANTHROPIC_API_KEY'] ??
      options.openaiKey ??
      process.env['OPENAI_API_KEY'],
    );
    const baseAiService = getAiService(options);
    const availableAspects = getAvailableAspects(baseAiService || (hasAiKeys ? {} : undefined));

    if (!options.report) {
      options.report = await selectReportFormat();
    }

    const projectProfile = await detectProjectProfile(rootDirectory);
    console.log(chalk.blue(`Detected: ${formatProfileSummary(projectProfile)}`));

    const historyEntry = getProjectHistoryEntry(rootDirectory);
    const previouslySelectedAspects = historyEntry?.lastSelectedAspects;

    const selectedAspectIds = await selectAspectIds(
      availableAspects,
      projectProfile,
      previouslySelectedAspects,
    );
    saveSelectedAspects(rootDirectory, selectedAspectIds);

    const aiService = await initializeAiService(options, selectedAspectIds, availableAspects);

    const allDiscoveredProjects = await discoverProjects(rootDirectory);
    const selectedProjects = await selectProjectsToAudit(allDiscoveredProjects, options.projects);

    options.levelFilter = options.level
      ? options.level
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter((s): s is Severity => allSeverityLevels.includes(s as Severity))
      : await selectLevelFilter();

    if (options.issuesOnly !== true) {
      options.issuesOnly = await selectIssuesOnly(options.report);
    }

    for (const project of selectedProjects) {
      await auditProject(
        project,
        allDiscoveredProjects,
        selectedAspectIds,
        availableAspects,
        aiService,
        rootDirectory,
        options,
      );
    }
  });

program.parse();
