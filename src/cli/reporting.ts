import chalk from 'chalk';
import path from 'node:path';

import { isNonInteractiveMode, type CliOptions, type ProjectInfo } from '../cli/options';
import { type ScoreComparison } from '../core/ScoreHistory';
import { type AiService } from '../services/AiService';
import { type AspectId, type AuditCategory, type AuditConfig, type AuditResult } from '../types';

export async function generateReport(
  result: AuditResult,
  format: string | undefined,
  reporters: {
    htmlReporter: {
      generateHtml: (
        result: AuditResult,
        aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
        projectRoot?: string,
        issuesOnly?: boolean,
        config?: AuditConfig,
        scoreComparison?: ScoreComparison,
      ) => string;
    };
    jsonReporter: { generateJson: (result: AuditResult) => string };
    promptReporter: { generatePrompt: (result: AuditResult) => string };
    reportGenerator: {
      generateMarkdown: (
        result: AuditResult,
        config?: AuditConfig,
        aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
        scoreComparison?: ScoreComparison,
        issuesOnly?: boolean,
      ) => string;
    };
    sarifReporter: { generateSarif: (result: AuditResult) => string };
    pdfReporter: {
      generatePdf: (
        result: AuditResult,
        aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
      ) => Promise<Buffer>;
    };
  },
  config?: AuditConfig,
  aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
  scoreComparison?: ScoreComparison,
  projectRoot?: string,
  issuesOnly = false,
): Promise<{ content: string | Buffer; extension: string }> {
  if (format === 'html') {
    return {
      content: reporters.htmlReporter.generateHtml(
        result,
        aspectCategories,
        projectRoot,
        issuesOnly,
        config,
        scoreComparison,
      ),
      extension: 'html',
    };
  }
  if (format === 'json') {
    return { content: reporters.jsonReporter.generateJson(result), extension: 'json' };
  }
  if (format === 'prompt') {
    return { content: reporters.promptReporter.generatePrompt(result), extension: 'prompt.md' };
  }
  if (format === 'sarif') {
    return { content: reporters.sarifReporter.generateSarif(result), extension: 'sarif' };
  }
  if (format === 'pdf') {
    return {
      content: await reporters.pdfReporter.generatePdf(result, aspectCategories),
      extension: 'pdf',
    };
  }
  return {
    content: reporters.reportGenerator.generateMarkdown(
      result,
      config,
      aspectCategories,
      scoreComparison,
      issuesOnly,
    ),
    extension: 'md',
  };
}

async function promptOverwrite(outputFilename: string, outputPath: string): Promise<boolean> {
  const fs = await import('node:fs/promises');
  try {
    await fs.access(outputPath);
    if (isNonInteractiveMode()) return true;
    const inquirerModule = await import('inquirer');
    const inquirer = inquirerModule.default;
    const { overwrite } = (await inquirer.prompt([
      {
        type: 'confirm',
        name: 'overwrite',
        message: `File ${outputFilename} already exists. Overwrite?`,
        default: false,
      },
    ])) as { overwrite: boolean };
    return overwrite;
  } catch (error) {
    if ((error as { code?: string }).code !== 'ENOENT') {
      console.debug(`Unexpected error accessing ${outputPath}:`, error);
    }
    return true; // File doesn't exist, safe to write
  }
}

async function openInBrowser(target: string, description = 'report'): Promise<void> {
  const { execFile } = await import('node:child_process');
  let openCommand = 'xdg-open';
  if (process.platform === 'darwin') {
    openCommand = 'open';
  } else if (process.platform === 'win32') {
    openCommand = 'start';
  }

  execFile(openCommand, [target], (error) => {
    if (error) {
      console.debug(`Failed to open ${description} automatically:`, error);
    } else {
      console.log(chalk.blue(`Opening ${description} in browser...`));
    }
  });
}

export async function openPullRequestPage(options: CliOptions, projectPath: string): Promise<void> {
  if (!options.pullRequestNumber) return;

  let url = options.pullRequestUrl;
  if (!url) {
    if (
      options.azureToken !== undefined ||
      options.report === 'azure-inline-all' ||
      options.report === 'azure-inline-select'
    ) {
      try {
        const { azureDevOpsPrReporter } = await import('../reporters/AzureDevOpsPrReporter');
        url = await azureDevOpsPrReporter.getPullRequestUrl(options.pullRequestNumber, projectPath);
      } catch (error) {
        console.debug('Could not determine Azure DevOps PR URL to open:', error);
      }
    } else if (
      options.gitlabToken !== undefined ||
      options.report === 'gitlab-inline-all' ||
      options.report === 'gitlab-inline-select'
    ) {
      try {
        const { gitlabMrReporter } = await import('../reporters/GitlabMrReporter');
        url = await gitlabMrReporter.getPullRequestUrl(options.pullRequestNumber, projectPath);
      } catch (error) {
        console.debug('Could not determine GitLab MR URL to open:', error);
      }
    } else if (
      options.bitbucketToken !== undefined ||
      options.report === 'bitbucket-inline-all' ||
      options.report === 'bitbucket-inline-select'
    ) {
      try {
        const { bitbucketPrReporter } = await import('../reporters/BitbucketPrReporter');
        url = await bitbucketPrReporter.getPullRequestUrl(options.pullRequestNumber, projectPath);
      } catch (error) {
        console.debug('Could not determine Bitbucket PR URL to open:', error);
      }
    } else {
      try {
        const { githubPrReporter } = await import('../reporters/GithubPrReporter');
        url = await githubPrReporter.getPullRequestUrl(options.pullRequestNumber, projectPath);
      } catch (error) {
        console.debug('Could not determine GitHub PR URL to open:', error);
      }
    }
  }

  if (url) {
    await openInBrowser(url, 'pull request');
  }
}

