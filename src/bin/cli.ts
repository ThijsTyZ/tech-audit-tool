#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';
import fg from 'fast-glob';
import path from 'node:path';

import { getAvailableAspects } from '../config/aspects';
import { FileSystemAuditContext } from '../core/AuditContext';
import { AuditRunner } from '../core/AuditRunner';
import { type AiService } from '../services/AiService';
import { AnthropicService } from '../services/AnthropicService';
import { OpenAiService } from '../services/OpenAiService';
import { type AuditAspect, type AspectId } from '../types';
import { addProjectToHistory, getProjectChoices } from '../utils/projectHistory';

interface ProjectInfo {
  name: string;
  path: string;
  isRoot: boolean;
  parentName?: string;
}

interface PackageJson {
  name?: string;
  workspaces?: Array<string> | { packages?: Array<string> };
}

interface CliOptions {
  anthropicKey?: string;
  openaiKey?: string;
  provider?: string;
  output?: string;
  report?: string;
  prBase?: string;
  prHead?: string;
  githubToken?: string;
  prNumber?: string;
}

// Load environment variables
dotenv.config();

function getOutputFilename(
  providedOutput: string | undefined,
  project: ProjectInfo,
  totalProjects: number,
  extension: string,
): string {
  if (providedOutput && totalProjects > 1) {
    const originalExtension = path.extname(providedOutput);
    const base = path.basename(providedOutput, originalExtension);
    const safeProjectName = project.name.replaceAll(/[^a-z0-9]/gi, '-').toLowerCase();
    return `${base}-${safeProjectName}.${extension}`;
  }
  if (providedOutput) {
    return providedOutput;
  }

  const now = new Date();
  const timestamp = `${now.getFullYear()}-${(now.getMonth() + 1)
    .toString()
    .padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}-${now
    .getHours()
    .toString()
    .padStart(2, '0')}${now.getMinutes().toString().padStart(2, '0')}${now
    .getSeconds()
    .toString()
    .padStart(2, '0')}`;

  const safeProjectName = project.name.replaceAll(/[^a-z0-9]/gi, '-').toLowerCase();
  if (project.isRoot) {
    return `${safeProjectName}-audit-${timestamp}.${extension}`;
  }
  const safeParentName = (project.parentName || 'root')
    .replaceAll(/[^a-z0-9]/gi, '-')
    .toLowerCase();
  return `${safeParentName}-${safeProjectName}-audit-${timestamp}.${extension}`;
}

function getReportsDirectory(project: ProjectInfo): string {
  const safeProjectName = project.name.replaceAll(/[^a-z0-9]/gi, '-').toLowerCase();
  if (project.isRoot) {
    return path.resolve(process.cwd(), 'audit-reports', safeProjectName);
  }
  const safeParentName = (project.parentName || 'root')
    .replaceAll(/[^a-z0-9]/gi, '-')
    .toLowerCase();
  return path.resolve(process.cwd(), 'audit-reports', safeParentName, safeProjectName);
}

const program = new Command();

function getAiService(options: CliOptions): AiService | undefined {
  const anthropicKey = options.anthropicKey || process.env['ANTHROPIC_API_KEY'];
  const openaiKey = options.openaiKey || process.env['OPENAI_API_KEY'];
  const provider = options.provider || process.env['AI_PROVIDER'] || 'anthropic';

  if (provider === 'openai' && openaiKey) {
    return new OpenAiService(openaiKey);
  }
  if (provider === 'anthropic' && anthropicKey) {
    return new AnthropicService(anthropicKey);
  }
  if (anthropicKey) {
    return new AnthropicService(anthropicKey);
  }
  if (openaiKey) {
    return new OpenAiService(openaiKey);
  }

  console.warn(
    chalk.yellow(
      'Warning: No AI API Key provided (Anthropic or OpenAI). AI-powered aspects will be skipped.',
    ),
  );
  console.warn(chalk.yellow('Set ANTHROPIC_API_KEY or OPENAI_API_KEY in .env'));
  return undefined;
}

