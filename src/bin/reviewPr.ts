#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';
import { execSync } from 'node:child_process';
import path from 'node:path';

import {
  type CliOptions,
  applyCommanderOptionAliases,
  auditProject,
  discoverProjects,
  selectAiProvider,
  selectAspectIds,
  selectIssuesOnly,
  selectLevelFilter,
  selectProjectDirectory,
  selectProjectsToAudit,
  setNonInteractiveMode,
} from './shared';
import { loadConfiguredPlugins } from '../cli/plugins';
import { getAvailableAspects } from '../config/aspects';
import { detectProjectProfile, formatProfileSummary } from '../core/ProjectProfileDetector';
import { hasAnyCloudAiCredentials } from '../services/aiProviderCredentials';
import { type DiffAwareMode, type Severity } from '../types';
import {
  buildAzureAuthHeader,
  fetchAzurePrBranchesWithAzCli,
  fetchAzurePullRequestInfo,
  parseAzureDevOpsPrUrl,
  resolveAzureDevOpsToken,
} from '../utils/azureDevopsApi';
import {
  buildBitbucketGitAuthHeader,
  fetchBitbucketPullRequestInfo,
  parseBitbucketPrUrl,
  resolveBitbucketToken,
} from '../utils/bitbucketApi';
import {
  buildGithubGitAuthHeader,
  detectRepoFromGitRemote,
  fetchPrBranchesWithGhCli,
  fetchPullRequestInfo,
  parseGithubPrUrl,
  resolveGithubToken,
} from '../utils/githubApi';
import {
  buildGitlabGitAuthHeader,
  fetchGitlabMrBranchesWithGlabCli,
  fetchGitlabMergeRequestInfo,
  parseGitlabMrUrl,
  resolveGitlabToken,
} from '../utils/gitlabApi';
import { allSeverityLevels } from '../utils/levelFilter';
import {
  findLocalProjectByAzureRepo,
  findLocalProjectByBitbucketRepo,
  findLocalProjectByGitlabRepo,
  findLocalProjectByRepo,
  getLastBaseBranch,
  getProjectHistoryEntry,
  saveLastBaseBranch,
  saveSelectedAspects,
} from '../utils/projectHistory';
import { cloneForPullRequestReview } from '../utils/repoCloner';
import { toolVersion } from '../version';

// Load environment variables
dotenv.config({ quiet: true });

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

