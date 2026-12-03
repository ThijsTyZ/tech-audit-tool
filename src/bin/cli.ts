#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';
import path from 'node:path';

import {
  type CliOptions,
  applyAiBatchMode,
  applyCommanderOptionAliases,
  auditProject,
  discoverProjects,
  getAiService,
  isNonInteractiveMode,
  selectAiProvider,
  selectAspectIds,
  selectIssuesOnly,
  selectLevelFilter,
  selectProjectsToAudit,
  setNonInteractiveMode,
} from './shared';
import { type InitOptions, runInit } from '../cli/init';
import { loadConfiguredPlugins } from '../cli/plugins';
import { type AspectMetadata, getAvailableAspects } from '../config/aspects';
import { detectProjectProfile, formatProfileSummary } from '../core/ProjectProfileDetector';
import { hasAnyCloudAiCredentials } from '../services/aiProviderCredentials';
import { type AiService } from '../services/AiService';
import { type AspectId, type Severity } from '../types';
import { allSeverityLevels } from '../utils/levelFilter';
import {
  getProjectChoices,
  getProjectHistoryEntry,
  saveSelectedAspects,
} from '../utils/projectHistory';
import { toolVersion } from '../version';

// Load environment variables
dotenv.config({ quiet: true });

async function resolveProjectDirectory(directory: string | undefined): Promise<string> {
  if (directory) {
    return path.resolve(process.cwd(), directory);
  }

  if (isNonInteractiveMode()) {
    return process.cwd();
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
  if (isNonInteractiveMode()) {
    return 'markdown';
  }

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
        { name: 'PDF', value: 'pdf' },
      ],
      default: 'markdown',
    },
  ])) as { format: string };
  return format;
}

async function initializeAiService(
  options: CliOptions,
  selectedAspectIds: ReadonlyArray<AspectId>,
  availableAspects: ReadonlyArray<AspectMetadata>,
): Promise<AiService | undefined> {
  const selectedAspects = availableAspects.filter((a) => selectedAspectIds.includes(a.id));
  const hasAiAspects = selectedAspects.some((a) => {
    const instance = a.create();
    return instance.aiMode !== undefined;
  });

  if (!hasAiAspects) return getAiService(options);

  return selectAiProvider(options);
}

const program = new Command();