async function selectAspectIds(
  availableAspects: Array<{ name: string; value: string; create: () => AuditAspect; id: AspectId }>,
): Promise<Array<AspectId>> {
  const enabledAspectsEnvironment = process.env['ENABLED_ASPECTS'];
  if (enabledAspectsEnvironment) {
    const environmentAspects = enabledAspectsEnvironment
      .split(',')
      .map((s) => s.trim().toLowerCase());
    const selected = environmentAspects.filter((id) =>
      availableAspects.some((a) => a.id === (id as AspectId)),
    );
    if (selected.length > 0) return selected as Array<AspectId>;

    console.warn(
      chalk.yellow(
        'Warning: No valid aspects found in ENABLED_ASPECTS. Falling back to interactive selection.',
      ),
    );
  }

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const answers = (await inquirer.prompt([
    {
      type: 'checkbox',
      name: 'aspects',
      message: 'Select aspects to audit:',
      choices: availableAspects.map((a) => ({ name: a.name, value: a.value, checked: true })),
      validate: (answer: Array<string>): string | true => {
        if (answer.length === 0) return 'You must choose at least one aspect.';
        return true;
      },
    },
  ])) as { aspects: Array<string> };
  return answers.aspects as Array<AspectId>;
}

async function discoverProjects(rootDirectory: string): Promise<Array<ProjectInfo>> {
  const fs = await import('node:fs/promises');
  const projectsToAudit: Array<ProjectInfo> = [];

  // Read root package.json
  let rootPackageJson: PackageJson = {};
  try {
    const rootPackageContent = await fs.readFile(path.join(rootDirectory, 'package.json'));
    rootPackageJson = JSON.parse(rootPackageContent.toString('utf8')) as PackageJson;
  } catch (error) {
    // Only log warning if package.json is missing, don't leak stack trace for expected path
    if ((error as { code?: string }).code === 'ENOENT') {
      console.warn(chalk.yellow('Warning: Could not read root package.json'));
    } else {
      console.debug('Could not read root package.json:', error);
      console.warn(chalk.yellow('Warning: Failed to parse root package.json'));
    }
  }

  const rootProjectName = rootPackageJson.name || 'unknown-project';
  projectsToAudit.push({
    name: rootProjectName,
    path: rootDirectory,
    isRoot: true,
  });

  // Check for workspaces
  if (rootPackageJson.workspaces) {
    console.log(chalk.blue('Monorepo detected. Scanning for workspaces...'));
    const workspacePatterns = Array.isArray(rootPackageJson.workspaces)
      ? rootPackageJson.workspaces
      : rootPackageJson.workspaces.packages || [];

    const patterns = workspacePatterns.map((p: string) =>
      p.endsWith('/') ? `${p}package.json` : `${p}/package.json`,
    );

    const subProjectFiles = await fg(patterns, { cwd: rootDirectory, absolute: true });

    for (const file of subProjectFiles) {
      const subDirectory = path.dirname(file);
      try {
        const packageContent = await fs.readFile(file);
        const parsedPackage = JSON.parse(packageContent.toString('utf8')) as PackageJson;
        projectsToAudit.push({
          name: parsedPackage.name || path.basename(subDirectory),
          path: subDirectory,
          isRoot: false,
          parentName: rootProjectName,
        });
      } catch (error) {
        console.debug(`Ignoring invalid package.json at ${file}:`, error);
      }
    }
    console.log(chalk.blue(`Found ${(projectsToAudit.length - 1).toString()} sub-projects.`));
  }

  return projectsToAudit;
}

