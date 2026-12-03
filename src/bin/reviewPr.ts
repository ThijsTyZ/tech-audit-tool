#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';

import {
  type CliOptions,
  applyCommanderOptionAliases,
  auditProject,
  discoverProjects,
  selectAiProvider,
  selectAspectIds,
  selectIssuesOnly,
  selectLevelFilter,
  selectProjectsToAudit,
  setNonInteractiveMode,
} from './shared';
import { excludeLocalToolingAspects } from '../cli/aspectSelection';
import { loadConfiguredPlugins } from '../cli/plugins';
import {
  configurePullRequestPosting,
  selectPullRequestReportFormat,
} from '../cli/pullRequestPosting';
import { selectDiffAwareScope } from '../cli/pullRequestPrompts';
import { resolvePullRequestSource } from '../cli/pullRequestSource';
import { getAvailableAspects } from '../config/aspects';
import { detectProjectProfile, formatProfileSummary } from '../core/ProjectProfileDetector';
import { hasAnyCloudAiCredentials } from '../services/aiProviderCredentials';
import { type Severity } from '../types';
import { allSeverityLevels } from '../utils/levelFilter';
import { getProjectHistoryEntry, saveSelectedAspects } from '../utils/projectHistory';
import { toolVersion } from '../version';

// Load environment variables
dotenv.config({ quiet: true });

const program = new Command();

