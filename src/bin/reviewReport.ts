#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';
import fs from 'node:fs/promises';
import path from 'node:path';

import { type CliOptions, selectAiProvider } from './shared';
import { reportReviewer } from '../core/ReportReviewer';
import { reviewReporter } from '../reporters/ReviewReporter';
import { parseAuditReport } from '../utils/reportParser';

// Load environment variables
dotenv.config();

const program = new Command();

program
  .name('review-report')
  .description('AI-powered review of an existing audit report')
  .version('1.0.0')
  .argument('[report-file]', 'Path to the Markdown audit report to review')
  .option('--anthropic-key <key>', 'Anthropic API Key')
  .option('--openai-key <key>', 'OpenAI API Key')
  .option('--provider <provider>', 'AI Provider (anthropic or openai)')
  .option('--output <file>', 'Output review filename')
  .action(async (reportFile: string | undefined, options: CliOptions): Promise<void> => {
    console.log(chalk.cyan.bold('\n📋 Audit Report Review\n'));

    // --- 1. Get report file path ---
    let reportPath: string;
    if (reportFile) {
      reportPath = path.resolve(process.cwd(), reportFile);
    } else {
      const inquirerModule = await import('inquirer');
      const inquirer = inquirerModule.default;
      const { manualPath } = (await inquirer.prompt([
        {
          type: 'input',
          name: 'manualPath',
          message: 'Enter path to the audit report:',
        },
      ])) as { manualPath: string };
      reportPath = path.resolve(process.cwd(), manualPath);
    }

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