async function selectDiffAwareScope(
  defaultValue: DiffAwareMode = 'suppress',
): Promise<DiffAwareMode> {
  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { scope } = (await inquirer.prompt([
    {
      type: 'list',
      name: 'scope',
      message: 'Select PR review scope:',
      choices: [
        {
          name: 'PR changes only (Recommended — hide pre-existing issues outside diff)',
          value: 'suppress',
        },
        {
          name: 'All issues in modified files (Include pre-existing issues with demoted severity)',
          value: 'demote',
        },
        {
          name: 'Full project audit (No diff filtering)',
          value: 'off',
        },
      ],
      default: defaultValue,
    },
  ])) as { scope: DiffAwareMode };
  return scope;
}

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

    const isPositionalGithubUrl = Boolean(
      directoryOrUrl && /^https?:\/\/github\.com\/.+\/pull\/\d+/.test(directoryOrUrl),
    );

    const isPositionalAzureUrl = Boolean(
      directoryOrUrl &&
      /^https?:\/\/(?:dev\.azure\.com|[^.]+\.visualstudio\.com)\/.+\/_git\/.+\/pullrequest\/\d+/.test(
        directoryOrUrl,
      ),
    );

    const isFlagAzureUrl = Boolean(
      options.pullRequestUrl &&
      /^https?:\/\/(?:dev\.azure\.com|[^.]+\.visualstudio\.com)\/.+\/_git\/.+\/pullrequest\/\d+/.test(
        options.pullRequestUrl,
      ),
    );

    const isPositionalGitlabUrl = Boolean(
      directoryOrUrl && /^https?:\/\/[^/]+\/.+\/-\/merge_requests\/\d+/.test(directoryOrUrl),
    );

    const isFlagGitlabUrl = Boolean(
      options.pullRequestUrl &&
      /^https?:\/\/[^/]+\/.+\/-\/merge_requests\/\d+/.test(options.pullRequestUrl),
    );

    const isPositionalBitbucketUrl = Boolean(
      directoryOrUrl && /^https?:\/\/bitbucket\.org\/.+\/pull-requests\/\d+/.test(directoryOrUrl),
    );

    const isFlagBitbucketUrl = Boolean(
      options.pullRequestUrl &&
      /^https?:\/\/bitbucket\.org\/.+\/pull-requests\/\d+/.test(options.pullRequestUrl),
    );

    const isFlagRemoteMode = Boolean(
      options.pullRequestUrl ||
      (options.repo && options.pullRequestNumber) ||
      (options.pullRequestNumber && !directoryOrUrl),
    );

    let rootDirectory: string;
    let cloneCleanup: (() => Promise<void>) | undefined;
    let isRemoteReview = false;

    const azureUrl =
      (isPositionalAzureUrl ? directoryOrUrl : undefined) ??
      (isFlagRemoteMode && isFlagAzureUrl ? options.pullRequestUrl : undefined);

    const gitlabMrUrl =
      (isPositionalGitlabUrl ? directoryOrUrl : undefined) ??
      (isFlagRemoteMode && isFlagGitlabUrl ? options.pullRequestUrl : undefined);

    const bitbucketPrUrl =
      (isPositionalBitbucketUrl ? directoryOrUrl : undefined) ??
      (isFlagRemoteMode && isFlagBitbucketUrl ? options.pullRequestUrl : undefined);

    if (azureUrl) {
      // --- Azure DevOps PR URL Mode: local-first, fall back to clone ---
      const parsed = parseAzureDevOpsPrUrl(azureUrl);
      const { organizationUrl, project, repo, prNumber } = parsed;

      console.log(chalk.blue(`PR #${String(prNumber)} from ${project}/${repo}`));

      const localPath = findLocalProjectByAzureRepo(repo);

      if (localPath) {
        console.log(chalk.blue(`Found local checkout: ${localPath}`));
        rootDirectory = localPath;

        const token = resolveAzureDevOpsToken(options.azureToken);
        if (token) {
          options.azureToken = token;
        }

        let branches:
          | { headBranch: string; baseBranch: string; title?: string; description?: string }
          | undefined;

        if (token) {
          try {
            const prInfo = await fetchAzurePullRequestInfo(
              organizationUrl,
              project,
              repo,
              prNumber,
              token,
            );
            branches = {
              baseBranch: prInfo.baseBranch,
              headBranch: prInfo.headBranch,
              ...(prInfo.title ? { title: prInfo.title } : {}),
              ...(prInfo.description ? { description: prInfo.description } : {}),
            };
          } catch {
            branches = undefined;
          }
        }

        if (!branches) {
          branches = fetchAzurePrBranchesWithAzCli(prNumber, organizationUrl, localPath);
        }

        if (branches) {
          console.log(chalk.blue(`Branches: ${branches.headBranch} → ${branches.baseBranch}`));
          if (branches.title !== undefined) {
            console.log(chalk.blue(`PR: ${branches.title}`));
            options.pullRequestTitle = branches.title;
          }
          if (branches.description !== undefined) {
            options.pullRequestDescription = branches.description;
          }

          // Fetch remote refs so we have up-to-date origin/<branch>
          try {
            execSync(`git fetch origin ${branches.headBranch} ${branches.baseBranch}`, {
              cwd: localPath,
              encoding: 'utf8',
              stdio: 'pipe',
            });
          } catch {
            console.log(chalk.yellow('Warning: git fetch failed, using existing local refs'));
          }

          options.pullRequestBase = `origin/${branches.baseBranch}`;
          options.pullRequestHead = `origin/${branches.headBranch}`;
          options.pullRequestNumber = String(prNumber);

          console.log(chalk.green('Using local checkout for PR review'));
        } else {
          // az CLI and API failed — fall back to interactive branch selection
          console.log(
            chalk.yellow(
              'Could not fetch PR branch info via Azure API or az CLI, using interactive selection',
            ),
          );

          if (!options.pullRequestBase) {
            if (options.nonInteractive === true) {
              console.error(
                chalk.red(
                  'Error: could not determine PR branches via Azure API or az CLI; ' +
                    '--non-interactive requires --pr-base in this case.',
                ),
              );
              process.exit(1);
            }
            options.pullRequestBase = await selectBaseBranch(rootDirectory);
          }
          saveLastBaseBranch(rootDirectory, options.pullRequestBase);

          if (!options.pullRequestHead) {
            options.pullRequestHead = 'HEAD';
          }
          options.pullRequestNumber = String(prNumber);
        }
      } else {
        // --- No local checkout: remote clone flow for Azure DevOps ---
        const token = resolveAzureDevOpsToken(options.azureToken);
        if (!token) {
          console.error(
            chalk.red(
              'Error: No local checkout found for Azure DevOps repo ' +
                `"${repo}" and an Azure DevOps token is required to clone. ` +
                'Provide via --azure-token, AZURE_DEVOPS_TOKEN, SYSTEM_ACCESSTOKEN, `az login`, ' +
                'or run from within the project directory.',
            ),
          );
          process.exit(1);
        }

        console.log(chalk.blue(`No local checkout found. Cloning ${project}/${repo}...`));
        const prInfo = await fetchAzurePullRequestInfo(
          organizationUrl,
          project,
          repo,
          prNumber,
          token,
        );
        console.log(chalk.blue(`PR: ${prInfo.title}`));
        console.log(chalk.blue(`Branches: ${prInfo.headBranch} → ${prInfo.baseBranch}`));

        const cloneResult = await cloneForPullRequestReview(prInfo, buildAzureAuthHeader(token), {
          shouldInstallDeps: options.installDeps,
          shouldAllowInstallScripts: options.allowInstallScripts,
        });

        rootDirectory = cloneResult.cloneDirectory;
        cloneCleanup = cloneResult.cleanup;
        isRemoteReview = true;
        options.isForkPullRequest = prInfo.isFromFork;

        options.pullRequestBase = cloneResult.baseBranchRef;
        options.pullRequestHead = 'HEAD';
        options.azureToken = token;
        options.pullRequestNumber = String(prNumber);
        options.pullRequestTitle = prInfo.title;
        if (prInfo.description !== undefined) {
          options.pullRequestDescription = prInfo.description;
        }

        console.log(chalk.green('Repository cloned successfully'));
      }
    } else if (gitlabMrUrl) {
      // --- GitLab MR URL Mode: local-first, fall back to clone ---
      const parsed = parseGitlabMrUrl(gitlabMrUrl);
      const { host, projectPath, mrIid } = parsed;

      console.log(chalk.blue(`MR #${String(mrIid)} from ${projectPath}`));

      const localPath = findLocalProjectByGitlabRepo(host, projectPath);

      if (localPath) {
        console.log(chalk.blue(`Found local checkout: ${localPath}`));
        rootDirectory = localPath;

        const token = resolveGitlabToken(options.gitlabToken);
        if (token) {
          options.gitlabToken = token.token;
        }

        let branches:
          | { headBranch: string; baseBranch: string; title?: string; description?: string }
          | undefined;

        if (token) {
          try {
            const mrInfo = await fetchGitlabMergeRequestInfo(host, projectPath, mrIid, token);
            branches = {
              baseBranch: mrInfo.baseBranch,
              headBranch: mrInfo.headBranch,
              ...(mrInfo.title ? { title: mrInfo.title } : {}),
              ...(mrInfo.description ? { description: mrInfo.description } : {}),
            };
          } catch {
            branches = undefined;
          }
        }

        if (!branches) {
          branches = fetchGitlabMrBranchesWithGlabCli(mrIid, localPath);
        }

        if (branches) {
          console.log(chalk.blue(`Branches: ${branches.headBranch} → ${branches.baseBranch}`));
          if (branches.title !== undefined) {
            console.log(chalk.blue(`MR: ${branches.title}`));
            options.pullRequestTitle = branches.title;
          }
          if (branches.description !== undefined) {
            options.pullRequestDescription = branches.description;
          }

          // Fetch remote refs so we have up-to-date origin/<branch>
          try {
            execSync(`git fetch origin ${branches.headBranch} ${branches.baseBranch}`, {
              cwd: localPath,
              encoding: 'utf8',
              stdio: 'pipe',
            });
          } catch {
            console.log(chalk.yellow('Warning: git fetch failed, using existing local refs'));
          }

          options.pullRequestBase = `origin/${branches.baseBranch}`;
          options.pullRequestHead = `origin/${branches.headBranch}`;
          options.pullRequestNumber = String(mrIid);

          console.log(chalk.green('Using local checkout for MR review'));
        } else {
          // glab CLI and API failed — fall back to interactive branch selection
          console.log(
            chalk.yellow(
              'Could not fetch MR branch info via GitLab API or glab CLI, using interactive selection',
            ),
          );

          if (!options.pullRequestBase) {
            if (options.nonInteractive === true) {
              console.error(
                chalk.red(
                  'Error: could not determine MR branches via GitLab API or glab CLI; ' +
                    '--non-interactive requires --pr-base in this case.',
                ),
              );
              process.exit(1);
            }
            options.pullRequestBase = await selectBaseBranch(rootDirectory);
          }
          saveLastBaseBranch(rootDirectory, options.pullRequestBase);

          if (!options.pullRequestHead) {
            options.pullRequestHead = 'HEAD';
          }
          options.pullRequestNumber = String(mrIid);
        }
      } else {
        // --- No local checkout: remote clone flow for GitLab ---
        const token = resolveGitlabToken(options.gitlabToken);
        if (!token) {
          console.error(
            chalk.red(
              'Error: No local checkout found for GitLab repo ' +
                `"${projectPath}" and a GitLab token is required to clone. ` +
                'Provide via --gitlab-token, GITLAB_TOKEN, ' +
                'or run from within the project directory.',
            ),
          );
          process.exit(1);
        }

        console.log(chalk.blue(`No local checkout found. Cloning ${projectPath}...`));
        const mrInfo = await fetchGitlabMergeRequestInfo(host, projectPath, mrIid, token);
        console.log(chalk.blue(`MR: ${mrInfo.title}`));
        console.log(chalk.blue(`Branches: ${mrInfo.headBranch} → ${mrInfo.baseBranch}`));

        if (mrInfo.isFromFork) {
          console.log(chalk.yellow('Note: This MR is from a fork'));
        }

        const cloneResult = await cloneForPullRequestReview(
          { ...mrInfo, number: mrInfo.iid },
          buildGitlabGitAuthHeader(token),
          {
            shouldInstallDeps: options.installDeps,
            shouldAllowInstallScripts: options.allowInstallScripts,
          },
        );

        rootDirectory = cloneResult.cloneDirectory;
        cloneCleanup = cloneResult.cleanup;
        isRemoteReview = true;
        options.isForkPullRequest = mrInfo.isFromFork;

        options.pullRequestBase = cloneResult.baseBranchRef;
        options.pullRequestHead = 'HEAD';
        options.gitlabToken = token.token;
        options.pullRequestNumber = String(mrIid);
        options.pullRequestTitle = mrInfo.title;
        if (mrInfo.description !== undefined) {
          options.pullRequestDescription = mrInfo.description;
        }

        console.log(chalk.green('Repository cloned successfully'));
      }
    } else if (bitbucketPrUrl) {
      // --- Bitbucket PR URL Mode: local-first, fall back to clone ---
      const parsed = parseBitbucketPrUrl(bitbucketPrUrl);
      const { workspace, repoSlug, prId } = parsed;

      console.log(chalk.blue(`PR #${String(prId)} from ${workspace}/${repoSlug}`));

      const localPath = findLocalProjectByBitbucketRepo(workspace, repoSlug);

      if (localPath) {
        console.log(chalk.blue(`Found local checkout: ${localPath}`));
        rootDirectory = localPath;

        const token = resolveBitbucketToken(options.bitbucketToken);
        // Only a bearer-style token collapses to a single string that
        // --bitbucket-token/BITBUCKET_TOKEN can round-trip through; basic-auth
        // credentials (BITBUCKET_EMAIL + BITBUCKET_API_TOKEN) stay in the
        // environment and are re-resolved from there downstream.
        if (token?.kind === 'bearer') {
          options.bitbucketToken = token.token;
        }

        let branches:
          | { headBranch: string; baseBranch: string; title?: string; description?: string }
          | undefined;

        if (token) {
          try {
            const prInfo = await fetchBitbucketPullRequestInfo(workspace, repoSlug, prId, token);
            branches = {
              baseBranch: prInfo.baseBranch,
              headBranch: prInfo.headBranch,
              ...(prInfo.title ? { title: prInfo.title } : {}),
              ...(prInfo.description ? { description: prInfo.description } : {}),
            };
          } catch {
            branches = undefined;
          }
        }

        if (branches) {
          console.log(chalk.blue(`Branches: ${branches.headBranch} → ${branches.baseBranch}`));
          if (branches.title !== undefined) {
            console.log(chalk.blue(`PR: ${branches.title}`));
            options.pullRequestTitle = branches.title;
          }
          if (branches.description !== undefined) {
            options.pullRequestDescription = branches.description;
          }

          // Fetch remote refs so we have up-to-date origin/<branch>
          try {
            execSync(`git fetch origin ${branches.headBranch} ${branches.baseBranch}`, {
              cwd: localPath,
              encoding: 'utf8',
              stdio: 'pipe',
            });
          } catch {
            console.log(chalk.yellow('Warning: git fetch failed, using existing local refs'));
          }

          options.pullRequestBase = `origin/${branches.baseBranch}`;
          options.pullRequestHead = `origin/${branches.headBranch}`;
          options.pullRequestNumber = String(prId);

          console.log(chalk.green('Using local checkout for PR review'));
        } else {
          // No token, or the Bitbucket API call failed — Bitbucket has no CLI
          // fallback to try, so fall back straight to interactive branch selection
          console.log(
            chalk.yellow(
              'Could not fetch PR branch info via Bitbucket API, using interactive selection',
            ),
          );

          if (!options.pullRequestBase) {
            if (options.nonInteractive === true) {
              console.error(
                chalk.red(
                  'Error: could not determine PR branches via Bitbucket API; ' +
                    '--non-interactive requires --pr-base in this case.',
                ),
              );
              process.exit(1);
            }
            options.pullRequestBase = await selectBaseBranch(rootDirectory);
          }
          saveLastBaseBranch(rootDirectory, options.pullRequestBase);

          if (!options.pullRequestHead) {
            options.pullRequestHead = 'HEAD';
          }
          options.pullRequestNumber = String(prId);
        }
      } else {
        // --- No local checkout: remote clone flow for Bitbucket ---
        const token = resolveBitbucketToken(options.bitbucketToken);
        if (!token) {
          console.error(
            chalk.red(
              'Error: No local checkout found for Bitbucket repo ' +
                `"${repoSlug}" and Bitbucket credentials are required to clone. ` +
                'Provide via --bitbucket-token, BITBUCKET_TOKEN, or ' +
                'BITBUCKET_EMAIL + BITBUCKET_API_TOKEN, ' +
                'or run from within the project directory.',
            ),
          );
          process.exit(1);
        }

        console.log(chalk.blue(`No local checkout found. Cloning ${workspace}/${repoSlug}...`));
        const prInfo = await fetchBitbucketPullRequestInfo(workspace, repoSlug, prId, token);
        console.log(chalk.blue(`PR: ${prInfo.title}`));
        console.log(chalk.blue(`Branches: ${prInfo.headBranch} → ${prInfo.baseBranch}`));

        if (prInfo.isFromFork) {
          console.log(chalk.yellow('Note: This PR is from a fork'));
        }

        const cloneResult = await cloneForPullRequestReview(
          { ...prInfo, number: prInfo.id },
          buildBitbucketGitAuthHeader(token),
          {
            shouldInstallDeps: options.installDeps,
            shouldAllowInstallScripts: options.allowInstallScripts,
          },
        );

        rootDirectory = cloneResult.cloneDirectory;
        cloneCleanup = cloneResult.cleanup;
        isRemoteReview = true;
        options.isForkPullRequest = prInfo.isFromFork;

        options.pullRequestBase = cloneResult.baseBranchRef;
        options.pullRequestHead = 'HEAD';
        if (token.kind === 'bearer') {
          options.bitbucketToken = token.token;
        }
        options.pullRequestNumber = String(prId);
        options.pullRequestTitle = prInfo.title;
        if (prInfo.description !== undefined) {
          options.pullRequestDescription = prInfo.description;
        }

        console.log(chalk.green('Repository cloned successfully'));
      }
    } else if (isPositionalGithubUrl && directoryOrUrl) {
      // --- Smart GitHub PR URL Mode: local-first, fall back to clone ---
      const parsed = parseGithubPrUrl(directoryOrUrl);
      const { owner, repo, prNumber } = parsed;

      console.log(chalk.blue(`PR #${String(prNumber)} from ${owner}/${repo}`));

      // 1. Try to find a local checkout
      const localPath = findLocalProjectByRepo(owner, repo);

      if (localPath) {
        // --- Local checkout found: use gh CLI for branch info ---
        console.log(chalk.blue(`Found local checkout: ${localPath}`));

        const branches = fetchPrBranchesWithGhCli(prNumber, owner, repo, localPath);

        if (branches) {
          console.log(chalk.blue(`Branches: ${branches.headBranch} → ${branches.baseBranch}`));
          if (branches.title !== undefined) {
            console.log(chalk.blue(`PR: ${branches.title}`));
            options.pullRequestTitle = branches.title;
          }
          if (branches.description !== undefined) {
            options.pullRequestDescription = branches.description;
          }

          // Fetch remote refs so we have up-to-date origin/<branch>
          try {
            execSync(`git fetch origin ${branches.headBranch} ${branches.baseBranch}`, {
              cwd: localPath,
              encoding: 'utf8',
              stdio: 'pipe',
            });
          } catch {
            console.log(chalk.yellow('Warning: git fetch failed, using existing local refs'));
          }

          rootDirectory = localPath;
          options.pullRequestBase = `origin/${branches.baseBranch}`;
          options.pullRequestHead = `origin/${branches.headBranch}`;

          // Set PR metadata for GitHub comment posting if token is available
          const token = resolveGithubToken(options.githubToken);
          if (token) {
            options.githubToken = token;
          }
          options.pullRequestNumber = String(prNumber);

          console.log(chalk.green('Using local checkout for PR review'));
        } else {
          // gh CLI failed — fall back to interactive branch selection
          console.log(
            chalk.yellow('Could not fetch PR branch info via gh CLI, using interactive selection'),
          );
          rootDirectory = localPath;

          if (!options.pullRequestBase) {
            if (options.nonInteractive === true) {
              console.error(
                chalk.red(
                  'Error: could not determine PR branches via gh CLI; ' +
                    '--non-interactive requires --pr-base in this case.',
                ),
              );
              process.exit(1);
            }
            options.pullRequestBase = await selectBaseBranch(rootDirectory);
          }
          saveLastBaseBranch(rootDirectory, options.pullRequestBase);

          if (!options.pullRequestHead) {
            options.pullRequestHead = 'HEAD';
          }

          options.pullRequestNumber = String(prNumber);
        }
      } else {
        // --- No local checkout: fall back to remote clone flow ---
        const token = resolveGithubToken(options.githubToken);
        if (!token) {
          console.error(
            chalk.red(
              'Error: No local checkout found for ' +
                `${owner}/${repo} and a GitHub token is required to clone. ` +
                'Provide via --github-token, GITHUB_TOKEN, `gh auth login`, ' +
                'or run from within the project directory.',
            ),
          );
          process.exit(1);
        }

        console.log(chalk.blue(`No local checkout found. Cloning ${owner}/${repo}...`));
        const prInfo = await fetchPullRequestInfo(owner, repo, prNumber, token);
        console.log(chalk.blue(`PR: ${prInfo.title}`));
        console.log(chalk.blue(`Branches: ${prInfo.headBranch} → ${prInfo.baseBranch}`));

        if (prInfo.isFromFork) {
          console.log(chalk.yellow('Note: This PR is from a fork'));
        }

        const cloneResult = await cloneForPullRequestReview(
          prInfo,
          buildGithubGitAuthHeader(token),
          {
            shouldInstallDeps: options.installDeps,
            shouldAllowInstallScripts: options.allowInstallScripts,
          },
        );

        rootDirectory = cloneResult.cloneDirectory;
        cloneCleanup = cloneResult.cleanup;
        isRemoteReview = true;
        options.isForkPullRequest = prInfo.isFromFork;

        options.pullRequestBase = cloneResult.baseBranchRef;
        options.pullRequestHead = 'HEAD';
        options.githubToken = token;
        options.pullRequestNumber = String(prNumber);
        options.pullRequestTitle = prInfo.title;
        if (prInfo.description !== undefined) {
          options.pullRequestDescription = prInfo.description;
        }

        console.log(chalk.green('Repository cloned successfully'));
      }
    } else if (isFlagRemoteMode) {
      // --- Remote PR Review Mode (via flags) ---
      const token = resolveGithubToken(options.githubToken);
      if (!token) {
        console.error(
          chalk.red(
            'Error: a GitHub token is required for remote PR review. ' +
              'Provide via --github-token, GITHUB_TOKEN, or `gh auth login`.',
          ),
        );
        process.exit(1);
      }

      let owner: string;
      let repo: string;
      let prNumber: number;

      if (options.pullRequestUrl) {
        const parsed = parseGithubPrUrl(options.pullRequestUrl);
        owner = parsed.owner;
        repo = parsed.repo;
        prNumber = parsed.prNumber;
      } else if (options.repo) {
        const parts = options.repo.split('/');
        if (parts.length !== 2 || !parts[0] || !parts[1]) {
          console.error(chalk.red('Error: --repo must be in the format owner/repo'));
          process.exit(1);
        }
        owner = parts[0];
        repo = parts[1];
        prNumber = Number(options.pullRequestNumber);
      } else {
        const detected = detectRepoFromGitRemote(process.cwd());
        owner = detected.owner;
        repo = detected.repo;
        prNumber = Number(options.pullRequestNumber);
      }

      if (Number.isNaN(prNumber) || prNumber <= 0) {
        console.error(chalk.red('Error: Invalid PR number'));
        process.exit(1);
      }

      console.log(chalk.blue(`Fetching PR #${String(prNumber)} from ${owner}/${repo}...`));
      const prInfo = await fetchPullRequestInfo(owner, repo, prNumber, token);
      console.log(chalk.blue(`PR: ${prInfo.title}`));
      console.log(chalk.blue(`Branches: ${prInfo.headBranch} → ${prInfo.baseBranch}`));

      if (prInfo.isFromFork) {
        console.log(chalk.yellow('Note: This PR is from a fork'));
      }

      console.log(chalk.blue('Cloning repository...'));
      const cloneResult = await cloneForPullRequestReview(prInfo, buildGithubGitAuthHeader(token), {
        shouldInstallDeps: options.installDeps,
        shouldAllowInstallScripts: options.allowInstallScripts,
      });

      rootDirectory = cloneResult.cloneDirectory;
      cloneCleanup = cloneResult.cleanup;
      isRemoteReview = true;
      options.isForkPullRequest = prInfo.isFromFork;

      options.pullRequestBase = cloneResult.baseBranchRef;
      options.pullRequestHead = 'HEAD';
      options.githubToken = token;
      options.pullRequestNumber = String(prNumber);
      options.pullRequestTitle = prInfo.title;
      if (prInfo.description !== undefined) {
        options.pullRequestDescription = prInfo.description;
      }

      console.log(chalk.green('Repository cloned successfully'));
    } else {
      // --- Local PR Review Mode ---
      if (directoryOrUrl) {
        rootDirectory = path.resolve(process.cwd(), directoryOrUrl);
      } else if (options.nonInteractive === true) {
        rootDirectory = process.cwd();
      } else {
        rootDirectory = await selectProjectDirectory();
      }
      console.log(chalk.blue(`Project: ${rootDirectory}`));

      // Base Branch Selection
      if (!options.pullRequestBase) {
        if (options.nonInteractive === true) {
          console.error(
            chalk.red('Error: --non-interactive requires --pr-base (or --pr-url) to be set.'),
          );
          process.exit(1);
        }
        options.pullRequestBase = await selectBaseBranch(rootDirectory);
      }

      saveLastBaseBranch(rootDirectory, options.pullRequestBase);
      console.log(chalk.blue(`Base branch: ${options.pullRequestBase}`));

      // Head Branch Selection
      if (!options.pullRequestHead) {
        options.pullRequestHead = 'HEAD';
      }
      console.log(chalk.blue(`Head: ${options.pullRequestHead}`));
    }

    try {
      // --- AI Provider / Model Selection ---
      const aiService = await selectAiProvider(options);

      // --- Aspect Selection ---
      const hasAiKeys = hasAnyCloudAiCredentials(options);
      const builtInAspects = getAvailableAspects(aiService || (hasAiKeys ? {} : undefined));
      const plugins = await loadConfiguredPlugins(rootDirectory, options);
      const availableAspects = [...builtInAspects, ...plugins.aspects];
      let candidateAspects = availableAspects.filter((a) => a.isPullRequestRelevant);

      // In remote mode without --install-deps, filter out aspects that require local tooling
      if (isRemoteReview && !options.installDeps) {
        const toolingAspects = candidateAspects.filter((a) => a.isLocalToolingRequired);
        if (toolingAspects.length > 0) {
          console.log(
            chalk.yellow(
              `\nNote: ${String(toolingAspects.length)} aspect(s) require local tooling and are excluded ` +
                'in remote mode without --install-deps:',
            ),
          );
          for (const aspect of toolingAspects) {
            console.log(chalk.yellow(`  - ${aspect.name}`));
          }
          candidateAspects = candidateAspects.filter((a) => !a.isLocalToolingRequired);
        }
      }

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

      // --- Provider & Posting Info ---
      const githubToken = resolveGithubToken(options.githubToken);
      const azureToken = resolveAzureDevOpsToken(options.azureToken);
      const gitlabResolvedToken = resolveGitlabToken(options.gitlabToken);
      const bitbucketResolvedToken = resolveBitbucketToken(options.bitbucketToken);
      const pullRequestNumber =
        options.pullRequestNumber ??
        process.env['PR_NUMBER'] ??
        process.env['SYSTEM_PULLREQUEST_PULLREQUESTID'] ??
        process.env['SYSTEM_PULLREQUEST_PULLREQUESTNUMBER'];

      const isAzurePr = Boolean(
        isPositionalAzureUrl ||
        isFlagAzureUrl ||
        (azureToken && !githubToken) ||
        (options.pullRequestUrl &&
          /^https?:\/\/(?:dev\.azure\.com|[^.]+\.visualstudio\.com)/.test(options.pullRequestUrl)),
      );

      const isGitlabMr = Boolean(
        !isAzurePr &&
        (isPositionalGitlabUrl ||
          isFlagGitlabUrl ||
          (gitlabResolvedToken && !githubToken) ||
          (options.pullRequestUrl && /\/-\/merge_requests\/\d+/.test(options.pullRequestUrl))),
      );

      const isBitbucketPr = Boolean(
        !isAzurePr &&
        !isGitlabMr &&
        (isPositionalBitbucketUrl ||
          isFlagBitbucketUrl ||
          (bitbucketResolvedToken && !githubToken) ||
          options.pullRequestUrl?.includes('bitbucket.org')),
      );

      if (isAzurePr && azureToken && pullRequestNumber) {
        options.azureToken = azureToken;
        options.pullRequestNumber = pullRequestNumber;
        console.log(
          chalk.blue(`Azure DevOps PR #${pullRequestNumber} — will post comments after audit`),
        );
      } else if (isGitlabMr && gitlabResolvedToken && pullRequestNumber) {
        options.gitlabToken = gitlabResolvedToken.token;
        options.pullRequestNumber = pullRequestNumber;
        console.log(chalk.blue(`GitLab MR #${pullRequestNumber} — will post comments after audit`));
      } else if (isBitbucketPr && bitbucketResolvedToken && pullRequestNumber) {
        if (bitbucketResolvedToken.kind === 'bearer') {
          options.bitbucketToken = bitbucketResolvedToken.token;
        }
        options.pullRequestNumber = pullRequestNumber;
        console.log(
          chalk.blue(`Bitbucket PR #${pullRequestNumber} — will post comments after audit`),
        );
      } else if (githubToken && pullRequestNumber) {
        options.githubToken = githubToken;
        options.pullRequestNumber = pullRequestNumber;
        console.log(chalk.blue(`GitHub PR #${pullRequestNumber} — will post comment after audit`));
      }

      // --- Report Format Selection ---
      if (!options.report && options.nonInteractive === true) {
        if (isAzurePr && azureToken && pullRequestNumber) {
          options.report = 'azure-inline-all';
        } else if (isGitlabMr && gitlabResolvedToken && pullRequestNumber) {
          options.report = 'gitlab-inline-all';
        } else if (isBitbucketPr && bitbucketResolvedToken && pullRequestNumber) {
          options.report = 'bitbucket-inline-all';
        } else if (githubToken && pullRequestNumber) {
          options.report = 'github-inline-all';
        } else {
          options.report = 'markdown';
        }
        console.log(chalk.blue(`Report format (non-interactive): ${options.report}`));
      }

      if (!options.report) {
        const inquirerModule = await import('inquirer');
        const inquirer = inquirerModule.default;
        const choices: Array<{ name: string; value: string }> = [
          { name: 'Markdown', value: 'markdown' },
          { name: 'HTML', value: 'html' },
          { name: 'AI Prompt', value: 'prompt' },
        ];

        if (isAzurePr && pullRequestNumber) {
          choices.push(
            { name: 'Create PR comment for all issues', value: 'azure-inline-all' },
            { name: 'Create PR comment for selected issues', value: 'azure-inline-select' },
          );
        } else if (isGitlabMr && pullRequestNumber) {
          choices.push(
            { name: 'Create MR comment for all issues', value: 'gitlab-inline-all' },
            { name: 'Create MR comment for selected issues', value: 'gitlab-inline-select' },
          );
        } else if (isBitbucketPr && pullRequestNumber) {
          choices.push(
            { name: 'Create PR comment for all issues', value: 'bitbucket-inline-all' },
            { name: 'Create PR comment for selected issues', value: 'bitbucket-inline-select' },
          );
        } else if (pullRequestNumber) {
          choices.push(
            { name: 'Create PR comment for all issues', value: 'github-inline-all' },
            { name: 'Create PR comment for selected issues', value: 'github-inline-select' },
          );
        }

        const { format } = (await inquirer.prompt([
          {
            type: 'list',
            name: 'format',
            message: 'Select report format:',
            choices,
            default: 'markdown',
          },
        ])) as { format: string };
        options.report = format;

        const isGitHubInlineFormat =
          format === 'github-inline-all' || format === 'github-inline-select';
        if (isGitHubInlineFormat && !githubToken) {
          console.log(
            chalk.yellow(
              'Warning: No GitHub token found. Set GITHUB_TOKEN, pass --github-token, ' +
                'or run `gh auth login` to post PR comments.',
            ),
          );
        }

        const isAzureInlineFormat =
          format === 'azure-inline-all' || format === 'azure-inline-select';
        if (isAzureInlineFormat && !azureToken) {
          console.log(
            chalk.yellow(
              'Warning: No Azure DevOps token found. Set AZURE_DEVOPS_TOKEN, SYSTEM_ACCESSTOKEN, ' +
                'pass --azure-token, or run `az login` to post PR comments.',
            ),
          );
        }

        const isGitlabInlineFormat =
          format === 'gitlab-inline-all' || format === 'gitlab-inline-select';
        if (isGitlabInlineFormat && !gitlabResolvedToken) {
          console.log(
            chalk.yellow(
              'Warning: No GitLab token found. Set GITLAB_TOKEN, ' +
                'pass --gitlab-token to post MR comments.',
            ),
          );
        }

        const isBitbucketInlineFormat =
          format === 'bitbucket-inline-all' || format === 'bitbucket-inline-select';
        if (isBitbucketInlineFormat && !bitbucketResolvedToken) {
          console.log(
            chalk.yellow(
              'Warning: No Bitbucket credentials found. Set BITBUCKET_TOKEN, or BITBUCKET_EMAIL ' +
                '+ BITBUCKET_API_TOKEN, or pass --bitbucket-token to post PR comments.',
            ),
          );
        }
      }

      // --- Level Filter Selection ---
      options.levelFilter = options.level
        ? options.level
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter((s): s is Severity => allSeverityLevels.includes(s as Severity))
        : await selectLevelFilter();

      // --- Diff-Aware Scope Selection ---
      if (!options.diffAware) {
        if (options.onlyChangedLines === true || options.strictDiff === true) {
          options.diffAware = 'suppress';
        } else if (options.nonInteractive === true) {
          options.diffAware = 'suppress';
        } else {
          options.diffAware = await selectDiffAwareScope();
        }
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
      if (cloneCleanup) {
        console.log(chalk.blue('Cleaning up temporary clone...'));
        await cloneCleanup();
      }
    }
  });

program.parse();