async function auditProject(
  project: ProjectInfo,
  allProjects: Array<ProjectInfo>,
  selectedAspectIds: Array<AspectId>,
  availableAspects: Array<{ name: string; value: string; create: () => AuditAspect; id: AspectId }>,
  aiService: AiService | undefined,
  rootDirectory: string,
  options: CliOptions,
): Promise<void> {
  const fs = await import('node:fs/promises');
  const { reportGenerator } = await import('../core/ReportGenerator');
  const { htmlReporter } = await import('../reporters/HtmlReporter');
  const { promptReporter } = await import('../reporters/PromptReporter');
  const { ConfigLoader } = await import('../core/ConfigLoader');

  console.log(
    chalk.magenta.bold(
      `\n\n>>> Auditing Project: ${project.name} (${project.isRoot ? 'Root' : 'Sub-project'})`,
    ),
  );

  const subProjectIgnorePatterns = project.isRoot
    ? allProjects.filter((p) => !p.isRoot).map((p) => `${path.relative(project.path, p.path)}/**`)
    : [];

  const files = await fg(['**/*'], {
    cwd: project.path,
    ignore: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.git/**',
      '**/coverage/**',
      '**/.idea/**',
      '**/.vscode/**',
      ...subProjectIgnorePatterns,
    ],
    dot: true,
  });

  const workspacePaths = allProjects
    .filter((p) => p.path !== project.path)
    .map((p) => path.relative(project.path, p.path));

  const context = new FileSystemAuditContext(
    project.path,
    files,
    workspacePaths,
    aiService,
    rootDirectory,
    {}, // config will be loaded next
    options.prBase,
    options.prHead,
  );

  // Load configuration for this project
  const configLoader = new ConfigLoader();
  const config = await configLoader.loadConfig(project.path);
  context.config = config;

  const runner = new AuditRunner();

  for (const id of selectedAspectIds) {
    const aspect = availableAspects.find((a) => a.id === id);
    if (aspect) {
      runner.registerAspect(aspect.create());
    }
  }

  const initialResult = await runner.run(context);
  const result = {
    ...initialResult,
    projectName: project.name,
  };

  console.log(chalk.green(`\nAudit Complete for ${project.name}!`));
  console.log(chalk.bold(`Overall Score: ${result.overallScore.toString()}/100`));

  let reportContent: string;
  let extension: string;

  if (options.report === 'html') {
    reportContent = htmlReporter.generateHtml(result);
    extension = 'html';
  } else if (options.report === 'prompt') {
    reportContent = promptReporter.generatePrompt(result);
    extension = 'prompt.md';
  } else {
    reportContent = reportGenerator.generateMarkdown(result);
    extension = 'md';
  }

  const outputFilename = getOutputFilename(options.output, project, allProjects.length, extension);
  const reportsDirectory = getReportsDirectory(project);

  try {
    await fs.mkdir(reportsDirectory, { recursive: true });
  } catch (error) {
    console.debug('Failed to create reports directory:', error);
  }

  const outputPath = path.join(reportsDirectory, outputFilename);

  let write = true;
  try {
    await fs.access(outputPath);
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
    write = overwrite;
  } catch (error) {
    // Silent for ENOENT, it's the expected path when report doesn't exist
    if ((error as { code?: string }).code !== 'ENOENT') {
      console.debug(`Unexpected error accessing ${outputPath}:`, error);
    }
  }

  if (write) {
    await fs.writeFile(outputPath, reportContent);
    console.log(chalk.green(`Report saved to: ${outputPath}`));

    if (project.isRoot) {
      addProjectToHistory(project.path, project.name);

      if (options.report === 'html' || options.report === 'prompt') {
        const { exec } = await import('node:child_process');
        // Determine the open command based on platform
        let openCommand = 'xdg-open';
        if (process.platform === 'darwin') {
          openCommand = 'open';
        } else if (process.platform === 'win32') {
          openCommand = 'start';
        }

        exec(`${openCommand} "${outputPath}"`, (error) => {
          if (error) {
            console.debug('Failed to open report automatically:', error);
          } else {
            console.log(chalk.blue(`Opening report in browser...`));
          }
        });
      }
    }
  } else {
    console.log(chalk.bold(`Report generation cancelled for ${project.name}.`));
  }

  if (options.githubToken && options.prNumber) {
    try {
      const { GithubPrReporter } = await import('../reporters/GithubPrReporter');
      const reporter = new GithubPrReporter(options.githubToken, options.prNumber);
      await reporter.postComment(result);
      console.log(chalk.green(`Successfully posted PR comment to GitHub for ${project.name}`));
    } catch (error) {
      console.error(chalk.red(`Failed to post PR comment to GitHub for ${project.name}:`), error);
    }
  }
}

program
  .name('tech-audit')
  .description('AI-powered tech audit tool for frontend projects')
  .version('1.0.0')
  .argument('[directory]', 'Directory to audit')
  .option('--anthropic-key <key>', 'Anthropic API Key')
  .option('--openai-key <key>', 'OpenAI API Key')
  .option('--provider <provider>', 'AI Provider (anthropic or openai)')
  .option('--output <file>', 'Output report filename')
  .option('--report <type>', 'Report format (markdown, html, prompt)')
  .option('--pr-base <branch>', 'Base branch for Pull Request review (e.g., main)')
  .option('--pr-head <branch>', 'Head branch for Pull Request review (defaults to HEAD)')
  .option('--github-token <token>', 'GitHub Token for posting PR comments')
  .option('--pr-number <number>', 'Pull Request number for posting comments')
  .action(async (directory: string | undefined, options: CliOptions): Promise<void> => {
    let rootDirectory: string;

    // ... (existing directory selection logic) ...
    // note: I will replace the entire action block to ensure I capture the options correctly

    // If no directory provided, show project history selection
    if (directory) {
      rootDirectory = path.resolve(process.cwd(), directory);
    } else {
      const inquirerModule = await import('inquirer');
      const inquirer = inquirerModule.default;

      const historyChoices = getProjectChoices();
      const choices = [
        ...historyChoices,
        { name: '[Enter new path manually]', value: '__manual__' },
      ];

      if (choices.length === 1) {
        // No history, ask for manual input
        const { manualPath } = (await inquirer.prompt([
          {
            type: 'input',
            name: 'manualPath',
            message: 'Enter project directory path:',
            default: '.',
          },
        ])) as { manualPath: string };
        rootDirectory = path.resolve(process.cwd(), manualPath);
      } else {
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
          rootDirectory = path.resolve(process.cwd(), manualPath);
        } else {
          rootDirectory = selectedPath;
        }
      }
    }

    console.log(chalk.blue(`Initializing audit at: ${rootDirectory}`));

    let aiService = getAiService(options);

    // Define available aspects
    // Pass a truthy value if AI keys are present, even if service isn't instantiated yet
    const hasAiKeys = Boolean(
      options.anthropicKey ??
      process.env['ANTHROPIC_API_KEY'] ??
      options.openaiKey ??
      process.env['OPENAI_API_KEY'],
    );
    const availableAspects = getAvailableAspects(aiService || (hasAiKeys ? {} : undefined));

    if (!options.report) {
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
          ],
          default: 'markdown',
        },
      ])) as { format: string };
      options.report = format;
    }

    // --- 1. Aspect Selection (Once for all projects) ---
    const selectedAspectIds = await selectAspectIds(availableAspects);

    // --- 1b. AI Service Initialization & Model Selection (if applicable) ---
    const anthropicKey = options.anthropicKey ?? process.env['ANTHROPIC_API_KEY'];
    const openaiKey = options.openaiKey ?? process.env['OPENAI_API_KEY'];
    const hasAi = Boolean(anthropicKey || openaiKey);

    const selectedAspects = availableAspects.filter((a) => selectedAspectIds.includes(a.id));
    const aiAspectsSelected = selectedAspects.some((a) => {
      const instance = a.create();
      return instance.isAiPowered;
    });

    if (aiAspectsSelected && hasAi) {
      // 1. Select Provider
      let selectedProvider = options.provider ?? process.env['AI_PROVIDER'];

      if (!selectedProvider) {
        if (anthropicKey && openaiKey) {
          const inquirerModule = await import('inquirer');
          const inquirer = inquirerModule.default;
          const { provider } = (await inquirer.prompt([
            {
              type: 'list',
              name: 'provider',
              message: 'Select AI Provider:',
              choices: [
                { name: 'Anthropic (Claude)', value: 'anthropic' },
                { name: 'OpenAI (GPT)', value: 'openai' },
              ],
              default: 'anthropic',
            },
          ])) as { provider: string };
          selectedProvider = provider;
        } else if (anthropicKey) {
          selectedProvider = 'anthropic';
        } else if (openaiKey) {
          selectedProvider = 'openai';
        }
      }

      // 2. Instantiate Service
      if (selectedProvider === 'openai' && openaiKey) {
        aiService = new OpenAiService(openaiKey);
      } else if (selectedProvider === 'anthropic' && anthropicKey) {
        aiService = new AnthropicService(anthropicKey);
      }

      if (aiService) {
        console.log(chalk.blue(`Using AI Provider: ${selectedProvider}`));

        // 3. Select Model
        try {
          const availableModels = await aiService.getAvailableModels();
          if (availableModels.length > 0) {
            const inquirerModule = await import('inquirer');
            const inquirer = inquirerModule.default;
            const { selectedModel } = (await inquirer.prompt([
              {
                type: 'list',
                name: 'selectedModel',
                message: 'Select AI Model:',
                choices: availableModels,
                default: availableModels[0],
              },
            ])) as { selectedModel: string };

            aiService.setModel(selectedModel);
            console.log(chalk.blue(`AI Model set to: ${selectedModel}`));
          }
        } catch (error) {
          console.warn(
            chalk.yellow(
              // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
              `Warning: Failed to fetch available AI models. Using default. (${error})`,
            ),
          );
        }
      } else {
        console.warn(chalk.yellow('Warning: Could not initialize AI service despite having keys.'));
      }
    }

    // --- 2. Project Discovery (Monorepo Support) ---
    const projectsToAudit = await discoverProjects(rootDirectory);

    // --- 3. Execution Loop ---
    for (const project of projectsToAudit) {
      await auditProject(
        project,
        projectsToAudit,
        selectedAspectIds,
        availableAspects,
        aiService,
        rootDirectory,
        options,
      );
    }
  });

program.parse();
