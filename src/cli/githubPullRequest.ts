import chalk from 'chalk';

import { isNonInteractiveMode, type CliOptions, type ProjectInfo } from '../cli/options';
import {
  computeFingerprintsByIssue,
  formatIssueLocation,
  logBatchResult,
  postSkippedAspectsNotice,
  printDryRunPlan,
  printIssuePreview,
  severityColor,
} from '../cli/pullRequestPreview';
import { generateFixesForIssues, shouldRunFixSuggestions } from '../cli/remediation';
import { openPullRequestPage } from '../cli/reporting';
import { toUnrunAspects, type CommentPlacement } from '../reporters/pr/BasePrReporter';
import { type AiService } from '../services/AiService';
import { type AuditIssue, type AuditResult, type FixSuggestion, type Severity } from '../types';
import { allSeverityLevels } from '../utils/levelFilter';

async function selectAndPostIssues(
  result: AuditResult,
  token: string,
  pullRequestNumber: string,
  projectPath: string,
  aiService: AiService | undefined,
  options: CliOptions,
): Promise<void> {
  const { githubPrReporter } = await import('../reporters/GithubPrReporter');

  console.log(chalk.cyan('Preparing PR diff context...'));
  const poster = await githubPrReporter.createInlinePoster(token, pullRequestNumber, projectPath);

  const allIssues = result.aspects.flatMap((aspect) => [...aspect.issues]);
  if (allIssues.length === 0) {
    console.log(chalk.green('No issues found — nothing to post.'));
    await postSkippedAspectsNotice(poster, result, options.dryRun === true);
    return;
  }
  const fingerprints = computeFingerprintsByIssue(result);

  if (isNonInteractiveMode()) {
    // CI mode: post everything that is new, no prompts
    let ciFixes: ReadonlyMap<AuditIssue, FixSuggestion> | undefined;
    if (options.suggestFixes === true && aiService) {
      const issuesWithFile = allIssues.filter((issue) => issue.filePath !== undefined);
      ciFixes = await generateFixesForIssues(
        issuesWithFile,
        aiService,
        projectPath,
        result.projectName,
      );
    }
    if (options.dryRun === true) {
      printDryRunPlan(poster.renderPlan(allIssues, ciFixes, fingerprints, toUnrunAspects(result)));
      return;
    }
    logBatchResult(
      await poster.postBatch(allIssues, ciFixes, fingerprints, toUnrunAspects(result)),
    );
    return;
  }

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { Separator } = inquirer;

  const placementAnnotation: Readonly<Record<CommentPlacement, string>> = {
    inline: '',
    file: chalk.yellow(' (outside diff → file-level)'),
    summary: chalk.yellow(' (not in PR → summary)'),
  };

  const severityRank = (severity: Severity): number => allSeverityLevels.indexOf(severity);
  const sortedIssues = allIssues.toSorted(
    (a, b) => severityRank(a.severity) - severityRank(b.severity),
  );

  const choices: Array<
    { name: string; value: AuditIssue; checked: boolean } | InstanceType<typeof Separator>
  > = [];
  let currentSeverity: Severity | undefined;
  for (const issue of sortedIssues) {
    if (issue.severity !== currentSeverity) {
      currentSeverity = issue.severity;
      choices.push(new Separator(`── ${currentSeverity.toUpperCase()} ${'─'.repeat(50)}`));
    }

    const placement = poster.getPlacement(issue);
    const isPosted = poster.isAlreadyPosted(issue);
    const location = formatIssueLocation(issue);
    const colorFunction = severityColor[issue.severity] ?? chalk.white;
    const name =
      colorFunction(issue.message) +
      (location === undefined ? '' : chalk.dim(` — ${location}`)) +
      placementAnnotation[placement] +
      (isPosted ? chalk.dim(' (already posted)') : '');

    choices.push({
      name,
      value: issue,
      checked: placement === 'inline' && !isPosted,
    });
  }

  const { selectedIssues } = (await inquirer.prompt([
    {
      type: 'checkbox',
      name: 'selectedIssues',
      message: 'Select issues to post to the PR',
      choices,
      pageSize: 20,
    },
  ])) as { selectedIssues: Array<AuditIssue> };

  if (selectedIssues.length === 0) {
    console.log(chalk.dim('No issues selected — nothing posted.'));
    await postSkippedAspectsNotice(poster, result, options.dryRun === true);
    return;
  }

  const { shouldReviewIndividually } = (await inquirer.prompt([
    {
      type: 'confirm',
      name: 'shouldReviewIndividually',
      message: 'Review each selected issue individually before posting?',
      default: false,
    },
  ])) as { shouldReviewIndividually: boolean };

  let issuesToPost = selectedIssues;
  if (shouldReviewIndividually) {
    const confirmedIssues: Array<AuditIssue> = [];
    for (const issue of selectedIssues) {
      printIssuePreview(issue);
      const { shouldInclude } = (await inquirer.prompt([
        {
          type: 'confirm',
          name: 'shouldInclude',
          message: 'Include this issue?',
          default: true,
        },
      ])) as { shouldInclude: boolean };
      if (shouldInclude) {
        confirmedIssues.push(issue);
      }
    }
    issuesToPost = confirmedIssues;
  }

  if (issuesToPost.length === 0) {
    console.log(chalk.dim('No issues left after review — nothing posted.'));
    await postSkippedAspectsNotice(poster, result, options.dryRun === true);
    return;
  }

  const shouldGenerateFixes = await shouldRunFixSuggestions(
    aiService,
    options,
    'Generate AI fix suggestions for the issues you post?',
    true,
  );

  let fixes: ReadonlyMap<AuditIssue, FixSuggestion> | undefined;
  if (shouldGenerateFixes && aiService) {
    console.log(chalk.cyan('Generating AI fix suggestions for selected issues...'));
    const issuesWithFile = issuesToPost.filter((issue) => issue.filePath !== undefined);
    fixes = await generateFixesForIssues(
      issuesWithFile,
      aiService,
      projectPath,
      result.projectName,
    );
    console.log(chalk.green(`Generated ${String(fixes.size)} fix suggestion(s).`));
  }

  if (options.dryRun === true) {
    printDryRunPlan(poster.renderPlan(issuesToPost, fixes, fingerprints, toUnrunAspects(result)));
    return;
  }

  console.log(chalk.cyan(`Posting ${String(issuesToPost.length)} issue(s) to the PR...`));
  const batchResult = await poster.postBatch(
    issuesToPost,
    fixes,
    fingerprints,
    toUnrunAspects(result),
  );
  logBatchResult(batchResult);
}