program
  // Root options must precede a subcommand, so `init --fail-under` reaches `init`.
  .enablePositionalOptions()
  .name('tech-audit')
  .description('AI-powered tech audit tool for frontend projects')
  .version(toolVersion)
  .argument('[directory]', 'Directory to audit')
  .option('--anthropic-key <key>', 'Anthropic API Key')
  .option('--openai-key <key>', 'OpenAI API Key')
  .option('--grok-key <key>', 'xAI API Key for Grok')
  .option('--gemini-key <key>', 'Google API Key for Gemini')
  .option('--openai-compatible-key <key>', 'API key for an OpenAI-compatible endpoint')
  .option('--azure-openai-key <key>', 'Azure OpenAI API key')
  .option(
    '--provider <provider>',
    'AI Provider (anthropic, openai, grok, gemini, azure-openai, openai-compatible, or ollama)',
  )
  .option('--output <file>', 'Output report filename')
  .option('--report <type>', 'Report format (markdown, html, prompt, json, sarif, pdf)')
  .option('--pr-base <branch>', 'Base branch for Pull Request review (e.g., main)')
  .option('--pr-head <branch>', 'Head branch for Pull Request review (defaults to HEAD)')
  .option(
    '--config-from-head',
    "In PR mode, gate with the PR's own .techauditrc.json, baseline and false positives instead of the base branch's",
  )
  .option('--allow-plugins', 'In PR mode, load the plugins configured in .techauditrc.json')
  .option('--github-token <token>', 'GitHub Token for posting PR comments')
  .option('--azure-token <token>', 'Azure DevOps Token (PAT) for posting PR comments')
  .option('--pr-number <number>', 'Pull Request number for posting comments')
  .option(
    '--level <levels>',
    'Comma-separated list of issue levels to include (critical,high,medium,low,info)',
  )
  .option('--review', 'Run AI review of the audit report after completion')
  .option('--suggest-fixes', 'Generate AI-powered fix suggestions for found issues')
  .option(
    '--apply-fixes',
    'Apply high-confidence AI fix suggestions directly to the working tree (implies --suggest-fixes)',
  )
  .option(
    '--fix-pr',
    'Apply high-confidence AI fixes and open a GitHub pull request with them (implies --apply-fixes)',
  )
  .option(
    '--fix-min-severity <level>',
    'Lowest issue severity an auto-applied fix may address (info|low|medium|high|critical)',
  )
  .option(
    '--fix-min-confidence <level>',
    'Lowest issue confidence an auto-applied fix may address (low|medium|high)',
  )
  .option('--fix-max-fixes <count>', 'Maximum number of fixes applied in one remediation run')
  .option('--fix-max-files <count>', 'Maximum number of files touched in one remediation run')
  .option('--fix-max-lines <count>', 'Maximum number of code lines a single fix may replace')
  .option(
    '--fix-verify <commands>',
    'Comma-separated commands that must pass before a fix pull request is opened ' +
      "(defaults to the project's lint, type-check and test scripts)",
  )
  .option('--no-fix-verify', 'Skip verification before applying fixes or opening a fix PR')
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
    '--update-bundle-baseline',
    'Record the current build output as the bundle-size baseline that future runs are compared against',
  )
  .option(
    '--false-positives <path>',
    'Path to the false-positives file (overrides config falsePositives.path)',
  )
  .option(
    '--min-confidence <level>',
    'Hide issues below this confidence (low|medium|high); overrides config gate.minConfidence',
  )
  .option(
    '--issues-only',
    'Only output issues; omit scores, summaries, roadmap and passing info (markdown & html)',
  )
  .option('--non-interactive', 'CI mode: skip all prompts and use defaults')
  .option('--ci', 'Alias for --non-interactive')
  .option('--all-aspects', 'Run all available aspects without prompting for a selection')
  .option('--fail-under <score>', 'Exit with code 1 when the overall score is below this value')
  .option(
    '--set-commit-status',
    'Post a real GitHub commit status check for the audit result (usable as a required check)',
  )
  .option(
    '--diff-aware <mode>',
    'Diff awareness mode in PR mode: suppress (PR changes only), demote (lower severity for pre-existing), off',
  )
  .option(
    '--only-changed-lines',
    'Only report issues on lines added/modified in the PR (alias for --diff-aware suppress)',
  )
  .option(
    '--strict-diff',
    'Strict PR diff mode: only report issues on lines modified in the PR (alias for --diff-aware suppress)',
  )
  .option(
    '--include-outside-diff',
    'Include comments for issues outside the PR diff when posting PR comments',
  )
  .option(
    '--badge-output <path>',
    'Write a shields.io endpoint JSON badge reflecting the score to this path',
  )
  .option(
    '--badge-svg-output <path>',
    'Write a self-contained SVG badge reflecting the score to this path (no shields.io needed)',
  )
  .option(
    '--scorecard-output <path>',
    'Write a shareable SVG scorecard (score, grade, improvement streak, achievements) to this path',
  )
  .option(
    '--benchmark',
    'Opt in to anonymous peer benchmarking: submit scores only (no code) and report percentiles',
  )
  .option(
    '--benchmark-url <url>',
    'Benchmark server URL (overrides BENCHMARK_URL); see README "Peer Benchmarking"',
  )
  .option(
    '--no-cache',
    'Disable aspect result caching (always re-run every aspect, even if unchanged)',
  )
  .option(
    '--cache-path <path>',
    'Path to the aspect result cache file (overrides config cache.path)',
  )
  .option(
    '--concurrency <count>',
    'Number of aspects to run at once (overrides config concurrency; default: CPU count, 2-16)',
  )
  .option(
    '--max-memory <mb>',
    'Skip aspects that would start after the process uses more than this many MB (overrides config largeRepository.maxMemoryMb)',
  )
  .option(
    '--ai-budget <usd>',
    'Stop making AI calls once their estimated cost reaches this many USD (overrides config aiCost.budgetUsd)',
  )
  .option(
    '--ai-batch',
    'Send AI calls through the Anthropic Message Batches API: half price, but answers can take up to 24 hours (for non-interactive runs)',
  )
  .option(
    '--profile-timings',
    'Print per-aspect duration, AI time and peak heap, and add them to the JSON report',
  )
  .option(
    '--hourly-rate <amount>',
    'Engineering hourly rate for the tech-debt cost estimate (overrides config techDebt.hourlyRate)',
  )
  .option(
    '--debt-currency <code>',
    'Currency code shown next to the tech-debt cost estimate (overrides config techDebt.currency)',
  )
  .option(
    '--slack-webhook <url>',
    'Slack incoming webhook URL to post an audit summary to (or set SLACK_WEBHOOK_URL)',
  )
  .option(
    '--teams-webhook <url>',
    'Microsoft Teams incoming webhook URL to post an audit summary to (or set TEAMS_WEBHOOK_URL)',
  )
  .addHelpText(
    'after',
    `
Examples:
  # Interactive mode: prompts for project, report format, aspects, etc.
  $ tech-audit

  # CI mode (e.g. GitHub Actions): no prompts, all aspects, fail below score 70
  $ tech-audit --ci --all-aspects --report json --fail-under 70 .

  # Example GitHub Actions step:
  #   - run: npx tech-audit --ci --all-aspects --report json --fail-under 70 .
  #     env:
  #       ANTHROPIC_API_KEY: \${{ secrets.ANTHROPIC_API_KEY }}

  # Example GitLab CI job:
  #   audit:
  #     script:
  #       - npx tech-audit --ci --all-aspects --report json --fail-under 70 .
  #     variables:
  #       ANTHROPIC_API_KEY: $ANTHROPIC_API_KEY
`,
  )
  .action(async (directory: string | undefined, options: CliOptions): Promise<void> => {
    applyCommanderOptionAliases(options);
    if (options.nonInteractive === true || options.ci === true) {
      setNonInteractiveMode(true);
    }

    const rootDirectory = await resolveProjectDirectory(directory);
    console.log(chalk.blue(`Initializing audit at: ${rootDirectory}`));

    const hasAiKeys = hasAnyCloudAiCredentials(options);
    if (!hasAiKeys && !options.provider && !process.env['AI_PROVIDER']) {
      // No cloud key and no explicit provider: probe for a local Ollama server before
      // computing available aspects, so AI-only aspects aren't silently excluded when
      // Ollama would otherwise be auto-detected later (in selectAiProvider/getAiService).
      const { isOllamaAvailable } = await import('../services/OllamaService');
      if (await isOllamaAvailable()) {
        options.provider = 'ollama';
      }
    }
    const baseAiService = getAiService(options);
    const builtInAspects = getAvailableAspects(baseAiService || (hasAiKeys ? {} : undefined));
    const plugins = await loadConfiguredPlugins(rootDirectory, options);
    const availableAspects = [...builtInAspects, ...plugins.aspects];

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
      options.allAspects === true,
    );
    saveSelectedAspects(rootDirectory, selectedAspectIds);

    const aiService = await initializeAiService(options, selectedAspectIds, availableAspects);
    applyAiBatchMode(aiService, options);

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

    try {
      for (const project of selectedProjects) {
        await auditProject(
          project,
          allDiscoveredProjects,
          [...selectedAspectIds, ...plugins.failures.map((failure) => failure.id)],
          [...availableAspects, ...plugins.failures],
          aiService,
          rootDirectory,
          options,
        );
      }
    } finally {
      // Work of aspects that timed out (a batch still polling) must not keep the CLI running.
      await aiService?.shutdown?.();
    }
  });

program
  .command('init')
  .description(
    'Set up tech-audit in a project: write .techauditrc.json, a CI workflow and a pre-commit hook',
  )
  .argument('[directory]', 'Project directory (defaults to the current directory)')
  .option('-y, --yes', 'Accept the detected defaults without prompting')
  .option('--profile <profile>', 'Audit profile (prototype, startup, production, enterprise)')
  .option(
    '--ci-platform <platform>',
    'CI configuration to generate (github, gitlab, bitbucket, azure, none)',
  )
  .option('--fail-under <score>', "CI score gate (defaults to the profile's overall threshold)")
  .option('--hook', 'Install the pre-commit fast-mode hook')
  .option('--no-hook', 'Do not install the pre-commit hook')
  .option('--force', 'Overwrite existing config and CI files')
  .action(async (directory: string | undefined, options: InitOptions): Promise<void> => {
    try {
      await runInit(path.resolve(process.cwd(), directory ?? '.'), options);
    } catch (error: unknown) {
      console.error(chalk.red('Init failed:'), error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

program.parse();
