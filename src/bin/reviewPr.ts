#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';
import { execSync } from 'node:child_process';
import path from 'node:path';

import {
  type CliOptions,
  auditProject,
  discoverProjects,
  selectAiProvider,
  selectAspectIds,
  selectLevelFilter,
  selectProjectDirectory,
} from './shared';
import { getAvailableAspects } from '../config/aspects';
import { detectProjectProfile, formatProfileSummary } from '../core/ProjectProfileDetector';
import { type Severity } from '../types';
import { allSeverityLevels } from '../utils/levelFilter';
import {
  getLastBaseBranch,
  getProjectHistoryEntry,
  saveLastBaseBranch,
  saveSelectedAspects,
} from '../utils/projectHistory';

// Load environment variables
dotenv.config();

function getRemoteBranches(
  projectPath: string,
): ReadonlyArray<{ readonly name: string; readonly value: string }> {
  try {
    const output = execSync('git branch -r', { cwd: projectPath, encoding: 'utf8' });
    return output
      .split('\n')
      .map((branch) => branch.trim())
      .filter((branch) => branch.length > 0 && !branch.includes('->'))
      .map((branch) => ({ name: branch.replace(/^origin\//, ''), value: branch }));
  } catch {
    return [];
  }
}

async function promptManualBranch(defaultValue: string): Promise<string> {
  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { manualBranch } = (await inquirer.prompt([
    {
      type: 'input',
      name: 'manualBranch',
      message: 'Enter base branch name:',
      default: defaultValue,
    },
  ])) as { manualBranch: string };
  return manualBranch;
}

async function selectBaseBranch(rootDirectory: string): Promise<string> {
  const lastBaseBranch = getLastBaseBranch(rootDirectory);
  const branches = getRemoteBranches(rootDirectory);

  if (branches.length === 0) {
    return promptManualBranch(lastBaseBranch ?? 'main');
  }

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const autocompleteModule = await import('inquirer-autocomplete-prompt');
  inquirer.registerPrompt('autocomplete', autocompleteModule.default);

  const allChoices = [...branches, { name: '[Enter manually]', value: '__manual__' }];
  const mainBranch = branches.find((candidate) => candidate.name === 'main');
  const defaultBranch = lastBaseBranch ?? mainBranch?.value ?? branches[0]?.value;

  const { baseBranch } = (await inquirer.prompt([
    {
      type: 'autocomplete',
      name: 'baseBranch',
      message: 'Select base branch (the branch you are merging into):',
      source: (
        _answers: Record<string, unknown>,
        input: string | undefined,
      ): Promise<ReadonlyArray<{ readonly name: string; readonly value: string }>> => {
        if (!input) {
          return Promise.resolve(allChoices);
        }
        const term = input.toLowerCase();
        return Promise.resolve(allChoices.filter((c) => c.name.toLowerCase().includes(term)));
      },
      default: defaultBranch,
    },
  ])) as { baseBranch: string };

  if (baseBranch === '__manual__') {
    return promptManualBranch(lastBaseBranch ?? 'main');
  }

  return baseBranch;
}

const program = new Command();

program
  .name('review-pr')
  .description('Interactive PR review tool — audit changes between two branches')
  .version('1.0.0')
  .argument('[directory]', 'Directory to audit')
  .option('--anthropic-key <key>', 'Anthropic API Key')
  .option('--openai-key <key>', 'OpenAI API Key')
  .option('--provider <provider>', 'AI Provider (anthropic or openai)')
  .option('--output <file>', 'Output report filename')
  .option('--report <type>', 'Report format (markdown, html, prompt)')
  .option('--pr-base <branch>', 'Base branch for PR review (e.g., main)')
  .option('--pr-head <branch>', 'Head branch for PR review (defaults to HEAD)')
  .option('--github-token <token>', 'GitHub Token for posting PR comments')
  .option('--pr-number <number>', 'Pull Request number for posting comments')
  .option(
    '--level <levels>',
    'Comma-separated list of issue levels to include (critical,high,medium,low,info)',
  )
  .option('--review', 'Run AI review of the audit report after completion')
  .action(async (directory: string | undefined, options: CliOptions): Promise<void> => {
    console.log(chalk.cyan.bold('\n🔍 PR Review Mode\n'));

    // --- 1. Project Selection ---
    const rootDirectory = directory
      ? path.resolve(process.cwd(), directory)
      : await selectProjectDirectory();
    console.log(chalk.blue(`Project: ${rootDirectory}`));

    // --- 2. Base Branch Selection ---
    if (!options.pullRequestBase) {
      options.pullRequestBase = await selectBaseBranch(rootDirectory);
    }

    saveLastBaseBranch(rootDirectory, options.pullRequestBase);
    console.log(chalk.blue(`Base branch: ${options.pullRequestBase}`));

    // --- 3. Head Branch Selection ---
    if (!options.pullRequestHead) {
      options.pullRequestHead = 'HEAD';
    }
    console.log(chalk.blue(`Head: ${options.pullRequestHead}`));

    // --- 4. AI Provider / Model Selection ---
    const aiService = await selectAiProvider(options);

    // --- 5. Aspect Selection ---
    const hasAiKeys = Boolean(
      options.anthropicKey ??
      process.env['ANTHROPIC_API_KEY'] ??
      options.openaiKey ??
      process.env['OPENAI_API_KEY'],
    );
    const availableAspects = getAvailableAspects(aiService || (hasAiKeys ? {} : undefined));
    const isPullRequestRelevantAspects = availableAspects.filter((a) => a.isPullRequestRelevant);

    const projectProfile = await detectProjectProfile(rootDirectory);
    console.log(chalk.blue(`Detected: ${formatProfileSummary(projectProfile)}`));

    const historyEntry = getProjectHistoryEntry(rootDirectory);
    const previouslySelectedAspects = historyEntry?.lastSelectedAspects;

    const selectedAspectIds = await selectAspectIds(
      isPullRequestRelevantAspects,
      projectProfile,
      previouslySelectedAspects,
    );
    saveSelectedAspects(rootDirectory, selectedAspectIds);

    // --- 6. Report Format Selection ---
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

    // --- 7. GitHub Posting Info ---
    const githubToken = options.githubToken ?? process.env['GITHUB_TOKEN'];
    const pullRequestNumber = options.pullRequestNumber ?? process.env['PR_NUMBER'];

    if (githubToken && pullRequestNumber) {
      options.githubToken = githubToken;
      options.pullRequestNumber = pullRequestNumber;
      console.log(chalk.blue(`GitHub PR #${pullRequestNumber} — will post comment after audit`));
    }

    // --- 7b. Level Filter Selection ---
    options.levelFilter = options.level
      ? options.level
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter((s): s is Severity => allSeverityLevels.includes(s as Severity))
      : await selectLevelFilter();

    // --- 8. Discover & Run Audit ---
    console.log(chalk.cyan.bold('\nStarting PR review audit...\n'));

    const projectsToAudit = await discoverProjects(rootDirectory);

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

    console.log(chalk.cyan.bold('\nPR review complete!\n'));
  });

program.parse();
