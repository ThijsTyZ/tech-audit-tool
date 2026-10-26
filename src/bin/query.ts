#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';
import fastGlob from 'fast-glob';
import fs from 'node:fs/promises';
import path from 'node:path';

import { type CliOptions, selectAiProvider } from './shared';
import { FileSystemAuditContext } from '../core/AuditContext';
import { buildCodebaseIndex } from '../core/CodebaseIndex';
import { answerCodebaseQuestion, formatQueryAnswerAsMarkdown } from '../core/CodebaseQuery';
import { loadConfig } from '../core/ConfigLoader';
import { toolVersion } from '../version';

dotenv.config();

interface QueryCliOptions extends CliOptions {
  readonly project?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --json flag
  readonly json?: boolean;
}

async function createContext(projectRoot: string): Promise<FileSystemAuditContext> {
  const config = await loadConfig(projectRoot);
  const files = await fastGlob(['**/*.{ts,tsx,js,jsx,mjs,cjs}', 'tsconfig.json', '.gitignore'], {
    cwd: projectRoot,
    ignore: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.git/**',
      '**/coverage/**',
      ...(config.ignore ?? []),
    ],
    dot: true,
  });
  return new FileSystemAuditContext(projectRoot, files, undefined, undefined, projectRoot, config);
}

async function promptQuestion(): Promise<string> {
  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { question } = (await inquirer.prompt([
    {
      type: 'input',
      name: 'question',
      message: 'Ask about the codebase (empty to quit):',
    },
  ])) as { question: string };
  return question.trim();
}

async function runQuery(
  questionWords: ReadonlyArray<string>,
  options: QueryCliOptions,
): Promise<void> {
  const projectRoot = path.resolve(process.cwd(), options.project ?? '.');
  const isJsonOutput = options.json === true;
  const log = (message: string): void => {
    // Keep stdout clean for machine-readable output.
    if (isJsonOutput) console.error(message);
    else console.log(message);
  };

  const initialQuestion = questionWords.join(' ').trim();
  if (initialQuestion === '' && !process.stdin.isTTY) {
    console.error(chalk.red('No question given. Pass one as an argument.'));
    process.exitCode = 1;
    return;
  }

  const aiService = await selectAiProvider(options);
  if (!aiService) {
    console.error(chalk.red('An AI provider is required to answer questions.'));
    process.exitCode = 1;
    return;
  }

  log(chalk.blue(`Indexing ${projectRoot}…`));
  const context = await createContext(projectRoot);
  const index = await buildCodebaseIndex(context);
  log(
    chalk.blue(
      `Indexed ${index.modules.length.toString()} modules (${index.circularDependencies.length.toString()} circular dependencies).`,
    ),
  );

  const askAndPrint = async (question: string): Promise<void> => {
    log(chalk.cyan(`\nThinking about: ${question}\n`));
    const result = await answerCodebaseQuestion(question, index, aiService, (filePath) =>
      context.readFile(filePath),
    );
    const rendered = isJsonOutput
      ? JSON.stringify(result, undefined, 2)
      : formatQueryAnswerAsMarkdown(result);
    console.log(rendered);
    if (options.output !== undefined) {
      await fs.appendFile(path.resolve(process.cwd(), options.output), `${rendered}\n`);
    }
  };

  if (initialQuestion !== '') {
    await askAndPrint(initialQuestion);
    return;
  }

  for (let question = await promptQuestion(); question !== ''; ) {
    await askAndPrint(question);
    question = await promptQuestion();
  }
}

const program = new Command();

program
  .name('tech-audit-query')
  .description(
    'Ask natural-language questions about a codebase, answered from its project graph + AI',
  )
  .version(toolVersion)
  .argument('[question...]', 'The question to ask; omit to start an interactive session')
  .option('--project <dir>', 'Project directory to query (defaults to the current directory)')
  .option('--json', 'Print the answer as JSON instead of Markdown')
  .option('--output <file>', 'Also write the answer (Markdown, or JSON with --json) to a file')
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
  .action(async (questionWords: ReadonlyArray<string>, options: QueryCliOptions): Promise<void> => {
    try {
      await runQuery(questionWords, options);
    } catch (error: unknown) {
      console.error(chalk.red('Query failed:'), error);
      process.exitCode = 1;
    }
  });

program.parse();