program
  .name('review-pr')
  .description('Interactive PR review tool — audit changes between two branches')
  .version(toolVersion)
  .argument(
    '[directory-or-url]',
    'Directory to audit, or a GitHub / Azure DevOps / GitLab / Bitbucket PR or MR URL',
  )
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
  .option('--report <type>', 'Report format (markdown, html, prompt, pdf)')
  .option('--pr-base <branch>', 'Base branch for PR review (e.g., main)')
  .option('--pr-head <branch>', 'Head branch for PR review (defaults to HEAD)')
  .option('--github-token <token>', 'GitHub Token for posting PR comments')
  .option('--azure-token <token>', 'Azure DevOps Token (PAT) for posting PR comments')
  .option('--gitlab-token <token>', 'GitLab Token (PAT) for posting MR comments')
  .option(
    '--bitbucket-token <token>',
    'Bitbucket repository/workspace access token for posting PR comments',
  )
  .option('--pr-number <number>', 'Pull Request number for posting comments')
  .option('--pr-url <url>', 'PR URL (GitHub, Azure DevOps, GitLab, or Bitbucket)')
  .option('--repo <owner/repo>', 'GitHub repository (use with --pr-number for remote review)')
  .option('--install-deps', 'Install dependencies in cloned repo for tooling-dependent aspects')
  .option(
    '--allow-install-scripts',
    "With --install-deps: run the dependencies' lifecycle scripts (postinstall etc.); they are code from the PR",
  )
  .option(
    '--allow-fork-tooling',
    "Run the project's own tools (ESLint config, TypeScript compiler, yarn, depcheck) on a fork PR; they are code from the fork",
  )
  .option(
    '--config-from-head',
    "Gate the PR with its own .techauditrc.json, baseline and false positives instead of the base branch's (trusted setups only)",
  )
  .option(
    '--allow-plugins',
    'Load the plugins configured in .techauditrc.json; they run code from the checkout under review',
  )
  .option(
    '--level <levels>',
    'Comma-separated list of issue levels to include (critical,high,medium,low,info)',
  )
  .option('--review', 'Run AI review of the audit report after completion')
  .option('--projects <names>', 'Comma-separated project names to audit (for monorepos)')
  .option(
    '--suggest-fixes',
    'Generate AI-powered fix suggestions for issues posted as PR comments (skips the prompt)',
  )
  .option(
    '--explain-score',
    'Generate an AI-written non-technical summary of the audit for stakeholders',
  )
  .option('--dry-run', 'Preview the PR comments in the terminal without posting')
  .option('--non-interactive', 'CI mode: skip all prompts and use defaults')
  .option('--fail-under <score>', 'Exit with code 1 when the overall score is below this value')
  .option('--baseline <path>', 'Path to a baseline file; suppresses already-baselined issues')
  .option(
    '--false-positives <path>',
    'Path to a false-positives file (overrides config falsePositives.path)',
  )
  .option(
    '--min-confidence <level>',
    'Hide issues below this confidence (low|medium|high); overrides config gate.minConfidence',
  )
  .option(
    '--issues-only',
    'Only output issues; omit scores, summaries, roadmap and passing info (markdown & html)',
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
    '--profile-timings',
    'Print per-aspect duration, AI time and peak heap, and add them to the JSON report',
  )
  .option(
    '--set-commit-status',
    'Post a real commit/PR status check for the audit result (usable as a required check)',
  )
  .option(
    '--diff-aware <mode>',
    'Diff awareness mode for PR review: suppress (PR changes only), demote (lower severity for pre-existing), off (full audit)',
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
    '--slack-webhook <url>',
    'Slack incoming webhook URL to post a review summary to (or set SLACK_WEBHOOK_URL)',
  )
  .option(
    '--teams-webhook <url>',
    'Microsoft Teams incoming webhook URL to post a review summary to (or set TEAMS_WEBHOOK_URL)',
  )
  .addHelpText(
    'after',
    String.raw`
Examples:
  # Review a GitHub PR by URL (uses local checkout if available, no token needed)
  $ review-pr https://github.com/owner/repo/pull/123

  # Review an Azure DevOps PR by URL (uses local checkout if available, falls back to clone)
  $ review-pr "https://dev.azure.com/org/project/_git/repo/pullrequest/123"

  # Review a GitLab MR by URL (uses local checkout if available, falls back to clone)
  $ review-pr "https://gitlab.com/group/project/-/merge_requests/123"

  # Review a Bitbucket PR by URL (uses local checkout if available, falls back to clone)
  $ review-pr "https://bitbucket.org/workspace/repo/pull-requests/123"

  # Interactive mode: select project directory and branches
  $ review-pr

  # Review a local directory with a specific base branch
  $ review-pr ./my-project --pr-base main

  # Remote review (clones the repo, requires GITHUB_TOKEN, AZURE_DEVOPS_TOKEN, GITLAB_TOKEN, or BITBUCKET_TOKEN)
  $ review-pr --pr-url https://github.com/owner/repo/pull/123 --github-token $GITHUB_TOKEN
  $ review-pr --pr-url "https://dev.azure.com/org/project/_git/repo/pullrequest/123" --azure-token $AZURE_TOKEN
  $ review-pr --pr-url "https://gitlab.com/group/project/-/merge_requests/123" --gitlab-token $GITLAB_TOKEN
  $ review-pr --pr-url "https://bitbucket.org/workspace/repo/pull-requests/123" --bitbucket-token $BITBUCKET_TOKEN

  # CI mode (e.g. GitHub Actions / Azure Pipelines): no prompts, fail the job below a score of 70
  $ review-pr --pr-url $PR_URL --non-interactive --fail-under 70

  # Also post a commit status check and write a score badge
  $ review-pr --pr-url $PR_URL --non-interactive --fail-under 70 \
      --set-commit-status --badge-output badge.json

When a PR URL is passed as the first argument, the tool:
  1. Looks for a local checkout of the repo (current directory or project history)
  2. Uses gh / az CLI or REST APIs to resolve base/head branches and fetches remote refs
  3. Falls back to cloning (requires token) if no local checkout is found
`,
  )
  .action(async (directoryOrUrl: string | undefined, options: CliOptions): Promise<void> => {
    applyCommanderOptionAliases(options);
    console.log(chalk.cyan.bold('\n🔍 PR Review Mode\n'));

    if (options.nonInteractive === true) {
      setNonInteractiveMode(true);
    }

    const { rootDirectory, isRemoteReview, cleanup } = await resolvePullRequestSource(
      directoryOrUrl,
      options,
    );

    try {
      // --- AI Provider / Model Selection ---
      const aiService = await selectAiProvider(options);

      // --- Aspect Selection ---
      const hasAiKeys = hasAnyCloudAiCredentials(options);
      const builtInAspects = getAvailableAspects(aiService || (hasAiKeys ? {} : undefined));
      const plugins = await loadConfiguredPlugins(rootDirectory, options);
      const availableAspects = [...builtInAspects, ...plugins.aspects];
      // In remote mode without --install-deps, drop aspects that require local tooling
      const candidateAspects = excludeLocalToolingAspects(
        availableAspects.filter((aspect) => aspect.isPullRequestRelevant),
        isRemoteReview,
        options.installDeps === true,
      );

      const projectProfile = await detectProjectProfile(rootDirectory);
      console.log(chalk.blue(`Detected: ${formatProfileSummary(projectProfile)}`));

      const historyEntry = getProjectHistoryEntry(rootDirectory);
      const previouslySelectedAspects = historyEntry?.lastSelectedAspects;

      const selectedAspectIds = await selectAspectIds(
        candidateAspects,
        projectProfile,
        previouslySelectedAspects,
      );
      saveSelectedAspects(rootDirectory, selectedAspectIds);

      // --- Provider, Posting Info & Report Format ---
      const posting = configurePullRequestPosting(directoryOrUrl, options);
      await selectPullRequestReportFormat(posting, options);

      // --- Level Filter Selection ---
      options.levelFilter = options.level
        ? options.level
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter((s): s is Severity => allSeverityLevels.includes(s as Severity))
        : await selectLevelFilter();

      // --- Diff-Aware Scope Selection ---
      if (!options.diffAware) {
        const isSuppressImplied =
          options.onlyChangedLines === true ||
          options.strictDiff === true ||
          options.nonInteractive === true;
        options.diffAware = isSuppressImplied ? 'suppress' : await selectDiffAwareScope();
      }

      if (options.issuesOnly !== true) {
        options.issuesOnly = await selectIssuesOnly(options.report);
      }

      // --- Discover & Run Audit ---
      console.log(chalk.cyan.bold('\nStarting PR review audit...\n'));

      const allDiscoveredProjects = await discoverProjects(rootDirectory);
      const selectedProjects = await selectProjectsToAudit(allDiscoveredProjects, options.projects);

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

      console.log(chalk.cyan.bold('\nPR review complete!\n'));
    } finally {
      if (cleanup) {
        console.log(chalk.blue('Cleaning up temporary clone...'));
        await cleanup();
      }
    }
  });

program.parse();