export async function postToGitHub(
  result: AuditResult,
  project: ProjectInfo,
  options: CliOptions,
  aiService: AiService | undefined,
): Promise<void> {
  const isInlineMode =
    options.report === 'github-inline-all' || options.report === 'github-inline-select';

  // Only post to the PR when the user explicitly chose an inline comment format.
  // Other formats (markdown, html, prompt) must never post a comment.
  if (!isInlineMode) return;

  if (!options.pullRequestNumber) return;

  if (!options.githubToken) {
    const { resolveGithubToken } = await import('../utils/githubApi');
    const resolvedToken = resolveGithubToken();
    if (resolvedToken !== undefined) {
      options.githubToken = resolvedToken;
    }
  }

  if (!options.githubToken) {
    console.error(
      chalk.red(
        'Cannot post PR comments: no GitHub token available. ' +
          'Set GITHUB_TOKEN, pass --github-token, or run `gh auth login`.',
      ),
    );
    return;
  }

  try {
    if (options.report === 'github-inline-select') {
      await selectAndPostIssues(
        result,
        options.githubToken,
        options.pullRequestNumber,
        project.path,
        aiService,
        options,
      );
      if (options.dryRun !== true) {
        console.log(chalk.green(`Done posting selected inline PR comments for ${project.name}`));
      }
    } else if (options.report === 'github-inline-all') {
      const { githubPrReporter } = await import('../reporters/GithubPrReporter');
      const poster = await githubPrReporter.createInlinePoster(
        options.githubToken,
        options.pullRequestNumber,
        project.path,
      );
      const allIssues = result.aspects.flatMap((aspect) => [...aspect.issues]);
      const issuesToPost =
        options.includeOutsideDiff === true
          ? allIssues
          : allIssues.filter((issue) => poster.getPlacement(issue) === 'inline');
      const fingerprints = computeFingerprintsByIssue(result);

      let fixes: ReadonlyMap<AuditIssue, FixSuggestion> | undefined;
      const shouldGenerateFixes = await shouldRunFixSuggestions(
        aiService,
        options,
        'Generate AI fix suggestions for the issues being posted?',
        true,
      );
      if (shouldGenerateFixes && aiService) {
        console.log(chalk.cyan('Generating AI fix suggestions for issues to post...'));
        const issuesWithFile = issuesToPost.filter((issue) => issue.filePath !== undefined);
        fixes = await generateFixesForIssues(
          issuesWithFile,
          aiService,
          project.path,
          result.projectName,
        );
        console.log(chalk.green(`Generated ${String(fixes.size)} fix suggestion(s).`));
      }

      if (options.dryRun === true) {
        printDryRunPlan(
          poster.renderPlan(issuesToPost, fixes, fingerprints, toUnrunAspects(result)),
        );
        return;
      }

      const batchResult = await githubPrReporter.postInlineComments(
        result,
        options.githubToken,
        options.pullRequestNumber,
        project.path,
        issuesToPost,
        fixes,
        fingerprints,
      );
      logBatchResult(batchResult);
      console.log(
        chalk.green(`Successfully posted inline PR comments to GitHub for ${project.name}`),
      );
    }

    if (options.dryRun !== true) {
      await openPullRequestPage(options, project.path);
    }
  } catch (error) {
    console.error(chalk.red(`Failed to post PR comment to GitHub for ${project.name}:`), error);
  }
}
