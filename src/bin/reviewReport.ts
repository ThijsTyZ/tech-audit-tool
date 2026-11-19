#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';
import fastGlob from 'fast-glob';
import fs from 'node:fs/promises';
import path from 'node:path';

import { type CliOptions, selectAiProvider } from './shared';
import { reportReviewer } from '../core/ReportReviewer';
import { reviewReporter } from '../reporters/ReviewReporter';
import { parseAuditReport } from '../utils/reportParser';
import { toolVersion } from '../version';

// Load environment variables
dotenv.config({ quiet: true });

interface ReportEntry {
  readonly filePath: string;
  readonly fileName: string;
  readonly project: string;
  readonly modifiedTime: Date;
}

async function scanReportFiles(): Promise<ReadonlyArray<ReportEntry>> {
  const reportFiles = await fastGlob('audit-reports/**/*audit*.md', {
    cwd: process.cwd(),
    stats: true,
  });

  return reportFiles
    .map((entry) => {
      const filePath = path.resolve(process.cwd(), entry.path);
      const relativePath = entry.path;
      // Extract project from path: audit-reports/{project}/file.md or audit-reports/{parent}/{child}/file.md
      const segments = relativePath.split('/');
      // Remove 'audit-reports' prefix and the filename
      const projectSegments = segments.slice(1, -1);
      const project = projectSegments.join('/');

      return {
        filePath,
        fileName: path.basename(entry.path),
        project,
        modifiedTime: entry.stats?.mtime ?? new Date(0),
      };
    })
    .toSorted((a, b) => b.modifiedTime.getTime() - a.modifiedTime.getTime());
}

function groupByProject(
  reports: ReadonlyArray<ReportEntry>,
): ReadonlyMap<string, ReadonlyArray<ReportEntry>> {
  const groups = new Map<string, Array<ReportEntry>>();
  for (const report of reports) {
    const existing = groups.get(report.project);
    if (existing) {
      existing.push(report);
    } else {
      groups.set(report.project, [report]);
    }
  }
  return groups;
}