export async function runAiReview(
  result: AuditResult,
  aiService: AiService,
  outputPath: string,
): Promise<void> {
  const fs = await import('node:fs/promises');
  const { reportReviewer } = await import('../core/ReportReviewer');
  const { reviewReporter } = await import('../reporters/ReviewReporter');

  console.log(chalk.cyan('\nRunning AI review of audit report...'));
  const reviewResult = await reportReviewer.review(result, aiService);
  const reviewMarkdown = reviewReporter.generateMarkdown(reviewResult);

  const reviewPath = outputPath.replace(/\.\w+$/, '-review.md');
  await fs.writeFile(reviewPath, reviewMarkdown);
  console.log(chalk.green(`Review report saved to: ${reviewPath}`));
  console.log(
    chalk.bold(
      `Issues Reviewed: ${reviewResult.totalIssuesReviewed.toString()} | Concerns: ${reviewResult.totalConcerns.toString()}`,
    ),
  );
}

export async function shouldRunAiReview(
  write: boolean,
  aiService: AiService | undefined,
  options: CliOptions,
): Promise<boolean> {
  if (!write || !aiService) return false;
  if (options.review === true) return true;
  if (isNonInteractiveMode()) return false;

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { shouldReview } = (await inquirer.prompt([
    {
      type: 'confirm',
      name: 'shouldReview',
      message: 'Would you like AI to review the audit report for accuracy and quality?',
      default: false,
    },
  ])) as { shouldReview: boolean };
  return shouldReview;
}

export async function shouldRunStakeholderSummary(
  aiService: AiService | undefined,
  options: CliOptions,
): Promise<boolean> {
  if (!aiService) return false;
  if (options.explainScore === true) return true;
  if (isNonInteractiveMode()) return false;

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { shouldExplain } = (await inquirer.prompt([
    {
      type: 'confirm',
      name: 'shouldExplain',
      message: 'Would you like AI to write a non-technical summary for stakeholders?',
      default: false,
    },
  ])) as { shouldExplain: boolean };
  return shouldExplain;
}

export async function runStakeholderSummary(
  result: AuditResult,
  aiService: AiService,
  outputPath: string,
): Promise<void> {
  const fs = await import('node:fs/promises');
  const { generateStakeholderSummary, formatStakeholderSummaryAsMarkdown } =
    await import('../core/StakeholderSummary');

  console.log(chalk.cyan('\nGenerating stakeholder summary of the audit...'));

  const summaryResult = await generateStakeholderSummary(result, aiService);
  const summaryMarkdown = formatStakeholderSummaryAsMarkdown(summaryResult);

  const summaryPath = outputPath.replace(/\.\w+$/, '-summary.md');
  await fs.writeFile(summaryPath, summaryMarkdown);
  console.log(chalk.green(`Stakeholder summary saved to: ${summaryPath}`));
}

export async function writeReportToFile(
  reportsDirectory: string,
  outputFilename: string,
  reportContent: string | Buffer,
  project: ProjectInfo,
  addProjectToHistory: (projectPath: string, name: string) => void,
  options: CliOptions,
): Promise<string | undefined> {
  const fs = await import('node:fs/promises');

  try {
    await fs.mkdir(reportsDirectory, { recursive: true });
  } catch (error) {
    console.debug('Failed to create reports directory:', error);
  }

  const outputPath = path.join(reportsDirectory, outputFilename);
  const write = await promptOverwrite(outputFilename, outputPath);

  if (!write) {
    console.log(chalk.bold(`Report generation cancelled for ${project.name}.`));
    return undefined;
  }

  await fs.writeFile(outputPath, reportContent);
  console.log(chalk.green(`Report saved to: ${outputPath}`));

  addProjectToHistory(project.path, project.name);
  if (options.report === 'html' || options.report === 'prompt') {
    await openInBrowser(outputPath);
  }

  return outputPath;
}
