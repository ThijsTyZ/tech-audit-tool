import chalk from 'chalk';

import { isNonInteractiveMode, type CliOptions, type ProjectInfo } from '../cli/options';
import {
  computeFingerprintsByIssue,
  formatIssueLocation,
  logBatchResult,
  postSkippedAspectsNotice,
  printDryRunPlan,
  severityColor,
} from '../cli/pullRequestPreview';
import { generateFixesForIssues, shouldRunFixSuggestions } from '../cli/remediation';
import { openPullRequestPage } from '../cli/reporting';
import { toUnrunAspects, type CommentPlacement } from '../reporters/pr/BasePrReporter';
import { type AiService } from '../services/AiService';
import { type AuditIssue, type AuditResult, type FixSuggestion, type Severity } from '../types';
import { type GitlabResolvedToken } from '../utils/gitlabApi';
import { allSeverityLevels } from '../utils/levelFilter';

async function selectAndPostGitlabIssues(
  result: AuditResult,
  token: GitlabResolvedToken,
  mergeRequestNumber: string,
  projectPath: string,
  aiService: AiService | undefined,
  options: CliOptions,
): Promise<void> {
  const { gitlabMrReporter } = await import('../reporters/GitlabMrReporter');

  console.log(chalk.cyan('Preparing GitLab MR diff context...'));
  const poster = await gitlabMrReporter.createInlinePoster(token, mergeRequestNumber, projectPath);

  const allIssues = result.aspects.flatMap((aspect) => [...aspect.issues]);
  if (allIssues.length === 0) {
    console.log(chalk.green('No issues found — nothing to post.'));
    await postSkippedAspectsNotice(poster, result, options.dryRun === true);
    return;
  }
  const fingerprints = computeFingerprintsByIssue(result);

  if (isNonInteractiveMode()) {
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
    summary: chalk.yellow(' (not in MR → summary)'),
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
      (isPosted ? chalk.gray(' (already posted)') : '');

    choices.push({
      name,
      value: issue,
      checked:
        !isPosted &&
        placement === 'inline' &&
        (issue.severity === 'critical' || issue.severity === 'high'),
    });
  }

  const { selectedIssues } = (await inquirer.prompt([
    {
      type: 'checkbox',
      name: 'selectedIssues',
      message: 'Select issues to post as GitLab MR comments:',
      choices,
      pageSize: 20,
    },
  ])) as { selectedIssues: ReadonlyArray<AuditIssue> };

  if (selectedIssues.length === 0) {
    console.log(chalk.yellow('No issues selected to post.'));
    await postSkippedAspectsNotice(poster, result, options.dryRun === true);
    return;
  }

  let fixes: ReadonlyMap<AuditIssue, FixSuggestion> | undefined;
  const shouldGenerateFixes = await shouldRunFixSuggestions(
    aiService,
    options,
    'Generate AI fix suggestions for the selected issues?',
    true,
  );
  if (shouldGenerateFixes && aiService) {
    console.log(chalk.cyan('Generating AI fix suggestions for selected issues...'));
    const issuesWithFile = selectedIssues.filter((issue) => issue.filePath !== undefined);
    fixes = await generateFixesForIssues(
      issuesWithFile,
      aiService,
      projectPath,
      result.projectName,
    );
    console.log(chalk.green(`Generated ${String(fixes.size)} fix suggestion(s).`));
  }

  if (options.dryRun === true) {
    printDryRunPlan(poster.renderPlan(selectedIssues, fixes, fingerprints, toUnrunAspects(result)));
    return;
  }

  logBatchResult(
    await poster.postBatch(selectedIssues, fixes, fingerprints, toUnrunAspects(result)),
  );
}

export async function postToGitlab(
  result: AuditResult,
  project: ProjectInfo,
  options: CliOptions,
  aiService: AiService | undefined,
): Promise<void> {
  const isInlineMode =
    options.report === 'gitlab-inline-all' || options.report === 'gitlab-inline-select';

  if (!isInlineMode) return;
  if (!options.pullRequestNumber) return;

  const { resolveGitlabToken } = await import('../utils/gitlabApi');
  const resolvedToken = resolveGitlabToken(options.gitlabToken);

  if (!resolvedToken) {
    console.error(
      chalk.red(
        'Cannot post MR comments: no GitLab token available. ' +
          'Set GITLAB_TOKEN, CI_JOB_TOKEN, or pass --gitlab-token.',
      ),
    );
    return;
  }

  try {
    if (options.report === 'gitlab-inline-select') {
      await selectAndPostGitlabIssues(
        result,
        resolvedToken,
        options.pullRequestNumber,
        project.path,
        aiService,
        options,
      );
      if (options.dryRun !== true) {
        console.log(
          chalk.green(`Done posting selected inline GitLab MR comments for ${project.name}`),
        );
      }
    } else if (options.report === 'gitlab-inline-all') {
      const { gitlabMrReporter } = await import('../reporters/GitlabMrReporter');
      const poster = await gitlabMrReporter.createInlinePoster(
        resolvedToken,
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

      const batchResult = await gitlabMrReporter.postInlineComments(
        result,
        resolvedToken,
        options.pullRequestNumber,
        project.path,
        issuesToPost,
        fixes,
        fingerprints,
      );
      logBatchResult(batchResult);
      console.log(
        chalk.green(`Successfully posted inline MR comments to GitLab for ${project.name}`),
      );
    }

    if (options.dryRun !== true) {
      await openPullRequestPage(options, project.path);
    }
  } catch (error) {
    console.error(chalk.red(`Failed to post MR comment to GitLab for ${project.name}:`), error);
  }
}
