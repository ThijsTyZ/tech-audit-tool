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
  selectLevelFilter,
} from './shared';
import { getAvailableAspects } from '../config/aspects';
import { type Severity } from '../types';
import { allSeverityLevels } from '../utils/levelFilter';
import { getProjectChoices } from '../utils/projectHistory';

// Load environment variables
dotenv.config();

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
  .action(async (directory: string | undefined, options: CliOptions): Promise<void> => {
    let rootDirectory: string;

    // If no directory provided, show project history selection
    if (directory) {
      rootDirectory = path.resolve(process.cwd(), directory);
    } else {
      const inquirerModule = await import('inquirer');
      const inquirer = inquirerModule.default;

      const historyChoices = getProjectChoices();
      const choices = [
        ...historyChoices,
        { name: '[Enter new path manually]', value: '__manual__' },
      ];

      if (choices.length === 1) {
        // No history, ask for manual input
        const { manualPath } = (await inquirer.prompt([
          {
            type: 'input',
            name: 'manualPath',
            message: 'Enter project directory path:',
            default: '.',
          },
        ])) as { manualPath: string };
        rootDirectory = path.resolve(process.cwd(), manualPath);
      } else {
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
          rootDirectory = path.resolve(process.cwd(), manualPath);
        } else {
          rootDirectory = selectedPath;
        }
      }
    }

    console.log(chalk.blue(`Initializing audit at: ${rootDirectory}`));

    let aiService = getAiService(options);

    // Define available aspects
    // Pass a truthy value if AI keys are present, even if service isn't instantiated yet
    const hasAiKeys = Boolean(
      options.anthropicKey ??
      process.env['ANTHROPIC_API_KEY'] ??
      options.openaiKey ??
      process.env['OPENAI_API_KEY'],
    );
    const availableAspects = getAvailableAspects(aiService || (hasAiKeys ? {} : undefined));

    if (!options.report) {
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
      options.report = format;
    }

    // --- 1. Aspect Selection (Once for all projects) ---
    const selectedAspectIds = await selectAspectIds(availableAspects);

    // --- 1b. AI Service Initialization & Model Selection (if applicable) ---
    const anthropicKey = options.anthropicKey ?? process.env['ANTHROPIC_API_KEY'];
    const openaiKey = options.openaiKey ?? process.env['OPENAI_API_KEY'];
    const hasAi = Boolean(anthropicKey || openaiKey);

    const selectedAspects = availableAspects.filter((a) => selectedAspectIds.includes(a.id));
    const aiAspectsSelected = selectedAspects.some((a) => {
      const instance = a.create();
      return instance.isAiPowered;
    });

    if (aiAspectsSelected && hasAi) {
      const { AnthropicService } = await import('../services/AnthropicService');
      const { OpenAiService } = await import('../services/OpenAiService');

      // 1. Select Provider
      let selectedProvider = options.provider ?? process.env['AI_PROVIDER'];

      if (!selectedProvider) {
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
          selectedProvider = provider;
        } else if (anthropicKey) {
          selectedProvider = 'anthropic';
        } else if (openaiKey) {
          selectedProvider = 'openai';
        }
      }

      // 2. Instantiate Service
      if (selectedProvider === 'openai' && openaiKey) {
        aiService = new OpenAiService(openaiKey);
      } else if (selectedProvider === 'anthropic' && anthropicKey) {
        aiService = new AnthropicService(anthropicKey);
      }

      if (aiService) {
        console.log(chalk.blue(`Using AI Provider: ${selectedProvider}`));

        // 3. Select Model
        try {
          const availableModels = await aiService.getAvailableModels();
          if (availableModels.length > 0) {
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
        } catch (error) {
          console.warn(
            chalk.yellow(
              // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
              `Warning: Failed to fetch available AI models. Using default. (${error})`,
            ),
          );
        }
      } else {
        console.warn(chalk.yellow('Warning: Could not initialize AI service despite having keys.'));
      }
    }

    // --- 2. Project Discovery (Monorepo Support) ---
    const projectsToAudit = await discoverProjects(rootDirectory);

    // --- 2b. Level Filter Selection ---
    options.levelFilter = options.level
      ? options.level
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter((s): s is Severity => allSeverityLevels.includes(s as Severity))
      : await selectLevelFilter();

    // --- 3. Execution Loop ---
    for (const project of projectsToAudit) {
      await auditProject(
        project,
        projectsToAudit,
        selectedAspectIds,
        availableAspects,
        aiService,
        rootDirectory,
        options,
      );
    }
  });

program.parse();
