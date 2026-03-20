import chalk from 'chalk';
import fg from 'fast-glob';
import path from 'node:path';

import { type AiService } from '../services/AiService';
import { AnthropicService } from '../services/AnthropicService';
import { OpenAiService } from '../services/OpenAiService';
import { type AuditAspect, type AspectId, type AuditCategory, type Severity } from '../types';
import { allSeverityLevels, filterResultsByLevel } from '../utils/levelFilter';

export interface ProjectInfo {
  readonly name: string;
  readonly path: string;
  readonly isRoot: boolean;
  readonly parentName?: string;
}

export interface PackageJson {
  readonly name?: string;
  readonly workspaces?: ReadonlyArray<string> | { readonly packages?: ReadonlyArray<string> };
}

export interface CliOptions {
  anthropicKey?: string;
  openaiKey?: string;
  provider?: string;
  output?: string;
  report?: string;
  prBase?: string;
  prHead?: string;
  githubToken?: string;
  prNumber?: string;
  level?: string;
  levelFilter?: ReadonlyArray<Severity>;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --review flag
  review?: boolean;
}

export function getOutputFilename(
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

export function getReportsDirectory(project: ProjectInfo): string {
  const safeProjectName = project.name.replaceAll(/[^a-z0-9]/gi, '-').toLowerCase();
  if (project.isRoot) {
    return path.resolve(process.cwd(), 'audit-reports', safeProjectName);
  }
  const safeParentName = (project.parentName || 'root')
    .replaceAll(/[^a-z0-9]/gi, '-')
    .toLowerCase();
  return path.resolve(process.cwd(), 'audit-reports', safeParentName, safeProjectName);
}

export function getAiService(options: CliOptions): AiService | undefined {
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

export async function selectAspectIds(
  availableAspects: ReadonlyArray<{
    readonly name: string;
    readonly value: string;
    readonly create: () => AuditAspect;
    readonly id: AspectId;
    readonly category: AuditCategory;
  }>,
): Promise<ReadonlyArray<AspectId>> {
  const enabledAspectsEnvironment = process.env['ENABLED_ASPECTS'];
  if (enabledAspectsEnvironment) {
    const environmentAspects = enabledAspectsEnvironment
      .split(',')
      .map((s) => s.trim().toLowerCase());
    const selected = environmentAspects.filter((id) =>
      availableAspects.some((a) => a.id === (id as AspectId)),
    );
    if (selected.length > 0) return selected as unknown as ReadonlyArray<AspectId>;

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
      validate: (answer: ReadonlyArray<string>): string | true => {
        if (answer.length === 0) return 'You must choose at least one aspect.';
        return true;
      },
    },
  ])) as { readonly aspects: ReadonlyArray<string> };
  return answers.aspects as ReadonlyArray<AspectId>;
}

export async function selectLevelFilter(): Promise<ReadonlyArray<Severity>> {
  const levelFilterEnvironment = process.env['LEVEL_FILTER'];
  if (levelFilterEnvironment) {
    const environmentLevels = levelFilterEnvironment
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s): s is Severity => allSeverityLevels.includes(s as Severity));
    if (environmentLevels.length > 0) return environmentLevels;

    console.warn(
      chalk.yellow(
        'Warning: No valid levels found in LEVEL_FILTER. Falling back to interactive selection.',
      ),
    );
  }

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const answers = (await inquirer.prompt([
    {
      type: 'checkbox',
      name: 'levels',
      message: 'Select issue levels to include in the report:',
      choices: allSeverityLevels.map((level) => ({ name: level, value: level, checked: true })),
      validate: (answer: ReadonlyArray<string>): string | true => {
        if (answer.length === 0) return 'You must choose at least one level.';
        return true;
      },
    },
  ])) as { readonly levels: ReadonlyArray<string> };
  return answers.levels as ReadonlyArray<Severity>;
}

