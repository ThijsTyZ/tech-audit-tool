#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';
import fs from 'node:fs/promises';
import path from 'node:path';

import { type CliOptions, selectAiProvider } from './shared';
import { buildCodebaseIndex } from '../core/CodebaseIndex';
import {
  answerCodebaseQuestion,
  createCodebaseQueryContext,
  formatQueryAnswerAsMarkdown,
} from '../core/CodebaseQuery';
import {
  computeSemanticSimilarities,
  type EmbeddingStore,
  refreshEmbeddingStore,
  resolveEmbeddingStorePath,
} from '../core/EmbeddingIndex';
import { type AiService } from '../services/AiService';
import {
  type EmbeddingProvider,
  OllamaEmbeddingProvider,
} from '../services/OllamaEmbeddingProvider';
import { OllamaService } from '../services/OllamaService';
import { toolVersion } from '../version';

dotenv.config({ quiet: true });

interface QueryCliOptions extends CliOptions {
  readonly project?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --json flag
  readonly json?: boolean;
  /** `--embeddings` / `--no-embeddings`; undefined means "on when the provider is Ollama". */
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --embeddings flag
  readonly embeddings?: boolean;
  readonly embeddingModel?: string;
}

interface SemanticSearch {
  readonly provider: EmbeddingProvider;
  readonly store: EmbeddingStore;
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

/**
 * Local embeddings for semantic ranking: on with `--embeddings`, and by default when the
 * answering provider is Ollama, so a fully local setup stays local. Returns undefined, with a
 * warning, when the embedding model is not available: questions then use keyword ranking.
 */
async function prepareSemanticSearch(
  options: QueryCliOptions,
  aiService: AiService,
  index: Parameters<typeof refreshEmbeddingStore>[0],
  readFile: (filePath: string) => Promise<string>,
  storePath: string,
  log: (message: string) => void,
): Promise<SemanticSearch | undefined> {
  const isEnabled = options.embeddings ?? aiService instanceof OllamaService;
  if (!isEnabled) return undefined;
  const provider = new OllamaEmbeddingProvider(options.embeddingModel);
  try {
    const update = await refreshEmbeddingStore(index, readFile, provider, storePath);
    log(
      chalk.blue(
        `Local embeddings (${provider.id}): ${update.embeddedCount.toString()} module(s) embedded, ${update.reusedCount.toString()} reused.`,
      ),
    );
    return { provider, store: update.store };
  } catch (error: unknown) {
    console.warn(
      chalk.yellow(
        `Warning: local embeddings unavailable, using keyword ranking. ${error instanceof Error ? error.message : String(error)}`,
      ),
    );
    return undefined;
  }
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
  const context = await createCodebaseQueryContext(projectRoot);
  const index = await buildCodebaseIndex(context);
  log(
    chalk.blue(
      `Indexed ${index.modules.length.toString()} modules (${index.circularDependencies.length.toString()} circular dependencies).`,
    ),
  );

  const readFile = (filePath: string): Promise<string> => context.readFile(filePath);
  const semanticSearch = await prepareSemanticSearch(
    options,
    aiService,
    index,
    readFile,
    resolveEmbeddingStorePath(projectRoot, context.config.cache?.path),
    log,
  );

  const askAndPrint = async (question: string): Promise<void> => {
    log(chalk.cyan(`\nThinking about: ${question}\n`));
    const semanticSimilarities =
      semanticSearch === undefined
        ? undefined
        : await computeSemanticSimilarities(
            question,
            semanticSearch.store,
            semanticSearch.provider,
          ).catch((error: unknown) => {
            console.warn(
              chalk.yellow(
                `Warning: could not embed the question, using keyword ranking. ${error instanceof Error ? error.message : String(error)}`,
              ),
            );
            return undefined;
          });
    const result = await answerCodebaseQuestion(
      question,
      index,
      aiService,
      readFile,
      semanticSimilarities === undefined ? {} : { semanticSimilarities },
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

  for (let question = await promptQuestion(); question !== '';) {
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
  .option(
    '--embeddings',
    'Rank files by local Ollama embeddings too (default when --provider is ollama)',
  )
  .option('--no-embeddings', 'Use keyword ranking only, even with the Ollama provider')
  .option(
    '--embedding-model <model>',
    'Ollama embedding model (default: OLLAMA_EMBEDDING_MODEL or nomic-embed-text)',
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
  .action(async (questionWords: ReadonlyArray<string>, options: QueryCliOptions): Promise<void> => {
    try {
      await runQuery(questionWords, options);
    } catch (error: unknown) {
      console.error(chalk.red('Query failed:'), error);
      process.exitCode = 1;
    }
  });

program.parse();