function formatDate(date: Date): string {
  if (date.getTime() === 0) return '';
  const year = date.getFullYear().toString();
  const month = (date.getMonth() + 1).toString().padStart(2, '0');
  const day = date.getDate().toString().padStart(2, '0');
  const hours = date.getHours().toString().padStart(2, '0');
  const minutes = date.getMinutes().toString().padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

async function promptManualPath(message: string): Promise<string> {
  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { manualPath } = (await inquirer.prompt([
    {
      type: 'input',
      name: 'manualPath',
      message,
    },
  ])) as { manualPath: string };
  return path.resolve(process.cwd(), manualPath);
}

// eslint-disable-next-line @typescript-eslint/consistent-type-imports
async function registerAutocomplete(): Promise<typeof import('inquirer').default> {
  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const autocompleteModule = await import('inquirer-autocomplete-prompt');
  inquirer.registerPrompt('autocomplete', autocompleteModule.default);
  return inquirer;
}

async function selectReportInteractively(): Promise<string> {
  const allReports = await scanReportFiles();

  if (allReports.length === 0) {
    return promptManualPath('No reports found in audit-reports/. Enter path to the audit report:');
  }

  const grouped = groupByProject(allReports);
  const projectNames = [...grouped.keys()];

  // --- Step 1: Project selection ---
  let selectedProject: string;
  if (projectNames.length === 1) {
    selectedProject = projectNames[0] ?? '';
    console.log(chalk.blue(`Project: ${selectedProject}`));
  } else {
    const inquirer = await registerAutocomplete();

    const projectChoices = [
      ...projectNames.map((name) => {
        const count = grouped.get(name)?.length ?? 0;
        return {
          name: `${name} (${count.toString()} report${count === 1 ? '' : 's'})`,
          value: name,
        };
      }),
      { name: '[Enter path manually]', value: '__manual__' },
    ];

    const { project } = (await inquirer.prompt([
      {
        type: 'autocomplete',
        name: 'project',
        message: 'Select project:',
        source: (
          _answers: Record<string, unknown>,
          input: string | undefined,
        ): Promise<ReadonlyArray<{ readonly name: string; readonly value: string }>> => {
          if (!input) {
            return Promise.resolve(projectChoices);
          }
          const term = input.toLowerCase();
          return Promise.resolve(
            projectChoices.filter((choice) => choice.name.toLowerCase().includes(term)),
          );
        },
      },
    ])) as { project: string };

    if (project === '__manual__') {
      return promptManualPath('Enter path to the audit report:');
    }

    selectedProject = project;
  }

  // --- Step 2: Report selection ---
  const projectReports = grouped.get(selectedProject) ?? [];
  const inquirer = await registerAutocomplete();

  const reportChoices = [
    ...projectReports.map((report) => {
      const dateString = formatDate(report.modifiedTime);
      const label = dateString ? `${report.fileName}  (${dateString})` : report.fileName;
      return { name: label, value: report.filePath };
    }),
    { name: '[Enter path manually]', value: '__manual__' },
  ];

  const { selectedReport } = (await inquirer.prompt([
    {
      type: 'autocomplete',
      name: 'selectedReport',
      message: 'Select report:',
      source: (
        _answers: Record<string, unknown>,
        input: string | undefined,
      ): Promise<ReadonlyArray<{ readonly name: string; readonly value: string }>> => {
        if (!input) {
          return Promise.resolve(reportChoices);
        }
        const term = input.toLowerCase();
        return Promise.resolve(reportChoices.filter((c) => c.name.toLowerCase().includes(term)));
      },
    },
  ])) as { selectedReport: string };

  if (selectedReport === '__manual__') {
    return promptManualPath('Enter path to the audit report:');
  }

  return selectedReport;
}

const program = new Command();

program
  .name('review-report')
  .description('AI-powered review of an existing audit report')
  .version(toolVersion)
  .argument('[report-file]', 'Path to the Markdown audit report to review')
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
  .option('--output <file>', 'Output review filename')
  .action(async (reportFile: string | undefined, options: CliOptions): Promise<void> => {
    console.log(chalk.cyan.bold('\n📋 Audit Report Review\n'));

    // --- 1. Get report file path ---
    const reportPath = reportFile
      ? path.resolve(process.cwd(), reportFile)
      : await selectReportInteractively();

    // --- 2. Read and parse the report ---
    console.log(chalk.blue(`Reading report: ${reportPath}`));
    let reportContent: string;
    try {
      reportContent = await fs.readFile(reportPath, 'utf8');
    } catch (error) {
      console.error(
        chalk.red(
          `Failed to read report file: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
      process.exitCode = 1;
      return;
    }

    const auditResult = parseAuditReport(reportContent);
    console.log(
      chalk.blue(
        `Parsed report for "${auditResult.projectName}" — ${auditResult.aspects.length.toString()} aspects, overall score: ${auditResult.overallScore.toString()}/100`,
      ),
    );

    // --- 3. Initialize AI service ---
    const aiService = await selectAiProvider(options);
    if (!aiService) {
      console.error(
        chalk.red('AI service is required for report review. Please provide an API key.'),
      );
      process.exitCode = 1;
      return;
    }

    // --- 4. Run the review ---
    console.log(chalk.cyan('Running AI review of audit report...\n'));
    const reviewResult = await reportReviewer.review(auditResult, aiService);

    // --- 5. Generate and save review report ---
    const reviewMarkdown = reviewReporter.generateMarkdown(reviewResult);

    const outputPath = options.output
      ? path.resolve(process.cwd(), options.output)
      : reportPath.replace(/\.md$/, '-review.md');

    await fs.writeFile(outputPath, reviewMarkdown);
    console.log(chalk.green(`\nReview report saved to: ${outputPath}`));
    console.log(
      chalk.bold(
        `Original Score: ${reviewResult.originalOverallScore.toString()}/100${
          reviewResult.suggestedOverallScore === undefined
            ? ''
            : ` → Suggested: ${reviewResult.suggestedOverallScore.toString()}/100`
        }`,
      ),
    );
    console.log(
      chalk.bold(
        `Issues Reviewed: ${reviewResult.totalIssuesReviewed.toString()} | Concerns: ${reviewResult.totalConcerns.toString()}`,
      ),
    );
  });

program.parse();