export async function discoverProjects(rootDirectory: string): Promise<ReadonlyArray<ProjectInfo>> {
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
    const workspaces = rootPackageJson.workspaces;
    const workspacePatterns: ReadonlyArray<string> = Array.isArray(workspaces)
      ? workspaces
      : ((workspaces as { readonly packages?: ReadonlyArray<string> }).packages ?? []);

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

export async function auditProject(
  project: ProjectInfo,
  allProjects: ReadonlyArray<ProjectInfo>,
  selectedAspectIds: ReadonlyArray<AspectId>,
  availableAspects: ReadonlyArray<{
    readonly name: string;
    readonly value: string;
    readonly create: () => AuditAspect;
    readonly id: AspectId;
    readonly category: AuditCategory;
  }>,
  aiService: AiService | undefined,
  rootDirectory: string,
  options: CliOptions,
): Promise<void> {
  const fs = await import('node:fs/promises');
  const { reportGenerator } = await import('../core/ReportGenerator');
  const { htmlReporter } = await import('../reporters/HtmlReporter');
  const { jsonReporter } = await import('../reporters/JsonReporter');
  const { promptReporter } = await import('../reporters/PromptReporter');
  const { sarifReporter } = await import('../reporters/SarifReporter');
  const { loadConfig } = await import('../core/ConfigLoader');
  const { FileSystemAuditContext } = await import('../core/AuditContext');
  const { AuditRunner } = await import('../core/AuditRunner');
  const { addProjectToHistory } = await import('../utils/projectHistory');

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
  const config = await loadConfig(project.path);
  context.config = config;

  const runner = new AuditRunner();

  for (const id of selectedAspectIds) {
    const aspect = availableAspects.find((a) => a.id === id);
    if (aspect) {
      runner.registerAspect(aspect.create(), aspect.category);
    }
  }

  const initialResult = await runner.run(context);
  const baseResult = {
    ...initialResult,
    projectName: project.name,
  };

  const result =
    options.levelFilter && options.levelFilter.length > 0
      ? filterResultsByLevel(baseResult, options.levelFilter)
      : baseResult;

  console.log(chalk.green(`\nAudit Complete for ${project.name}!`));
  console.log(chalk.bold(`Overall Score: ${result.overallScore.toString()}/100`));

  let reportContent: string;
  let extension: string;

  switch (options.report) {
    case 'html': {
      reportContent = htmlReporter.generateHtml(result);
      extension = 'html';
      break;
    }
    case 'json': {
      reportContent = jsonReporter.generateJson(result);
      extension = 'json';
      break;
    }
    case 'prompt': {
      reportContent = promptReporter.generatePrompt(result);
      extension = 'prompt.md';
      break;
    }
    case 'sarif': {
      reportContent = sarifReporter.generateSarif(result);
      extension = 'sarif';
      break;
    }
    default: {
      reportContent = reportGenerator.generateMarkdown(result);
      extension = 'md';
    }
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
      const { githubPrReporter } = await import('../reporters/GithubPrReporter');
      await githubPrReporter.postComment(
        result,
        options.githubToken,
        options.prNumber,
        project.path,
      );
      console.log(chalk.green(`Successfully posted PR comment to GitHub for ${project.name}`));
    } catch (error) {
      console.error(chalk.red(`Failed to post PR comment to GitHub for ${project.name}:`), error);
    }
  }

  // --- AI Report Review ---
  let shouldRunReview = write && aiService !== undefined && options.review === true;

  if (write && aiService && !shouldRunReview) {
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
    shouldRunReview = shouldReview;
  }

  if (shouldRunReview && aiService) {
    try {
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
    } catch (error) {
      console.error(chalk.red('Failed to run AI report review:'), error);
    }
  }
}

export async function selectProjectDirectory(): Promise<string> {
  const { getProjectChoices } = await import('../utils/projectHistory');
  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;

  const historyChoices = getProjectChoices();
  const choices = [...historyChoices, { name: '[Enter new path manually]', value: '__manual__' }];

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
    return path.resolve(process.cwd(), manualPath);
  }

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
    return path.resolve(process.cwd(), manualPath);
  }

  return selectedPath;
}

export async function selectAiProvider(options: CliOptions): Promise<AiService | undefined> {
  const anthropicKey = options.anthropicKey ?? process.env['ANTHROPIC_API_KEY'];
  const openaiKey = options.openaiKey ?? process.env['OPENAI_API_KEY'];
  const hasAi = Boolean(anthropicKey || openaiKey);

  if (!hasAi) {
    console.warn(
      chalk.yellow(
        'Warning: No AI API Key provided (Anthropic or OpenAI). AI-powered aspects will be skipped.',
      ),
    );
    console.warn(chalk.yellow('Set ANTHROPIC_API_KEY or OPENAI_API_KEY in .env'));
    return undefined;
  }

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

  let aiService: AiService | undefined;
  if (selectedProvider === 'openai' && openaiKey) {
    aiService = new OpenAiService(openaiKey);
  } else if (selectedProvider === 'anthropic' && anthropicKey) {
    aiService = new AnthropicService(anthropicKey);
  }

  if (aiService) {
    console.log(chalk.blue(`Using AI Provider: ${selectedProvider}`));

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

  return aiService;
}
