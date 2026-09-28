import chalk from 'chalk';
import fastGlob from 'fast-glob';
import ignore from 'ignore';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

import { type AspectMetadata } from '../config/aspects';
import { FileSystemAuditContext } from '../core/AuditContext';
import { loadConfig } from '../core/ConfigLoader';
import { type FixSkipReason } from '../core/FixApplier';
import { type ProjectProfile } from '../core/ProjectProfileDetector';
import { computeQualityDebt } from '../core/QualityDebt';
import {
  type RemediationGuardrailOverrides,
  type RemediationGuardrails,
  type RemediationRejectionReason,
  type RemediationResult,
} from '../core/RemediationOrchestrator';
import { type ScoreComparison } from '../core/ScoreHistory';
import { estimateTechDebt, formatCost, type TechDebtOptions } from '../core/TechDebt';
import {
  type BatchPostResult,
  type CommentPlacement,
  type PostPlan,
} from '../reporters/GithubPrReporter';
import { defaultEffort } from '../services/aiEffort';
import {
  firstNonBlank,
  hasAnyCloudAiCredentials,
  resolveAzureOpenAiCredentials,
  resolveGeminiApiKeyFromOptions,
  resolveOpenAiCompatibleCredentials,
} from '../services/aiProviderCredentials';
import { aiEffortLevels, type AiEffort, type AiService } from '../services/AiService';
import { AnthropicService } from '../services/AnthropicService';
import { AzureOpenAiService } from '../services/AzureOpenAiService';
import { GeminiService } from '../services/GeminiService';
import { GrokService } from '../services/GrokService';
import { isOllamaAvailable, OllamaService } from '../services/OllamaService';
import { OpenAiCompatibleService } from '../services/OpenAiCompatibleService';
import { OpenAiService } from '../services/OpenAiService';
import {
  type AspectId,
  type AuditCategory,
  type AuditConfig,
  type AuditIssue,
  type AuditResult,
  type Confidence,
  type DiffAwareMode,
  type FixSuggestion,
  type FixSuggestionsResult,
  type Severity,
} from '../types';
import { type BitbucketResolvedToken } from '../utils/bitbucketApi';
import { allConfidenceLevels } from '../utils/confidenceFilter';
import { type GitlabResolvedToken } from '../utils/gitlabApi';
import { computeIssueFingerprint } from '../utils/issueFingerprint';
import { allSeverityLevels, filterResultsByLevel } from '../utils/levelFilter';
import { resolveCacheFilePath, ResultCache } from '../utils/resultCache';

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
  grokKey?: string;
  geminiKey?: string;
  openAiCompatibleKey?: string;
  azureOpenAiKey?: string;
  provider?: string;
  output?: string;
  report?: string;
  pullRequestBase?: string;
  pullRequestHead?: string;
  githubToken?: string;
  azureToken?: string;
  gitlabToken?: string;
  bitbucketToken?: string;
  pullRequestNumber?: string;
  pullRequestUrl?: string;
  pullRequestTitle?: string;
  pullRequestDescription?: string;
  repo?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --install-deps flag
  installDeps?: boolean;
  level?: string;
  levelFilter?: ReadonlyArray<Severity>;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --review flag
  review?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --suggest-fixes flag
  suggestFixes?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --apply-fixes flag
  applyFixes?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --fix-pr flag
  fixPr?: boolean;
  fixMinSeverity?: string;
  fixMinConfidence?: string;
  fixMaxFixes?: string;
  fixMaxFiles?: string;
  fixMaxLines?: string;
  /** `--fix-verify <commands>` as a string, or `false` from `--no-fix-verify`. */
  fixVerify?: string | boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --explain-score flag
  explainScore?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --no-history flag
  history?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --dry-run flag
  dryRun?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --non-interactive flag
  nonInteractive?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --ci flag
  ci?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --all-aspects flag
  allAspects?: boolean;

  failUnder?: string;
  projects?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --update-baseline flag
  updateBaseline?: boolean;
  baseline?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --update-bundle-baseline flag
  updateBundleBaseline?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --false-positives flag
  falsePositives?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --min-confidence flag
  minConfidence?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --issues-only flag
  issuesOnly?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --set-commit-status flag
  setCommitStatus?: boolean;
  diffAware?: DiffAwareMode;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --only-changed-lines flag
  onlyChangedLines?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --strict-diff flag
  strictDiff?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --include-outside-diff flag
  includeOutsideDiff?: boolean;
  badgeOutput?: string;
  scorecardOutput?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --benchmark flag
  benchmark?: boolean;
  benchmarkUrl?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --no-cache flag
  cache?: boolean;
  cachePath?: string;
  slackWebhook?: string;
  teamsWebhook?: string;
  hourlyRate?: string;
  debtCurrency?: string;
}

let isNonInteractiveModeEnabled = false;

/** Enables CI mode: all interactive prompts are skipped and defaults are used. */
export function setNonInteractiveMode(isEnabled: boolean): void {
  isNonInteractiveModeEnabled = isEnabled;
}

export function isNonInteractiveMode(): boolean {
  return isNonInteractiveModeEnabled;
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

function buildAiServiceForProvider(
  selectedProvider: string,
  options: CliOptions,
): AiService | undefined {
  const anthropicKey = options.anthropicKey ?? process.env['ANTHROPIC_API_KEY'];
  const openaiKey = options.openaiKey ?? process.env['OPENAI_API_KEY'];
  const grokKey = options.grokKey ?? process.env['XAI_API_KEY'];
  const geminiKey = resolveGeminiApiKeyFromOptions(options);
  const openAiCompatibleCredentials = resolveOpenAiCompatibleCredentials(options);
  const azureOpenAiCredentials = resolveAzureOpenAiCredentials(options);

  if (selectedProvider === 'ollama') {
    return new OllamaService();
  }
  if (selectedProvider === 'openai' && openaiKey) {
    return new OpenAiService(openaiKey);
  }
  if (selectedProvider === 'anthropic' && anthropicKey) {
    return new AnthropicService(anthropicKey);
  }
  if (selectedProvider === 'grok' && grokKey) {
    return new GrokService(grokKey);
  }
  if (selectedProvider === 'gemini' && geminiKey) {
    return new GeminiService(geminiKey);
  }
  if (selectedProvider === 'azure-openai' && azureOpenAiCredentials) {
    return new AzureOpenAiService(azureOpenAiCredentials.apiKey, azureOpenAiCredentials.endpoint);
  }
  if (selectedProvider === 'openai-compatible' && openAiCompatibleCredentials) {
    return new OpenAiCompatibleService(
      openAiCompatibleCredentials.apiKey,
      openAiCompatibleCredentials.baseUrl,
    );
  }
  return undefined;
}

export function getAiService(options: CliOptions): AiService | undefined {
  const anthropicKey = options.anthropicKey || process.env['ANTHROPIC_API_KEY'];
  const openaiKey = options.openaiKey || process.env['OPENAI_API_KEY'];
  const grokKey = options.grokKey || process.env['XAI_API_KEY'];
  const geminiKey = resolveGeminiApiKeyFromOptions(options);
  const openAiCompatibleCredentials = resolveOpenAiCompatibleCredentials(options);
  const azureOpenAiCredentials = resolveAzureOpenAiCredentials(options);
  const provider = options.provider || process.env['AI_PROVIDER'] || 'anthropic';

  const explicitService = buildAiServiceForProvider(provider, options);
  if (explicitService) {
    return explicitService;
  }

  if (anthropicKey) {
    return new AnthropicService(anthropicKey);
  }
  if (openaiKey) {
    return new OpenAiService(openaiKey);
  }
  if (grokKey) {
    return new GrokService(grokKey);
  }
  if (geminiKey) {
    return new GeminiService(geminiKey);
  }
  if (azureOpenAiCredentials) {
    return new AzureOpenAiService(azureOpenAiCredentials.apiKey, azureOpenAiCredentials.endpoint);
  }
  if (openAiCompatibleCredentials) {
    return new OpenAiCompatibleService(
      openAiCompatibleCredentials.apiKey,
      openAiCompatibleCredentials.baseUrl,
    );
  }

  console.warn(
    chalk.yellow(
      'Warning: No AI API Key provided, and no --provider ollama requested. AI-powered aspects will be skipped.',
    ),
  );
  console.warn(
    chalk.yellow(
      'Set a cloud AI key (Anthropic, OpenAI, xAI, Gemini, Azure OpenAI, or OpenAI-compatible), or pass --provider ollama for a local model.',
    ),
  );
  return undefined;
}

const categoryOrder: ReadonlyArray<AuditCategory> = [
  'typescript',
  'eslint',
  'quality',
  'security',
  'privacy',
  'architecture',
  'process',
  'devops',
  'vibecheck',
];

const categoryLabels: Readonly<Record<AuditCategory, string>> = {
  typescript: 'TypeScript',
  eslint: 'ESLint',
  quality: 'Quality',
  security: 'Security',
  privacy: 'Privacy',
  architecture: 'Architecture',
  process: 'Process',
  devops: 'DevOps',
  vibecheck: 'Vibe Check',
};

export async function selectAspectIds(
  availableAspects: ReadonlyArray<AspectMetadata>,
  projectProfile?: ProjectProfile,
  previouslySelectedAspects?: ReadonlyArray<string>,
  isAllAspectsFlagSet = false,
): Promise<ReadonlyArray<AspectId>> {
  const enabledAspectsEnvironment = process.env['ENABLED_ASPECTS'];
  if (enabledAspectsEnvironment) {
    const environmentAspects = new Set(
      enabledAspectsEnvironment.split(',').map((s) => s.trim().toLowerCase()),
    );
    const selected = availableAspects.filter((a) => environmentAspects.has(a.id)).map((a) => a.id);
    if (selected.length > 0) return selected;

    console.warn(
      chalk.yellow(
        'Warning: No valid aspects found in ENABLED_ASPECTS. Falling back to interactive selection.',
      ),
    );
  }

  if (isAllAspectsFlagSet || isNonInteractiveModeEnabled) {
    return availableAspects.map((aspect) => aspect.id);
  }

  const previousSet = previouslySelectedAspects ? new Set(previouslySelectedAspects) : undefined;

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { Separator } = inquirer;

  const aspectsByCategory = new Map<AuditCategory, typeof availableAspects>();
  for (const aspect of availableAspects) {
    const group = aspectsByCategory.get(aspect.category) ?? [];
    aspectsByCategory.set(aspect.category, [...group, aspect]);
  }

  const choices: Array<
    { name: string; value: string; checked: boolean } | InstanceType<typeof Separator>
  > = [];

  for (const category of categoryOrder) {
    const group = aspectsByCategory.get(category);
    if (!group || group.length === 0) continue;

    choices.push(new Separator(`── ${categoryLabels[category]} ${'─'.repeat(50)}`));
    for (const aspect of group) {
      let isChecked: boolean;
      if (previousSet) {
        isChecked = previousSet.has(aspect.id);
      } else if (aspect.relevance && projectProfile) {
        isChecked = aspect.relevance(projectProfile);
      } else {
        isChecked = true;
      }

      const isNotDetected =
        !previousSet && projectProfile && aspect.relevance && !aspect.relevance(projectProfile);
      const suffix = isNotDetected ? chalk.dim(' (not detected)') : '';

      choices.push({
        name: `${aspect.name.padEnd(35)}${chalk.dim(aspect.description)}${suffix}`,
        value: aspect.value,
        checked: isChecked,
      });
    }
  }

  const answers = (await inquirer.prompt([
    {
      type: 'checkbox',
      name: 'aspects',
      message: 'Select aspects to audit:',
      choices,
      pageSize: choices.length,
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

  if (isNonInteractiveModeEnabled) {
    return allSeverityLevels;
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

/**
 * Interactively asks whether to produce an issues-only report. Only relevant for
 * the `markdown` and `html` formats; other formats are already issue-focused or
 * machine-readable. Returns `false` in non-interactive mode.
 */
export async function selectIssuesOnly(format: string | undefined): Promise<boolean> {
  if (format !== 'markdown' && format !== 'html') {
    return false;
  }
  if (isNonInteractiveModeEnabled) {
    return false;
  }

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { shouldShowIssuesOnly } = (await inquirer.prompt([
    {
      type: 'confirm',
      name: 'shouldShowIssuesOnly',
      message: 'Show only issues (omit scores, summaries and passing info)?',
      default: false,
    },
  ])) as { shouldShowIssuesOnly: boolean };
  return shouldShowIssuesOnly;
}

interface NxProjectJson {
  readonly name?: string;
}

interface NxWorkspaceJson {
  readonly projects?: Readonly<Record<string, string | NxProjectJson>>;
}

interface PnpmWorkspaceYaml {
  readonly packages?: ReadonlyArray<string>;
}

interface LernaJson {
  readonly packages?: ReadonlyArray<string>;
}

async function readJsonFile<T>(filePath: string): Promise<T | undefined> {
  const fs = await import('node:fs/promises');
  try {
    const content = await fs.readFile(filePath);
    return JSON.parse(content.toString('utf8')) as T;
  } catch {
    return undefined;
  }
}

async function readYamlFile<T>(filePath: string): Promise<T | undefined> {
  const fs = await import('node:fs/promises');
  try {
    const content = await fs.readFile(filePath, 'utf8');
    return parseYaml(content) as T;
  } catch {
    return undefined;
  }
}

async function fileExists(filePath: string): Promise<boolean> {
  const fs = await import('node:fs/promises');
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function detectNxProjects(
  rootDirectory: string,
): Promise<ReadonlyArray<string> | undefined> {
  const nxJsonPath = path.join(rootDirectory, 'nx.json');
  const hasNxJson = await fileExists(nxJsonPath);
  if (!hasNxJson) {
    return undefined;
  }

  // Try workspace.json first for explicit project mappings
  const workspaceJson = await readJsonFile<NxWorkspaceJson>(
    path.join(rootDirectory, 'workspace.json'),
  );
  if (workspaceJson?.projects) {
    const projectPaths: Array<string> = [];
    for (const value of Object.values(workspaceJson.projects)) {
      const projectPath = typeof value === 'string' ? value : undefined;
      if (projectPath) {
        projectPaths.push(projectPath);
      }
    }
    if (projectPaths.length > 0) {
      return projectPaths;
    }
  }

  // Fallback: scan for project.json files
  const projectJsonFiles = await fastGlob(['**/project.json'], {
    cwd: rootDirectory,
    ignore: ['**/node_modules/**', 'node_modules/**'],
    absolute: true,
  });

  if (projectJsonFiles.length > 0) {
    return projectJsonFiles.map((file) => path.relative(rootDirectory, path.dirname(file)));
  }

  return undefined;
}

export async function detectPnpmWorkspaces(
  rootDirectory: string,
): Promise<ReadonlyArray<string> | undefined> {
  const pnpmWorkspacePath = path.join(rootDirectory, 'pnpm-workspace.yaml');
  const pnpmWorkspace = await readYamlFile<PnpmWorkspaceYaml>(pnpmWorkspacePath);
  if (!pnpmWorkspace?.packages || pnpmWorkspace.packages.length === 0) {
    return undefined;
  }
  return pnpmWorkspace.packages;
}

export function detectNpmYarnWorkspaces(
  rootPackageJson: PackageJson,
): ReadonlyArray<string> | undefined {
  if (!rootPackageJson.workspaces) {
    return undefined;
  }
  const workspaces = rootPackageJson.workspaces;
  const patterns: ReadonlyArray<string> = Array.isArray(workspaces)
    ? workspaces
    : ((workspaces as { readonly packages?: ReadonlyArray<string> }).packages ?? []);
  return patterns.length > 0 ? patterns : undefined;
}

export async function detectLernaPackages(
  rootDirectory: string,
): Promise<ReadonlyArray<string> | undefined> {
  const lernaJson = await readJsonFile<LernaJson>(path.join(rootDirectory, 'lerna.json'));
  if (!lernaJson?.packages || lernaJson.packages.length === 0) {
    return undefined;
  }
  return lernaJson.packages;
}

async function resolveWorkspacePatterns(
  rootDirectory: string,
  patterns: ReadonlyArray<string>,
  rootProjectName: string,
): Promise<ReadonlyArray<ProjectInfo>> {
  const fs = await import('node:fs/promises');
  const projects: Array<ProjectInfo> = [];

  const packageJsonPatterns = patterns.map((p: string) =>
    p.endsWith('/') ? `${p}package.json` : `${p}/package.json`,
  );

  const subProjectFiles = await fastGlob(packageJsonPatterns, {
    cwd: rootDirectory,
    absolute: true,
  });

  for (const file of subProjectFiles) {
    const subDirectory = path.dirname(file);
    try {
      const packageContent = await fs.readFile(file);
      const parsedPackage = JSON.parse(packageContent.toString('utf8')) as PackageJson;
      projects.push({
        name: parsedPackage.name || path.basename(subDirectory),
        path: subDirectory,
        isRoot: false,
        parentName: rootProjectName,
      });
    } catch (error) {
      console.debug(`Ignoring invalid package.json at ${file}:`, error);
    }
  }

  return projects;
}

async function resolveNxProjects(
  rootDirectory: string,
  projectPaths: ReadonlyArray<string>,
  rootProjectName: string,
): Promise<ReadonlyArray<ProjectInfo>> {
  const fs = await import('node:fs/promises');
  const projects: Array<ProjectInfo> = [];

  for (const projectPath of projectPaths) {
    const absolutePath = path.resolve(rootDirectory, projectPath);
    // Try project.json for project name
    const projectJson = await readJsonFile<NxProjectJson>(path.join(absolutePath, 'project.json'));
    const packageJson = await readJsonFile<PackageJson>(path.join(absolutePath, 'package.json'));

    const projectName = packageJson?.name ?? projectJson?.name ?? path.basename(absolutePath);

    try {
      await fs.access(absolutePath);
      projects.push({
        name: projectName,
        path: absolutePath,
        isRoot: false,
        parentName: rootProjectName,
      });
    } catch {
      console.debug(`Ignoring non-existent Nx project at ${absolutePath}`);
    }
  }

  return projects;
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

  // Detect monorepo sub-projects with fallback order: Nx → pnpm → Yarn/npm → Lerna
  let subProjects: ReadonlyArray<ProjectInfo> = [];

  // 1. Nx detection (nx.json + workspace.json/project.json)
  const nxProjects = await detectNxProjects(rootDirectory);
  if (nxProjects && nxProjects.length > 0) {
    console.log(chalk.blue('Nx monorepo detected. Scanning for projects...'));
    subProjects = await resolveNxProjects(rootDirectory, nxProjects, rootProjectName);
  }

  // 2. pnpm detection (pnpm-workspace.yaml)
  if (subProjects.length === 0) {
    const pnpmPatterns = await detectPnpmWorkspaces(rootDirectory);
    if (pnpmPatterns) {
      console.log(chalk.blue('pnpm monorepo detected. Scanning for workspaces...'));
      subProjects = await resolveWorkspacePatterns(rootDirectory, pnpmPatterns, rootProjectName);
    }
  }

  // 3. Yarn/npm detection (package.json workspaces)
  if (subProjects.length === 0) {
    const npmYarnPatterns = detectNpmYarnWorkspaces(rootPackageJson);
    if (npmYarnPatterns) {
      console.log(chalk.blue('Monorepo detected. Scanning for workspaces...'));
      subProjects = await resolveWorkspacePatterns(rootDirectory, npmYarnPatterns, rootProjectName);
    }
  }

  // 4. Lerna detection (lerna.json)
  if (subProjects.length === 0) {
    const lernaPatterns = await detectLernaPackages(rootDirectory);
    if (lernaPatterns) {
      console.log(chalk.blue('Lerna monorepo detected. Scanning for packages...'));
      subProjects = await resolveWorkspacePatterns(rootDirectory, lernaPatterns, rootProjectName);
    }
  }

  if (subProjects.length > 0) {
    projectsToAudit.push(...subProjects);
    console.log(chalk.blue(`Found ${subProjects.length.toString()} sub-projects.`));
  }

  return projectsToAudit;
}

function filterProjectsByNames(
  allProjects: ReadonlyArray<ProjectInfo>,
  namesCsv: string,
): ReadonlyArray<ProjectInfo> {
  const requestedNames = new Set(
    namesCsv
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0),
  );
  return allProjects.filter((project) => requestedNames.has(project.name.toLowerCase()));
}

export async function selectProjectsToAudit(
  allProjects: ReadonlyArray<ProjectInfo>,
  cliProjectsFlag?: string,
): Promise<ReadonlyArray<ProjectInfo>> {
  if (allProjects.length <= 1) {
    return allProjects;
  }

  // 1. AUDIT_PROJECTS env var (CI/CD)
  const environmentProjects = process.env['AUDIT_PROJECTS'];
  if (environmentProjects) {
    const filtered = filterProjectsByNames(allProjects, environmentProjects);
    if (filtered.length > 0) return filtered;

    console.warn(
      chalk.yellow(
        'Warning: No valid projects found in AUDIT_PROJECTS. Falling back to interactive selection.',
      ),
    );
  }

  // 2. --projects CLI flag (scripted)
  if (cliProjectsFlag) {
    const filtered = filterProjectsByNames(allProjects, cliProjectsFlag);
    if (filtered.length > 0) return filtered;

    console.warn(
      chalk.yellow(
        'Warning: No valid projects found for --projects flag. Falling back to interactive selection.',
      ),
    );
  }

  if (isNonInteractiveModeEnabled) {
    return allProjects;
  }

  // 3. Interactive prompt
  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;

  const choices = allProjects.map((project) => {
    const suffix = project.isRoot ? chalk.dim(' (root)') : '';
    const relativePath =
      !project.isRoot && project.parentName
        ? chalk.dim(` ${path.relative(process.cwd(), project.path)}`)
        : '';
    return {
      name: `${project.name}${suffix}${relativePath}`,
      value: project.name,
      checked: true,
    };
  });

  const answers = (await inquirer.prompt([
    {
      type: 'checkbox',
      name: 'projects',
      message: 'Select projects to audit:',
      choices,
      pageSize: choices.length,
      validate: (answer: ReadonlyArray<string>): string | true => {
        if (answer.length === 0) return 'You must choose at least one project.';
        return true;
      },
    },
  ])) as { readonly projects: ReadonlyArray<string> };

  const selectedNames = new Set(answers.projects.map((name) => name.toLowerCase()));
  return allProjects.filter((project) => selectedNames.has(project.name.toLowerCase()));
}

async function collectProjectFiles(
  project: ProjectInfo,
  allProjects: ReadonlyArray<ProjectInfo>,
  configIgnorePatterns: ReadonlyArray<string>,
): Promise<ReadonlyArray<string>> {
  const subProjectIgnorePatterns = project.isRoot
    ? allProjects.filter((p) => !p.isRoot).map((p) => `${path.relative(project.path, p.path)}/**`)
    : [];

  const allFiles = await fastGlob(['**/*'], {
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
      ...configIgnorePatterns,
    ],
    dot: true,
  });

  // Apply .gitignore rules to exclude gitignored files
  const gitignorePath = path.join(project.path, '.gitignore');
  try {
    const fs = await import('node:fs/promises');
    const gitignoreContent = await fs.readFile(gitignorePath, 'utf8');
    const ig = ignore().add(gitignoreContent);
    return allFiles.filter((file) => !ig.ignores(file));
  } catch {
    return allFiles;
  }
}

function resolveDiffAwareConfig(
  rawConfig: AuditConfig,
  options: CliOptions,
  isPrMode: boolean,
): AuditConfig['diffAware'] {
  const rawDiffAware =
    options.diffAware ??
    (options.onlyChangedLines === true || options.strictDiff === true ? 'suppress' : undefined);

  if (rawDiffAware !== undefined) {
    return { ...rawConfig.diffAware, mode: rawDiffAware };
  }
  if (isPrMode && rawConfig.diffAware?.mode === undefined) {
    return { ...rawConfig.diffAware, mode: 'suppress' };
  }
  return rawConfig.diffAware;
}

function applyDiffAwareToConfig(
  rawConfig: AuditConfig,
  options: CliOptions,
  isPrMode: boolean,
): AuditConfig {
  const diffAware = resolveDiffAwareConfig(rawConfig, options, isPrMode);
  if (diffAware !== undefined) {
    return { ...rawConfig, diffAware };
  }
  return rawConfig;
}

async function buildAuditContext(
  project: ProjectInfo,
  allProjects: ReadonlyArray<ProjectInfo>,
  files: Array<string>,
  aiService: AiService | undefined,
  rootDirectory: string,
  options: CliOptions,
): Promise<{ context: FileSystemAuditContext }> {
  const workspacePaths = allProjects
    .filter((p) => p.path !== project.path)
    .map((p) => path.relative(project.path, p.path));

  const context = new FileSystemAuditContext(
    project.path,
    files,
    workspacePaths,
    aiService,
    rootDirectory,
    {},
    options.pullRequestBase,
    options.pullRequestHead,
  );

  const rawConfig = await loadConfig(project.path);
  const loadedConfig = applyDiffAwareToConfig(rawConfig, options, context.isPullRequestMode);

  context.config = loadedConfig;
  if (options.pullRequestTitle !== undefined) {
    context.pullRequestTitle = options.pullRequestTitle;
  }
  if (options.pullRequestDescription !== undefined) {
    context.pullRequestDescription = options.pullRequestDescription;
  }
  return { context };
}

async function generateReport(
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
    if (isNonInteractiveModeEnabled) return true;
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

async function openPullRequestPage(options: CliOptions, projectPath: string): Promise<void> {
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

async function runAiReview(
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

async function shouldRunAiReview(
  write: boolean,
  aiService: AiService | undefined,
  options: CliOptions,
): Promise<boolean> {
  if (!write || !aiService) return false;
  if (options.review === true) return true;
  if (isNonInteractiveModeEnabled) return false;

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

function createProjectFileReader(projectRoot: string): (filePath: string) => Promise<string> {
  return async (filePath: string): Promise<string> => {
    const fs = await import('node:fs/promises');
    const absolutePath = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
    return fs.readFile(absolutePath, 'utf8');
  };
}

function createProjectFileWriter(
  projectRoot: string,
): (filePath: string, content: string) => Promise<void> {
  return async (filePath: string, content: string): Promise<void> => {
    const fs = await import('node:fs/promises');
    const absolutePath = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
    await fs.writeFile(absolutePath, content, 'utf8');
  };
}

async function shouldRunFixSuggestions(
  aiService: AiService | undefined,
  options: CliOptions,
  promptMessage = 'Would you like AI to generate fix suggestions for found issues?',
  promptDefault = false,
): Promise<boolean> {
  if (!aiService) return false;
  if (options.suggestFixes === true || options.applyFixes === true || options.fixPr === true) {
    return true;
  }
  if (isNonInteractiveModeEnabled) return false;

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { shouldSuggest } = (await inquirer.prompt([
    {
      type: 'confirm',
      name: 'shouldSuggest',
      message: promptMessage,
      default: promptDefault,
    },
  ])) as { shouldSuggest: boolean };
  return shouldSuggest;
}

function parsePositiveIntegerOption(
  value: string | undefined,
  flagName: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    console.warn(
      chalk.yellow(`Ignoring ${flagName}: expected a positive integer, got "${value}".`),
    );
    return undefined;
  }
  return parsed;
}

function parseSeverityOption(value: string | undefined, flagName: string): Severity | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (!allSeverityLevels.includes(normalized as Severity)) {
    console.warn(
      chalk.yellow(
        `Ignoring ${flagName}: expected one of ${allSeverityLevels.join(', ')}, got "${value}".`,
      ),
    );
    return undefined;
  }
  return normalized as Severity;
}

function parseConfidenceOption(
  value: string | undefined,
  flagName: string,
): Confidence | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (!(allConfidenceLevels as ReadonlyArray<string>).includes(normalized)) {
    console.warn(
      chalk.yellow(
        `Ignoring ${flagName}: expected one of ${allConfidenceLevels.join(', ')}, got "${value}".`,
      ),
    );
    return undefined;
  }
  return normalized as Confidence;
}

/** Translates the `--fix-*` flags into guardrail overrides for the remediator. */
function resolveRemediationOverrides(options: CliOptions): RemediationGuardrailOverrides {
  const minSeverity = parseSeverityOption(options.fixMinSeverity, '--fix-min-severity');
  const minConfidence = parseConfidenceOption(options.fixMinConfidence, '--fix-min-confidence');
  const maxFixes = parsePositiveIntegerOption(options.fixMaxFixes, '--fix-max-fixes');
  const maxFiles = parsePositiveIntegerOption(options.fixMaxFiles, '--fix-max-files');
  const maxChangedLinesPerFix = parsePositiveIntegerOption(options.fixMaxLines, '--fix-max-lines');

  const verifyCommands =
    typeof options.fixVerify === 'string'
      ? options.fixVerify
          .split(',')
          .map((command) => command.trim())
          .filter((command) => command.length > 0)
      : undefined;

  return {
    ...(minSeverity === undefined ? {} : { minSeverity }),
    ...(minConfidence === undefined ? {} : { minConfidence }),
    ...(maxFixes === undefined ? {} : { maxFixes }),
    ...(maxFiles === undefined ? {} : { maxFiles }),
    ...(maxChangedLinesPerFix === undefined ? {} : { maxChangedLinesPerFix }),
    ...(verifyCommands === undefined ? {} : { verifyCommands }),
    ...(options.fixVerify === false ? { isVerificationEnabled: false } : {}),
  };
}

async function readPackageScripts(projectRoot: string): Promise<Readonly<Record<string, string>>> {
  const fs = await import('node:fs/promises');
  try {
    const content = await fs.readFile(path.join(projectRoot, 'package.json'));
    const parsed = JSON.parse(content.toString()) as {
      scripts?: Readonly<Record<string, string>>;
    };
    return parsed.scripts ?? {};
  } catch {
    return {};
  }
}

function logRemediationOutcome(
  result: RemediationResult,
  describeRejectionReason: (reason: RemediationRejectionReason) => string,
  describeSkipReason: (reason: FixSkipReason) => string,
): void {
  console.log(
    chalk.green(
      `Applied ${result.applied.length.toString()} fix(es) across ${result.changedFiles.length.toString()} file(s).`,
    ),
  );
  for (const applied of result.applied) {
    console.log(chalk.dim(`  ✓ ${applied.filePath} — ${applied.suggestion.issue.message}`));
  }

  const notApplied = [
    ...result.rejected.map(
      (rejected) =>
        `${rejected.suggestion.filePath} — ${rejected.suggestion.issue.message} (${describeRejectionReason(rejected.reason)})`,
    ),
    ...result.skipped.map(
      (skipped) =>
        `${skipped.filePath} — ${skipped.suggestion.issue.message} (${describeSkipReason(skipped.reason)})`,
    ),
  ];
  if (notApplied.length > 0) {
    console.log(
      chalk.yellow(`Left ${notApplied.length.toString()} suggestion(s) for a human to handle:`),
    );
    for (const description of notApplied) {
      console.log(chalk.dim(`  ~ ${description}`));
    }
  }

  for (const command of result.verification?.commands ?? []) {
    const label = command.isSuccess ? chalk.green('✓') : chalk.red('✗');
    console.log(`  ${label} ${command.command}`);
  }

  if (result.didRevert) {
    console.log(chalk.red('Rolled back every applied fix because verification failed.'));
    const failedCommand = result.verification?.commands.find((command) => !command.isSuccess);
    if (failedCommand) {
      console.log(chalk.dim(failedCommand.output));
    }
  }

  if (result.pullRequest?.branch !== undefined) {
    console.log(
      chalk.green(
        `Created branch "${result.pullRequest.branch}" from "${result.pullRequest.baseBranch}".`,
      ),
    );
  }
  if (result.pullRequest?.pullRequestUrl !== undefined) {
    console.log(chalk.green(`Opened fix pull request: ${result.pullRequest.pullRequestUrl}`));
  }
  if (result.warning !== undefined) {
    console.log(chalk.yellow(result.warning));
  }
}

/**
 * Runs the agentic-remediation loop over the generated fix suggestions: gate by
 * guardrails, apply, verify, and (for `--fix-pr`) open a pull request that links
 * back to the audit it came from.
 */
async function runAgenticRemediation(
  fixResult: FixSuggestionsResult,
  auditResult: AuditResult,
  projectRoot: string,
  outputPath: string,
  options: CliOptions,
  config: AuditConfig,
): Promise<void> {
  const {
    runRemediation,
    resolveRemediationGuardrails,
    resolveVerificationCommands,
    describeRejectionReason,
  } = await import('../core/RemediationOrchestrator');
  const { describeSkipReason } = await import('../core/FixApplier');
  const { linkFixPullRequestToSource } = await import('../utils/fixPullRequest');

  const baseGuardrails = resolveRemediationGuardrails(
    config.remediation,
    resolveRemediationOverrides(options),
  );
  const verifyCommands = resolveVerificationCommands(
    baseGuardrails,
    await readPackageScripts(projectRoot),
  );
  const guardrails: RemediationGuardrails = { ...baseGuardrails, verifyCommands };

  const shouldOpenPullRequest = options.fixPr === true;
  console.log(
    chalk.cyan(
      `\nApplying fixes under remediation guardrails (min severity ${guardrails.minSeverity}, ` +
        `min confidence ${guardrails.minConfidence}, max ${guardrails.maxFixes.toString()} fix(es) ` +
        `across ${guardrails.maxFiles.toString()} file(s))...`,
    ),
  );
  if (verifyCommands.length > 0) {
    console.log(chalk.dim(`Verification: ${verifyCommands.join(' && ')}`));
  } else {
    console.log(chalk.yellow('Verification is disabled; fixes are applied unverified.'));
  }

  const sourcePullRequestNumber =
    options.pullRequestNumber === undefined
      ? undefined
      : Number.parseInt(options.pullRequestNumber, 10);

  const result = await runRemediation({
    fixResult,
    projectRoot,
    guardrails,
    io: {
      readFile: createProjectFileReader(projectRoot),
      writeFile: createProjectFileWriter(projectRoot),
    },
    shouldOpenPullRequest,
    auditContext: {
      projectName: auditResult.projectName,
      timestamp: auditResult.timestamp,
      overallScore: auditResult.overallScore,
      reportPath: outputPath,
      ...(sourcePullRequestNumber !== undefined && Number.isInteger(sourcePullRequestNumber)
        ? { sourcePullRequestNumber }
        : {}),
    },
  });

  logRemediationOutcome(result, describeRejectionReason, describeSkipReason);

  if (result.status === 'no-eligible-fixes') {
    console.log(
      chalk.yellow(
        'No suggestion passed the remediation guardrails; see the fix report for the full list.',
      ),
    );
  }

  const fixPullRequestUrl = result.pullRequest?.pullRequestUrl;
  if (
    fixPullRequestUrl !== undefined &&
    sourcePullRequestNumber !== undefined &&
    Number.isInteger(sourcePullRequestNumber)
  ) {
    const warning = linkFixPullRequestToSource({
      cwd: projectRoot,
      sourcePullRequestNumber,
      fixPullRequestUrl,
    });
    console.log(
      warning === undefined
        ? chalk.green(`Linked the fix pull request from #${sourcePullRequestNumber.toString()}.`)
        : chalk.yellow(warning),
    );
  }
}

async function runFixSuggestions(
  result: AuditResult,
  aiService: AiService,
  projectRoot: string,
  outputPath: string,
  options: CliOptions,
  config: AuditConfig,
): Promise<void> {
  const fs = await import('node:fs/promises');
  const { generateFixSuggestions, formatFixSuggestionsAsMarkdown } =
    await import('../core/FixSuggester');

  console.log(chalk.cyan('\nGenerating AI fix suggestions for found issues...'));

  const fixResult = await generateFixSuggestions(
    result,
    aiService,
    createProjectFileReader(projectRoot),
    projectRoot,
  );
  const fixMarkdown = formatFixSuggestionsAsMarkdown(fixResult, projectRoot);

  const fixPath = outputPath.replace(/\.\w+$/, '-fixes.md');
  await fs.writeFile(fixPath, fixMarkdown);
  console.log(chalk.green(`Fix suggestions saved to: ${fixPath}`));
  console.log(
    chalk.bold(
      `Issues Processed: ${fixResult.totalIssuesProcessed.toString()} | Suggestions Generated: ${fixResult.totalSuggestionsGenerated.toString()}`,
    ),
  );

  if ((options.applyFixes === true || options.fixPr === true) && fixResult.suggestions.length > 0) {
    await runAgenticRemediation(fixResult, result, projectRoot, outputPath, options, config);
  }
}

async function shouldRunStakeholderSummary(
  aiService: AiService | undefined,
  options: CliOptions,
): Promise<boolean> {
  if (!aiService) return false;
  if (options.explainScore === true) return true;
  if (isNonInteractiveModeEnabled) return false;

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

async function runStakeholderSummary(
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

async function writeReportToFile(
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

async function generateFixesForIssues(
  issues: ReadonlyArray<AuditIssue>,
  aiService: AiService,
  projectRoot: string,
  projectName: string,
): Promise<ReadonlyMap<AuditIssue, FixSuggestion>> {
  const { generateFixSuggestionsForIssues } = await import('../core/FixSuggester');

  const fixResult = await generateFixSuggestionsForIssues(
    issues,
    aiService,
    createProjectFileReader(projectRoot),
    projectRoot,
    projectName,
  );

  // FixSuggester copies issue objects, so match suggestions back by content
  const fixes = new Map<AuditIssue, FixSuggestion>();
  for (const suggestion of fixResult.suggestions) {
    const match = issues.find(
      (issue) =>
        !fixes.has(issue) &&
        issue.message === suggestion.issue.message &&
        issue.line === suggestion.issue.line &&
        issue.severity === suggestion.issue.severity,
    );
    if (match) {
      fixes.set(match, suggestion);
    }
  }
  return fixes;
}

const severityColor: Readonly<Record<string, (s: string) => string>> = {
  critical: chalk.red.bold,
  high: chalk.red,
  medium: chalk.yellow,
  low: chalk.blue,
  info: chalk.gray,
};

function formatIssueLocation(issue: AuditIssue): string | undefined {
  if (issue.filePath === undefined) return undefined;
  return issue.line === undefined ? issue.filePath : `${issue.filePath}:${String(issue.line)}`;
}

function printIssuePreview(issue: AuditIssue): void {
  const colorFunction = severityColor[issue.severity] ?? chalk.white;
  const location = formatIssueLocation(issue);

  console.log('');
  console.log(colorFunction(`● [${issue.severity.toUpperCase()}] ${issue.message}`));
  if (location !== undefined) {
    console.log(chalk.dim(`  ${location}`));
  }
  if (issue.details !== undefined) {
    console.log(chalk.white(`  ${issue.details}`));
  }
  if (issue.recommendation !== undefined) {
    console.log(chalk.cyan(`  → ${issue.recommendation}`));
  }
  if (issue.codeContext !== undefined && issue.codeContext.lines.length > 0) {
    console.log('');
    for (const contextLine of issue.codeContext.lines) {
      const linePrefix = `  ${String(contextLine.lineNumber).padStart(4)} │ `;
      if (contextLine.isIssueLine) {
        console.log(chalk.red(`${linePrefix}${contextLine.content}`));
      } else {
        console.log(chalk.dim(`${linePrefix}${contextLine.content}`));
      }
    }
  } else if (issue.snippet !== undefined) {
    console.log('');
    console.log(chalk.dim(`  ${String(issue.line ?? '').padStart(4)} │ `) + issue.snippet);
  }
  console.log('');
}

function printDryRunPlan(plan: PostPlan): void {
  const placementLabel: Readonly<Record<CommentPlacement, string>> = {
    inline: 'inline comment on',
    file: 'file-level comment on',
    summary: 'summary comment:',
  };

  console.log(chalk.bold.cyan('\n── Dry run: no comments will be posted ──'));
  for (const comment of plan.comments) {
    console.log('');
    console.log(
      chalk.cyan(`── would post ${placementLabel[comment.placement]} ${comment.target} ──`),
    );
    console.log(comment.body);
  }
  if (plan.skippedAlreadyPosted > 0) {
    console.log('');
    console.log(
      chalk.dim(`⏭ Would skip ${String(plan.skippedAlreadyPosted)} already posted issue(s)`),
    );
  }
  if (plan.comments.length === 0) {
    console.log(chalk.dim('Nothing would be posted.'));
  }
  console.log('');
}

function logBatchResult(batchResult: BatchPostResult): void {
  const parts: Array<string> = [];
  if (batchResult.postedInline > 0) {
    parts.push(`${String(batchResult.postedInline)} inline`);
  }
  if (batchResult.postedFileLevel > 0) {
    parts.push(`${String(batchResult.postedFileLevel)} file-level`);
  }
  if (batchResult.postedSummary > 0) {
    parts.push(`${String(batchResult.postedSummary)} in summary`);
  }
  if (parts.length > 0) {
    console.log(chalk.green(`✓ Posted ${parts.join(', ')} comment(s)`));
  }
  if (batchResult.skippedAlreadyPosted > 0) {
    console.log(
      chalk.dim(`⏭ Skipped ${String(batchResult.skippedAlreadyPosted)} already posted issue(s)`),
    );
  }
  if (parts.length === 0 && batchResult.skippedAlreadyPosted === 0) {
    console.log(chalk.dim('Nothing to post.'));
  }
}

/**
 * Computes each issue's suppression fingerprint (see `computeIssueFingerprint`)
 * keyed by the issue object itself, so it can be threaded through the GitHub
 * posting pipeline the same way per-issue fix suggestions are — the aspect
 * association (`aspectId`) needed to compute it is only available here, at
 * `result.aspects`, and is otherwise lost once issues are flattened for
 * posting.
 */
function computeFingerprintsByIssue(result: AuditResult): ReadonlyMap<AuditIssue, string> {
  const fingerprints = new Map<AuditIssue, string>();
  for (const aspect of result.aspects) {
    for (const issue of aspect.issues) {
      fingerprints.set(issue, computeIssueFingerprint(aspect.aspectId, issue));
    }
  }
  return fingerprints;
}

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
    return;
  }
  const fingerprints = computeFingerprintsByIssue(result);

  if (isNonInteractiveModeEnabled) {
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
      printDryRunPlan(poster.renderPlan(allIssues, ciFixes, fingerprints));
      return;
    }
    logBatchResult(await poster.postBatch(allIssues, ciFixes, fingerprints));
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
    printDryRunPlan(poster.renderPlan(issuesToPost, fixes, fingerprints));
    return;
  }

  console.log(chalk.cyan(`Posting ${String(issuesToPost.length)} issue(s) to the PR...`));
  const batchResult = await poster.postBatch(issuesToPost, fixes, fingerprints);
  logBatchResult(batchResult);
}

function isConfidence(value: string): value is Confidence {
  return (allConfidenceLevels as ReadonlyArray<string>).includes(value);
}

/**
 * Resolves the effective minimum-confidence gate from the CLI flag (which wins)
 * or config. Returns undefined when no gate applies — either nothing was
 * configured, the value was `low` (a no-op), or the CLI value was invalid.
 */
function resolveMinConfidence(options: CliOptions, config: AuditConfig): Confidence | undefined {
  const raw = options.minConfidence?.trim() ?? config.gate?.minConfidence;
  if (raw === undefined || raw === '') return undefined;

  if (!isConfidence(raw)) {
    console.warn(
      chalk.yellow(
        `Warning: invalid --min-confidence value "${raw}"; expected one of ${allConfidenceLevels.join(', ')}.`,
      ),
    );
    return undefined;
  }

  return raw === 'low' ? undefined : raw;
}

function applyFailUnderThreshold(result: AuditResult, options: CliOptions): void {
  if (options.failUnder === undefined) return;

  const threshold = Number(options.failUnder);
  if (Number.isNaN(threshold)) {
    console.warn(chalk.yellow(`Warning: invalid --fail-under value: ${options.failUnder}`));
    return;
  }

  if (result.overallScore < threshold) {
    process.exitCode = 1;
    console.error(
      chalk.red(
        `✗ Overall score ${result.overallScore.toString()} is below the --fail-under threshold of ${threshold.toString()}`,
      ),
    );
  }
}

/**
 * Merges tech-debt estimate inputs from CLI flags (highest precedence) and the
 * `techDebt` config section, leaving anything unset for `estimateTechDebt` to
 * fill with its defaults.
 */
function resolveTechDebtOptions(config: AuditConfig, options: CliOptions): TechDebtOptions {
  const configTechDebt = config.techDebt;

  const flagHourlyRate = options.hourlyRate === undefined ? undefined : Number(options.hourlyRate);
  const hourlyRate =
    flagHourlyRate !== undefined && Number.isFinite(flagHourlyRate) && flagHourlyRate > 0
      ? flagHourlyRate
      : configTechDebt?.hourlyRate;

  const currency = options.debtCurrency ?? configTechDebt?.currency;

  return {
    ...(hourlyRate === undefined ? {} : { hourlyRate }),
    ...(currency === undefined ? {} : { currency }),
    ...(configTechDebt?.hoursBySeverity === undefined
      ? {}
      : { hoursBySeverity: configTechDebt.hoursBySeverity }),
  };
}

function logTechDebtSummary(
  techDebt: AuditResult['techDebt'],
  scoreComparison: ScoreComparison | undefined,
): void {
  if (techDebt === undefined) return;

  let trend = '';
  if (scoreComparison?.techDebtHoursDelta !== undefined) {
    const delta = scoreComparison.techDebtHoursDelta;
    if (delta > 0) {
      trend = chalk.red(` (▲ ${delta.toString()}h since last audit)`);
    } else if (delta < 0) {
      trend = chalk.green(` (▼ ${Math.abs(delta).toString()}h since last audit)`);
    } else {
      trend = chalk.dim(' (unchanged since last audit)');
    }
  }

  console.log(
    chalk.cyan(
      `Estimated tech debt: ${techDebt.totalHours.toString()}h ≈ ${formatCost(techDebt.totalCost, techDebt.currency)} ` +
        `at ${formatCost(techDebt.hourlyRate, techDebt.currency)}/h`,
    ) + trend,
  );
}

export interface BudgetOverrun {
  readonly label: string;
  readonly debt: number;
  readonly budget: number;
}

/**
 * Reports which parts of the configured `gate.budget` a PR's quality debt has
 * exceeded, if any. Empty when there is no budget configured, no debt was
 * computed (i.e. not PR mode), or the PR is within budget.
 */
function findBudgetOverruns(
  result: AuditResult,
  config: AuditConfig,
): ReadonlyArray<BudgetOverrun> {
  const budget = config.gate?.budget;
  const debt = result.qualityDebt;
  if (budget === undefined || debt === undefined) return [];

  const overruns: Array<BudgetOverrun> = [];

  if (budget.overall !== undefined && debt.overall > budget.overall) {
    overruns.push({ label: 'overall', debt: debt.overall, budget: budget.overall });
  }

  if (budget.categories !== undefined) {
    for (const [category, categoryBudget] of Object.entries(budget.categories)) {
      const categoryDebt = debt.byCategory[category as AuditCategory] ?? 0;
      if (categoryDebt > categoryBudget) {
        overruns.push({ label: category, debt: categoryDebt, budget: categoryBudget });
      }
    }
  }

  return overruns;
}

/**
 * Gates a PR on accumulated quality debt instead of (or alongside) a hard
 * score threshold: the PR may add up to `gate.budget.overall`/`.categories`
 * worth of weighted debt from in-diff issues before failing. A no-op outside
 * PR mode, since `result.qualityDebt` is only computed there.
 */
function applyBudgetGate(budgetOverruns: ReadonlyArray<BudgetOverrun>): void {
  for (const overrun of budgetOverruns) {
    process.exitCode = 1;
    console.error(
      chalk.red(
        `✗ Quality debt for ${overrun.label} (${overrun.debt.toString()}) exceeds its budget of ${overrun.budget.toString()}`,
      ),
    );
  }
}

async function resolveLocalHeadCommitSha(projectPath: string): Promise<string | undefined> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: projectPath });
    return stdout.trim();
  } catch (error) {
    console.debug('Could not resolve HEAD commit SHA:', error);
    return undefined;
  }
}

/**
 * Resolves the commit SHA to attach a status to. When a PR number is known,
 * asks GitHub for the PR's actual head SHA — the local working tree's HEAD is
 * not a reliable stand-in in PR-review flows that fetch a ref without checking
 * it out (only `git rev-parse HEAD` in the audited directory), so it would
 * post the status to the wrong commit. Falls back to the local HEAD for
 * non-PR runs (e.g. the main audit CLI) where no PR context exists.
 */
async function resolveHeadCommitSha(
  projectPath: string,
  owner: string,
  repo: string,
  token: string,
  pullRequestNumber: string | undefined,
): Promise<string | undefined> {
  if (pullRequestNumber !== undefined) {
    try {
      const { fetchPullRequestInfo } = await import('../utils/githubApi');
      const prInfo = await fetchPullRequestInfo(owner, repo, Number(pullRequestNumber), token);
      return prInfo.headSha;
    } catch (error) {
      console.warn(
        chalk.yellow(
          'Warning: Could not fetch PR head SHA from GitHub, falling back to local HEAD.',
        ),
        error,
      );
    }
  }

  return resolveLocalHeadCommitSha(projectPath);
}

/**
 * Ingests false-positive marks left on PR comments — either a reply matching
 * the `/tech-audit false-positive: <reason>` convention or a 👎 reaction (see
 * `collectFalsePositiveMarks`, which fetches the PR's comments once and
 * resolves reply-vs-reaction precedence) — and records them to the
 * false-positives file, so the issue is suppressed starting with this run.
 * Best-effort: silently does nothing without a resolvable token/owner/repo,
 * since this is a convenience on top of the primary config-file suppression
 * mechanism.
 */
async function ingestFalsePositiveMarksFromPr(
  project: ProjectInfo,
  options: CliOptions,
  falsePositivesPath: string | undefined,
): Promise<void> {
  if (options.pullRequestNumber === undefined) return;

  const { resolveAzureDevOpsToken, detectAzureRepoFromGitRemote } =
    await import('../utils/azureDevopsApi');
  const azureToken = resolveAzureDevOpsToken(options.azureToken);

  if (azureToken) {
    let repoContext;
    try {
      repoContext = detectAzureRepoFromGitRemote(project.path);
    } catch {
      repoContext = undefined;
    }

    if (repoContext) {
      const { collectFalsePositiveMarks } = await import('../reporters/AzureDevOpsPrReporter');
      const marks = await collectFalsePositiveMarks(
        repoContext.organizationUrl,
        repoContext.project,
        repoContext.repo,
        options.pullRequestNumber,
        azureToken,
      );

      if (marks.length > 0) {
        const { addFalsePositive } = await import('../core/FalsePositives');
        for (const mark of marks) {
          await addFalsePositive(
            project.path,
            {
              fingerprint: mark.fingerprint,
              reason: mark.reason,
              markedBy: mark.markedBy,
              markedAt: new Date().toISOString(),
            },
            falsePositivesPath,
          );
        }
        console.log(
          chalk.gray(
            `Recorded ${marks.length.toString()} new false-positive mark(s) from Azure DevOps PR threads.`,
          ),
        );
        return;
      }
    }
  }

  const { resolveGitlabToken, detectGitlabRepoFromGitRemote } = await import('../utils/gitlabApi');
  const gitlabToken = resolveGitlabToken(options.gitlabToken);

  if (gitlabToken) {
    let gitlabRepoContext;
    try {
      gitlabRepoContext = detectGitlabRepoFromGitRemote(project.path);
    } catch {
      gitlabRepoContext = undefined;
    }

    if (gitlabRepoContext) {
      const { collectFalsePositiveMarks: collectGitlabFalsePositiveMarks } =
        await import('../reporters/GitlabMrReporter');
      const marks = await collectGitlabFalsePositiveMarks(
        gitlabRepoContext.host,
        gitlabRepoContext.projectPath,
        options.pullRequestNumber,
        gitlabToken,
      );

      if (marks.length > 0) {
        const { addFalsePositive } = await import('../core/FalsePositives');
        for (const mark of marks) {
          await addFalsePositive(
            project.path,
            {
              fingerprint: mark.fingerprint,
              reason: mark.reason,
              markedBy: mark.markedBy,
              markedAt: new Date().toISOString(),
            },
            falsePositivesPath,
          );
        }
        console.log(
          chalk.gray(
            `Recorded ${marks.length.toString()} new false-positive mark(s) from GitLab MR discussions.`,
          ),
        );
        return;
      }
    }
  }

  const { resolveBitbucketToken, detectBitbucketRepoFromGitRemote } =
    await import('../utils/bitbucketApi');
  const bitbucketToken = resolveBitbucketToken(options.bitbucketToken);

  if (bitbucketToken) {
    let bitbucketRepoContext;
    try {
      bitbucketRepoContext = detectBitbucketRepoFromGitRemote(project.path);
    } catch {
      bitbucketRepoContext = undefined;
    }

    if (bitbucketRepoContext) {
      const { collectFalsePositiveMarks: collectBitbucketFalsePositiveMarks } =
        await import('../reporters/BitbucketPrReporter');
      const marks = await collectBitbucketFalsePositiveMarks(
        bitbucketRepoContext.workspace,
        bitbucketRepoContext.repoSlug,
        options.pullRequestNumber,
        bitbucketToken,
      );

      if (marks.length > 0) {
        const { addFalsePositive } = await import('../core/FalsePositives');
        for (const mark of marks) {
          await addFalsePositive(
            project.path,
            {
              fingerprint: mark.fingerprint,
              reason: mark.reason,
              markedBy: mark.markedBy,
              markedAt: new Date().toISOString(),
            },
            falsePositivesPath,
          );
        }
        console.log(
          chalk.gray(
            `Recorded ${marks.length.toString()} new false-positive mark(s) from Bitbucket PR comments.`,
          ),
        );
        return;
      }
    }
  }

  const { resolveGithubToken, detectRepoFromGitRemote } = await import('../utils/githubApi');
  const token = resolveGithubToken(options.githubToken);
  if (!token) return;

  let owner: string;
  let repo: string;
  try {
    ({ owner, repo } = detectRepoFromGitRemote(project.path));
  } catch {
    return;
  }

  const { collectFalsePositiveMarks } = await import('../reporters/GithubPrReporter');
  const marks = await collectFalsePositiveMarks(owner, repo, options.pullRequestNumber, token);
  if (marks.length === 0) return;

  const { addFalsePositive } = await import('../core/FalsePositives');
  for (const mark of marks) {
    await addFalsePositive(
      project.path,
      {
        fingerprint: mark.fingerprint,
        reason: mark.reason,
        markedBy: mark.markedBy,
        markedAt: new Date().toISOString(),
      },
      falsePositivesPath,
    );
  }
  console.log(
    chalk.gray(`Recorded ${marks.length.toString()} new false-positive mark(s) from PR comments.`),
  );
}

/**
 * Sets a real GitHub commit status check or Azure DevOps PR status check for the audit result,
 * independent of the chosen --report format.
 */
async function setPullRequestCommitStatus(
  result: AuditResult,
  project: ProjectInfo,
  totalProjects: number,
  options: CliOptions,
  budgetOverruns: ReadonlyArray<BudgetOverrun>,
): Promise<void> {
  if (options.setCommitStatus !== true) return;

  const rawThreshold = options.failUnder === undefined ? undefined : Number(options.failUnder);
  const threshold =
    rawThreshold !== undefined && !Number.isNaN(rawThreshold) ? rawThreshold : undefined;
  const isBelowThreshold = threshold !== undefined && result.overallScore < threshold;
  const isOverBudget = budgetOverruns.length > 0;

  const safeProjectName = project.name.replaceAll(/[^a-z0-9]/gi, '-').toLowerCase();
  const context = totalProjects > 1 ? `tech-audit/${safeProjectName}` : 'tech-audit';

  const failureReasons: Array<string> = [];
  if (threshold !== undefined && isBelowThreshold) {
    failureReasons.push(`below threshold ${threshold.toString()}`);
  }
  if (isOverBudget) {
    failureReasons.push(
      `over budget: ${budgetOverruns.map((overrun) => overrun.label).join(', ')}`,
    );
  }
  const description =
    failureReasons.length > 0
      ? `Score: ${result.overallScore.toString()}/100 (${failureReasons.join('; ')})`
      : `Score: ${result.overallScore.toString()}/100`;

  const { resolveAzureDevOpsToken, detectAzureRepoFromGitRemote, createAzurePullRequestStatus } =
    await import('../utils/azureDevopsApi');
  const azureToken = resolveAzureDevOpsToken(options.azureToken);

  if (
    azureToken &&
    (options.report === 'azure-inline-all' ||
      options.report === 'azure-inline-select' ||
      options.azureToken !== undefined ||
      options.pullRequestUrl?.includes('dev.azure.com') ||
      options.pullRequestUrl?.includes('visualstudio.com'))
  ) {
    let repoContext;
    try {
      repoContext = detectAzureRepoFromGitRemote(project.path);
    } catch (error) {
      console.warn(
        chalk.yellow('Warning: Could not determine Azure DevOps repo context. Skipping.'),
        error,
      );
      return;
    }

    const prNumber = options.pullRequestNumber ? Number(options.pullRequestNumber) : undefined;
    if (!prNumber) {
      console.warn(
        chalk.yellow('Warning: PR number required for Azure DevOps PR status. Skipping.'),
      );
      return;
    }

    try {
      await createAzurePullRequestStatus({
        organizationUrl: repoContext.organizationUrl,
        project: repoContext.project,
        repo: repoContext.repo,
        prNumber,
        token: azureToken,
        state: isBelowThreshold || isOverBudget ? 'failed' : 'succeeded',
        description: description.slice(0, 140),
        contextName: context,
      });
      console.log(chalk.green('Azure DevOps PR status posted.'));
    } catch (error) {
      console.error(chalk.red('Failed to set Azure DevOps PR status:'), error);
    }
    return;
  }

  const { resolveGitlabToken, detectGitlabRepoFromGitRemote, createGitlabCommitStatus } =
    await import('../utils/gitlabApi');
  const gitlabToken = resolveGitlabToken(options.gitlabToken);

  if (
    gitlabToken &&
    (options.report === 'gitlab-inline-all' ||
      options.report === 'gitlab-inline-select' ||
      options.gitlabToken !== undefined ||
      options.pullRequestUrl?.includes('/-/merge_requests/'))
  ) {
    let gitlabRepoContext;
    try {
      gitlabRepoContext = detectGitlabRepoFromGitRemote(project.path);
    } catch (error) {
      console.warn(
        chalk.yellow('Warning: Could not determine GitLab repo context. Skipping.'),
        error,
      );
      return;
    }

    if (!options.pullRequestNumber) {
      console.warn(chalk.yellow('Warning: MR number required for GitLab commit status. Skipping.'));
      return;
    }
    const mrIid = Number(options.pullRequestNumber);

    let sha: string | undefined;
    try {
      const { fetchGitlabMergeRequestInfo } = await import('../utils/gitlabApi');
      const mrInfo = await fetchGitlabMergeRequestInfo(
        gitlabRepoContext.host,
        gitlabRepoContext.projectPath,
        mrIid,
        gitlabToken,
      );
      sha = mrInfo.headSha;
    } catch (error) {
      console.warn(
        chalk.yellow(
          'Warning: Could not fetch MR head SHA from GitLab, falling back to local HEAD.',
        ),
        error,
      );
      sha = await resolveLocalHeadCommitSha(project.path);
    }
    if (!sha) {
      console.warn(chalk.yellow('Warning: Could not resolve HEAD commit SHA. Skipping.'));
      return;
    }

    try {
      await createGitlabCommitStatus({
        host: gitlabRepoContext.host,
        projectPath: gitlabRepoContext.projectPath,
        sha,
        token: gitlabToken,
        state: isBelowThreshold || isOverBudget ? 'failed' : 'success',
        description: description.slice(0, 140),
        contextName: context,
      });
      console.log(chalk.green('GitLab commit status posted.'));
    } catch (error) {
      console.error(chalk.red('Failed to set GitLab commit status:'), error);
    }
    return;
  }

  const { resolveBitbucketToken, detectBitbucketRepoFromGitRemote, createBitbucketCommitStatus } =
    await import('../utils/bitbucketApi');
  const bitbucketToken = resolveBitbucketToken(options.bitbucketToken);

  if (
    bitbucketToken &&
    (options.report === 'bitbucket-inline-all' ||
      options.report === 'bitbucket-inline-select' ||
      options.bitbucketToken !== undefined ||
      options.pullRequestUrl?.includes('bitbucket.org'))
  ) {
    let bitbucketRepoContext;
    try {
      bitbucketRepoContext = detectBitbucketRepoFromGitRemote(project.path);
    } catch (error) {
      console.warn(
        chalk.yellow('Warning: Could not determine Bitbucket repo context. Skipping.'),
        error,
      );
      return;
    }

    if (!options.pullRequestNumber) {
      console.warn(
        chalk.yellow('Warning: PR number required for Bitbucket commit status. Skipping.'),
      );
      return;
    }
    const bitbucketPrId = Number(options.pullRequestNumber);

    let sha: string | undefined;
    try {
      const { fetchBitbucketPullRequestInfo } = await import('../utils/bitbucketApi');
      const prInfo = await fetchBitbucketPullRequestInfo(
        bitbucketRepoContext.workspace,
        bitbucketRepoContext.repoSlug,
        bitbucketPrId,
        bitbucketToken,
      );
      sha = prInfo.headSha;
    } catch (error) {
      console.warn(
        chalk.yellow(
          'Warning: Could not fetch PR head SHA from Bitbucket, falling back to local HEAD.',
        ),
        error,
      );
      sha = await resolveLocalHeadCommitSha(project.path);
    }
    if (!sha) {
      console.warn(chalk.yellow('Warning: Could not resolve HEAD commit SHA. Skipping.'));
      return;
    }

    try {
      await createBitbucketCommitStatus({
        workspace: bitbucketRepoContext.workspace,
        repoSlug: bitbucketRepoContext.repoSlug,
        sha,
        token: bitbucketToken,
        state: isBelowThreshold || isOverBudget ? 'FAILED' : 'SUCCESSFUL',
        description: description.slice(0, 140),
        name: context,
      });
      console.log(chalk.green('Bitbucket commit status posted.'));
    } catch (error) {
      console.error(chalk.red('Failed to set Bitbucket commit status:'), error);
    }
    return;
  }

  const { resolveGithubToken, detectRepoFromGitRemote, createCommitStatus } =
    await import('../utils/githubApi');

  const token = resolveGithubToken(options.githubToken);
  if (!token) {
    console.warn(
      chalk.yellow(
        'Warning: --set-commit-status requires a GitHub token (--github-token, GITHUB_TOKEN, or `gh auth login`), Azure DevOps token (--azure-token), GitLab token (--gitlab-token), or Bitbucket token (--bitbucket-token). Skipping.',
      ),
    );
    return;
  }

  let owner: string;
  let repo: string;
  try {
    ({ owner, repo } = detectRepoFromGitRemote(project.path));
  } catch (error) {
    console.warn(chalk.yellow('Warning: Could not determine GitHub owner/repo. Skipping.'), error);
    return;
  }

  const sha = await resolveHeadCommitSha(
    project.path,
    owner,
    repo,
    token,
    options.pullRequestNumber,
  );
  if (!sha) {
    console.warn(chalk.yellow('Warning: Could not resolve HEAD commit SHA. Skipping.'));
    return;
  }

  try {
    await createCommitStatus({
      owner,
      repo,
      sha,
      token,
      state: isBelowThreshold || isOverBudget ? 'failure' : 'success',
      description: description.slice(0, 140),
      context,
    });
    console.log(chalk.green('Commit status posted.'));
  } catch (error) {
    console.error(chalk.red('Failed to set commit status:'), error);
  }
}

function getProjectSuffixedOutputPath(
  outputPath: string,
  project: ProjectInfo,
  totalProjects: number,
): string {
  if (totalProjects <= 1) {
    return outputPath;
  }
  const extension = path.extname(outputPath);
  const base = path.basename(outputPath, extension);
  const directory = path.dirname(outputPath);
  const safeProjectName = project.name.replaceAll(/[^a-z0-9]/gi, '-').toLowerCase();
  return path.join(directory, `${base}-${safeProjectName}${extension}`);
}

/**
 * Writes a shields.io badge JSON reflecting the score. In a multi-project
 * (monorepo) run, the path is suffixed with the project name (matching
 * `getOutputFilename`'s convention) so each project gets its own badge instead
 * of the last project audited silently overwriting the others.
 */
async function writeBadgeFile(
  result: AuditResult,
  project: ProjectInfo,
  totalProjects: number,
  options: CliOptions,
): Promise<void> {
  if (options.badgeOutput === undefined) return;

  const fs = await import('node:fs/promises');
  const { badgeReporter } = await import('../reporters/BadgeReporter');

  const badgeOutputPath = getProjectSuffixedOutputPath(options.badgeOutput, project, totalProjects);

  try {
    const badgeJson = badgeReporter.generateBadge(result);
    await fs.writeFile(badgeOutputPath, badgeJson);
    console.log(chalk.green(`Badge JSON written to: ${badgeOutputPath}`));
  } catch (error) {
    console.error(chalk.red(`Failed to write badge JSON to ${badgeOutputPath}:`), error);
  }
}

/**
 * Opt-in (`--benchmark`): submits anonymous scores to the configured benchmark
 * server and attaches the returned peer percentiles to the result. Skipped in
 * PR mode, where scores describe a diff rather than the whole codebase. Never
 * fails the audit — a benchmark error only produces a warning.
 */
async function applyPeerBenchmark(
  result: AuditResult,
  project: ProjectInfo,
  options: CliOptions,
): Promise<AuditResult> {
  if (options.benchmark !== true) return result;
  if (result.isPullRequestMode) {
    console.log(chalk.gray('Peer benchmark skipped: PR mode scores only cover the diff.'));
    return result;
  }
  const serverUrl = firstNonBlank(options.benchmarkUrl, process.env['BENCHMARK_URL']);
  if (serverUrl === undefined) {
    console.warn(chalk.yellow('Peer benchmark skipped: set --benchmark-url or BENCHMARK_URL.'));
    return result;
  }

  const { runPeerBenchmark } = await import('../utils/benchmarkClient');
  const token = firstNonBlank(process.env['BENCHMARK_TOKEN']);
  try {
    const benchmark = await runPeerBenchmark(result, project.path, {
      serverUrl,
      salt: process.env['BENCHMARK_SALT'] ?? '',
      ...(token === undefined ? {} : { token }),
    });
    if (benchmark === undefined) {
      console.log(
        chalk.gray('Peer benchmark: not enough peer projects yet to report percentiles.'),
      );
      return result;
    }
    console.log(
      chalk.cyan(
        `📊 Peer benchmark: ${
          benchmark.overallPercentile === undefined
            ? 'per-aspect percentiles only'
            : `${benchmark.overallPercentile.toString()}th percentile overall`
        } (cohort ${benchmark.cohort}, ${benchmark.cohortSize.toString()} projects)`,
      ),
    );
    return { ...result, benchmark };
  } catch (error) {
    console.warn(chalk.yellow('Warning: Peer benchmark failed:'), error);
    return result;
  }
}

/**
 * Writes a shareable SVG scorecard (overall score, letter grade, improvement
 * streak, and unlocked achievements) when `--scorecard-output` is set, and logs
 * the awarded streak and achievements to the console. The streak is derived from
 * the score history recorded by earlier (non-PR) audits in the same reports
 * directory; in PR mode it reflects that main-branch history when present.
 */
async function writeScorecardFile(
  result: AuditResult,
  project: ProjectInfo,
  totalProjects: number,
  options: CliOptions,
): Promise<void> {
  if (options.scorecardOutput === undefined) return;

  const fs = await import('node:fs/promises');
  const { loadHistory } = await import('../core/ScoreHistory');
  const { summarizeAchievements } = await import('../core/Achievements');
  const { scorecardReporter } = await import('../reporters/ScorecardReporter');

  const history = await loadHistory(getReportsDirectory(project));
  const entries = history.entries;
  // `writeScorecardFile` runs before this audit is appended to the history, but
  // guard against ordering changes: drop a trailing entry that is this same run.
  const previousEntries =
    entries.length > 0 && entries.at(-1)?.timestamp === result.timestamp
      ? entries.slice(0, -1)
      : entries;
  const summary = summarizeAchievements(result, previousEntries);

  const scorecardPath = getProjectSuffixedOutputPath(
    options.scorecardOutput,
    project,
    totalProjects,
  );

  try {
    await fs.writeFile(scorecardPath, scorecardReporter.generateScorecard(result, summary));
    console.log(chalk.green(`Scorecard SVG written to: ${scorecardPath}`));
  } catch (error) {
    console.error(chalk.red(`Failed to write scorecard SVG to ${scorecardPath}:`), error);
    return;
  }

  if (summary.improvementStreak > 0) {
    console.log(
      chalk.cyan(
        `🔥 Improvement streak: ${summary.improvementStreak.toString()} consecutive ${
          summary.improvementStreak === 1 ? 'audit' : 'audits'
        }`,
      ),
    );
  }
  if (summary.achievements.length > 0) {
    console.log(
      chalk.cyan(
        `Achievements: ${summary.achievements
          .map((achievement) => `${achievement.icon} ${achievement.label}`)
          .join(', ')}`,
      ),
    );
  }
}

/**
 * Posts the audit summary to Slack and/or Microsoft Teams incoming webhooks, when
 * configured via `--slack-webhook`/`SLACK_WEBHOOK_URL` or
 * `--teams-webhook`/`TEAMS_WEBHOOK_URL`. Runs regardless of `--report` format so it
 * fires alongside file-based reports and PR-posting modes alike. Failures are logged
 * but never abort the audit.
 */
async function sendWebhookNotifications(result: AuditResult, options: CliOptions): Promise<void> {
  // Falsy check (not `!== undefined`): the GitHub Action always sets
  // SLACK_WEBHOOK_URL/TEAMS_WEBHOOK_URL from their inputs, which GitHub Actions
  // resolves to an empty string (not unset) when the caller left the input blank.
  const slackWebhookUrl = options.slackWebhook || process.env['SLACK_WEBHOOK_URL'] || undefined;
  const teamsWebhookUrl = options.teamsWebhook || process.env['TEAMS_WEBHOOK_URL'] || undefined;
  if (slackWebhookUrl === undefined && teamsWebhookUrl === undefined) return;

  const reportUrl = options.pullRequestUrl;

  if (slackWebhookUrl !== undefined) {
    try {
      const { slackNotifier } = await import('../reporters/SlackNotifier');
      await slackNotifier.sendNotification(slackWebhookUrl, result, reportUrl);
      console.log(chalk.green('Slack notification sent.'));
    } catch (error) {
      console.error(chalk.red('Failed to send Slack notification:'), error);
    }
  }

  if (teamsWebhookUrl !== undefined) {
    try {
      const { teamsNotifier } = await import('../reporters/TeamsNotifier');
      await teamsNotifier.sendNotification(teamsWebhookUrl, result, reportUrl);
      console.log(chalk.green('Teams notification sent.'));
    } catch (error) {
      console.error(chalk.red('Failed to send Teams notification:'), error);
    }
  }
}

async function postToGitHub(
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
        printDryRunPlan(poster.renderPlan(issuesToPost, fixes, fingerprints));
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

async function selectAndPostAzureIssues(
  result: AuditResult,
  token: string,
  pullRequestNumber: string,
  projectPath: string,
  aiService: AiService | undefined,
  options: CliOptions,
): Promise<void> {
  const { azureDevOpsPrReporter } = await import('../reporters/AzureDevOpsPrReporter');

  console.log(chalk.cyan('Preparing Azure DevOps PR diff context...'));
  const poster = await azureDevOpsPrReporter.createInlinePoster(
    token,
    pullRequestNumber,
    projectPath,
  );

  const allIssues = result.aspects.flatMap((aspect) => [...aspect.issues]);
  if (allIssues.length === 0) {
    console.log(chalk.green('No issues found — nothing to post.'));
    return;
  }
  const fingerprints = computeFingerprintsByIssue(result);

  if (isNonInteractiveModeEnabled) {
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
      printDryRunPlan(poster.renderPlan(allIssues, ciFixes, fingerprints));
      return;
    }
    logBatchResult(await poster.postBatch(allIssues, ciFixes, fingerprints));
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
      message: 'Select issues to post as Azure DevOps PR comments:',
      choices,
      pageSize: 20,
    },
  ])) as { selectedIssues: ReadonlyArray<AuditIssue> };

  if (selectedIssues.length === 0) {
    console.log(chalk.yellow('No issues selected to post.'));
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
    printDryRunPlan(poster.renderPlan(selectedIssues, fixes, fingerprints));
    return;
  }

  logBatchResult(await poster.postBatch(selectedIssues, fixes, fingerprints));
}

async function postToAzureDevOps(
  result: AuditResult,
  project: ProjectInfo,
  options: CliOptions,
  aiService: AiService | undefined,
): Promise<void> {
  const isInlineMode =
    options.report === 'azure-inline-all' || options.report === 'azure-inline-select';

  if (!isInlineMode) return;
  if (!options.pullRequestNumber) return;

  if (!options.azureToken) {
    const { resolveAzureDevOpsToken } = await import('../utils/azureDevopsApi');
    const resolvedToken = resolveAzureDevOpsToken();
    if (resolvedToken !== undefined) {
      options.azureToken = resolvedToken;
    }
  }

  if (!options.azureToken) {
    console.error(
      chalk.red(
        'Cannot post PR comments: no Azure DevOps token available. ' +
          'Set AZURE_DEVOPS_TOKEN, AZURE_DEVOPS_EXT_PAT, SYSTEM_ACCESSTOKEN, pass --azure-token, or run `az login`.',
      ),
    );
    return;
  }

  try {
    if (options.report === 'azure-inline-select') {
      await selectAndPostAzureIssues(
        result,
        options.azureToken,
        options.pullRequestNumber,
        project.path,
        aiService,
        options,
      );
      if (options.dryRun !== true) {
        console.log(
          chalk.green(`Done posting selected inline Azure DevOps PR comments for ${project.name}`),
        );
      }
    } else if (options.report === 'azure-inline-all') {
      const { azureDevOpsPrReporter } = await import('../reporters/AzureDevOpsPrReporter');
      const poster = await azureDevOpsPrReporter.createInlinePoster(
        options.azureToken,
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
        printDryRunPlan(poster.renderPlan(issuesToPost, fixes, fingerprints));
        return;
      }

      const batchResult = await azureDevOpsPrReporter.postInlineComments(
        result,
        options.azureToken,
        options.pullRequestNumber,
        project.path,
        issuesToPost,
        fixes,
        fingerprints,
      );
      logBatchResult(batchResult);
      console.log(
        chalk.green(`Successfully posted inline PR comments to Azure DevOps for ${project.name}`),
      );
    }

    if (options.dryRun !== true) {
      await openPullRequestPage(options, project.path);
    }
  } catch (error) {
    console.error(
      chalk.red(`Failed to post PR comment to Azure DevOps for ${project.name}:`),
      error,
    );
  }
}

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
    return;
  }
  const fingerprints = computeFingerprintsByIssue(result);

  if (isNonInteractiveModeEnabled) {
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
      printDryRunPlan(poster.renderPlan(allIssues, ciFixes, fingerprints));
      return;
    }
    logBatchResult(await poster.postBatch(allIssues, ciFixes, fingerprints));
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
    printDryRunPlan(poster.renderPlan(selectedIssues, fixes, fingerprints));
    return;
  }

  logBatchResult(await poster.postBatch(selectedIssues, fixes, fingerprints));
}

async function postToGitlab(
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
        printDryRunPlan(poster.renderPlan(issuesToPost, fixes, fingerprints));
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

async function selectAndPostBitbucketIssues(
  result: AuditResult,
  token: BitbucketResolvedToken,
  pullRequestNumber: string,
  projectPath: string,
  aiService: AiService | undefined,
  options: CliOptions,
): Promise<void> {
  const { bitbucketPrReporter } = await import('../reporters/BitbucketPrReporter');

  console.log(chalk.cyan('Preparing Bitbucket PR diff context...'));
  const poster = await bitbucketPrReporter.createInlinePoster(
    token,
    pullRequestNumber,
    projectPath,
  );

  const allIssues = result.aspects.flatMap((aspect) => [...aspect.issues]);
  if (allIssues.length === 0) {
    console.log(chalk.green('No issues found — nothing to post.'));
    return;
  }
  const fingerprints = computeFingerprintsByIssue(result);

  if (isNonInteractiveModeEnabled) {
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
      printDryRunPlan(poster.renderPlan(allIssues, ciFixes, fingerprints));
      return;
    }
    logBatchResult(await poster.postBatch(allIssues, ciFixes, fingerprints));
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
      message: 'Select issues to post as Bitbucket PR comments:',
      choices,
      pageSize: 20,
    },
  ])) as { selectedIssues: ReadonlyArray<AuditIssue> };

  if (selectedIssues.length === 0) {
    console.log(chalk.yellow('No issues selected to post.'));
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
    printDryRunPlan(poster.renderPlan(selectedIssues, fixes, fingerprints));
    return;
  }

  logBatchResult(await poster.postBatch(selectedIssues, fixes, fingerprints));
}

async function postToBitbucket(
  result: AuditResult,
  project: ProjectInfo,
  options: CliOptions,
  aiService: AiService | undefined,
): Promise<void> {
  const isInlineMode =
    options.report === 'bitbucket-inline-all' || options.report === 'bitbucket-inline-select';

  if (!isInlineMode) return;
  if (!options.pullRequestNumber) return;

  const { resolveBitbucketToken } = await import('../utils/bitbucketApi');
  const resolvedToken = resolveBitbucketToken(options.bitbucketToken);

  if (!resolvedToken) {
    console.error(
      chalk.red(
        'Cannot post PR comments: no Bitbucket credentials available. ' +
          'Set BITBUCKET_TOKEN, or BITBUCKET_EMAIL + BITBUCKET_API_TOKEN, or pass --bitbucket-token.',
      ),
    );
    return;
  }

  try {
    if (options.report === 'bitbucket-inline-select') {
      await selectAndPostBitbucketIssues(
        result,
        resolvedToken,
        options.pullRequestNumber,
        project.path,
        aiService,
        options,
      );
      if (options.dryRun !== true) {
        console.log(
          chalk.green(`Done posting selected inline Bitbucket PR comments for ${project.name}`),
        );
      }
    } else if (options.report === 'bitbucket-inline-all') {
      const { bitbucketPrReporter } = await import('../reporters/BitbucketPrReporter');
      const poster = await bitbucketPrReporter.createInlinePoster(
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
        printDryRunPlan(poster.renderPlan(issuesToPost, fixes, fingerprints));
        return;
      }

      const batchResult = await bitbucketPrReporter.postInlineComments(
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
        chalk.green(`Successfully posted inline PR comments to Bitbucket for ${project.name}`),
      );
    }

    if (options.dryRun !== true) {
      await openPullRequestPage(options, project.path);
    }
  } catch (error) {
    console.error(chalk.red(`Failed to post PR comment to Bitbucket for ${project.name}:`), error);
  }
}

export async function assertDockerIsRunning(
  filteredAspectIds: ReadonlyArray<AspectId>,
  availableAspects: ReadonlyArray<AspectMetadata>,
): Promise<void> {
  const dockerAspectNames = filteredAspectIds
    .map((id) => availableAspects.find((a) => a.id === id))
    .filter((aspect): aspect is AspectMetadata => aspect?.isDockerRequired === true)
    .map((aspect) => aspect.name);

  if (dockerAspectNames.length > 0) {
    const { isDockerAvailable, isDockerRunning } = await import('../utils/docker');
    const aspectList = dockerAspectNames.join(', ');

    if (!isDockerAvailable()) {
      throw new Error(
        `Docker is required but not installed. The following selected aspects need Docker: ${aspectList}. ` +
          'Please install Docker from https://www.docker.com/get-started, or deselect these aspects.',
      );
    }

    if (!isDockerRunning()) {
      throw new Error(
        `Docker is required but not running. The following selected aspects need Docker: ${aspectList}. ` +
          'Please start Docker and try again, or deselect these aspects.',
      );
    }
  }
}

export function filterAspectsByConfig(
  selectedAspectIds: ReadonlyArray<AspectId>,
  config: AuditConfig,
): ReadonlyArray<AspectId> {
  if (config.aspects === undefined) {
    return selectedAspectIds;
  }

  let filtered = [...selectedAspectIds];

  if (config.aspects.enabled !== undefined && config.aspects.enabled.length > 0) {
    const enabledSet = new Set(config.aspects.enabled);
    filtered = filtered.filter((id) => enabledSet.has(id));
  }

  if (config.aspects.disabled !== undefined && config.aspects.disabled.length > 0) {
    const disabledSet = new Set(config.aspects.disabled);
    filtered = filtered.filter((id) => !disabledSet.has(id));
  }

  return filtered;
}

export async function auditProject(
  project: ProjectInfo,
  allProjects: ReadonlyArray<ProjectInfo>,
  selectedAspectIds: ReadonlyArray<AspectId>,
  availableAspects: ReadonlyArray<AspectMetadata>,
  aiService: AiService | undefined,
  rootDirectory: string,
  options: CliOptions,
): Promise<void> {
  const { reportGenerator } = await import('../core/ReportGenerator');
  const { htmlReporter } = await import('../reporters/HtmlReporter');
  const { jsonReporter } = await import('../reporters/JsonReporter');
  const { promptReporter } = await import('../reporters/PromptReporter');
  const { sarifReporter } = await import('../reporters/SarifReporter');
  const { pdfReporter } = await import('../reporters/PdfReporter');
  const { AuditRunner } = await import('../core/AuditRunner');
  const { addProjectToHistory } = await import('../utils/projectHistory');

  console.log(
    chalk.magenta.bold(
      `\n\n>>> Auditing Project: ${project.name} (${project.isRoot ? 'Root' : 'Sub-project'})`,
    ),
  );

  const rawConfig = await loadConfig(project.path);
  const config = applyDiffAwareToConfig(rawConfig, options, Boolean(options.pullRequestBase));

  const configIgnorePatterns = config.ignore ?? [];
  const files = await collectProjectFiles(project, allProjects, configIgnorePatterns);
  const { context } = await buildAuditContext(
    project,
    allProjects,
    [...files],
    aiService,
    rootDirectory,
    options,
  );

  // `--update-bundle-baseline` reaches the bundle-budget aspect through the config it reads.
  context.config =
    options.updateBundleBaseline === true
      ? { ...config, bundleBudget: { ...config.bundleBudget, shouldUpdateBaseline: true } }
      : config;

  const filteredAspectIds = filterAspectsByConfig(selectedAspectIds, config);

  await assertDockerIsRunning(filteredAspectIds, availableAspects);

  const runner = new AuditRunner();
  for (const id of filteredAspectIds) {
    const aspect = availableAspects.find((a) => a.id === id);
    if (aspect) {
      runner.registerAspect(aspect.create(), aspect.category);
    }
  }

  const isCacheEnabled = options.cache !== false && config.cache?.enabled !== false;
  const resultCache = isCacheEnabled
    ? await ResultCache.load(
        resolveCacheFilePath(project.path, options.cachePath ?? config.cache?.path),
      )
    : undefined;

  const initialResult = await runner.run(
    context,
    resultCache === undefined ? undefined : { cache: resultCache },
  );
  await resultCache?.save();
  const baseResult = { ...initialResult, projectName: project.name };

  const baselinePath = options.baseline ?? config.baseline?.path;

  if (options.updateBaseline === true) {
    const { writeBaseline } = await import('../core/Baseline');
    const isMultiProjectRun = allProjects.length > 1;
    if (isMultiProjectRun && baselinePath !== undefined && path.isAbsolute(baselinePath)) {
      console.warn(
        chalk.yellow(
          `Warning: An absolute baseline path is shared across all ${allProjects.length.toString()} projects, so each project's baseline overwrites the previous one. Use a relative path (resolved per project) to keep separate baselines.`,
        ),
      );
    }
    const { filePath, count } = await writeBaseline(project.path, baseResult, baselinePath);
    console.log(
      chalk.green(
        `Baseline written to ${filePath} (${count.toString()} issue${count === 1 ? '' : 's'} recorded).`,
      ),
    );
    return;
  }

  let result = baseResult;

  const { loadBaselineFingerprints, applyBaselineSuppression } = await import('../core/Baseline');
  const baselinedFingerprints = await loadBaselineFingerprints(project.path, baselinePath);
  if (baselinedFingerprints !== undefined && baselinedFingerprints.size > 0) {
    const suppression = applyBaselineSuppression(result, baselinedFingerprints);
    result = suppression.result;
    if (suppression.suppressedCount > 0) {
      console.log(
        chalk.gray(`Suppressed by baseline: ${suppression.suppressedCount.toString()} issue(s)`),
      );
    }
  }

  const falsePositivesPath = options.falsePositives ?? config.falsePositives?.path;
  if (result.isPullRequestMode && options.pullRequestNumber !== undefined) {
    await ingestFalsePositiveMarksFromPr(project, options, falsePositivesPath);
  }
  const { loadFalsePositives, applyFalsePositiveSuppression } =
    await import('../core/FalsePositives');
  const falsePositiveEntries = await loadFalsePositives(project.path, falsePositivesPath);
  if (falsePositiveEntries !== undefined && falsePositiveEntries.length > 0) {
    const suppression = applyFalsePositiveSuppression(result, falsePositiveEntries);
    result = suppression.result;
    if (suppression.suppressedCount > 0) {
      console.log(
        chalk.gray(
          `Suppressed by false-positive marks: ${suppression.suppressedCount.toString()} issue(s)`,
        ),
      );
    }
  }

  const minConfidence = resolveMinConfidence(options, config);
  if (minConfidence !== undefined) {
    const { filterResultsByConfidence } = await import('../utils/confidenceFilter');
    const filtered = filterResultsByConfidence(result, minConfidence);
    result = filtered.result;
    if (filtered.suppressedCount > 0) {
      console.log(
        chalk.gray(
          `Suppressed by confidence gate (< ${minConfidence}): ${filtered.suppressedCount.toString()} issue(s)`,
        ),
      );
    }
  }

  if (options.levelFilter && options.levelFilter.length > 0) {
    result = filterResultsByLevel(result, options.levelFilter);
  }

  // Enrich issues with surrounding code context for HTML reports and GitHub PR comments
  const isGitHubPostingMode =
    options.report === 'github-inline-all' || options.report === 'github-inline-select';
  if (options.report === 'html' || isGitHubPostingMode) {
    const { enrichResultWithCodeContext } = await import('../utils/codeContextEnricher');
    result = await enrichResultWithCodeContext(result, (filePath) => context.readFile(filePath));
  }

  console.log(chalk.green(`\nAudit Complete for ${project.name}!`));
  console.log(chalk.bold(`Overall Score: ${result.overallScore.toString()}/100`));

  const aspectCategoryMap = new Map<AspectId, AuditCategory>();
  for (const aspect of availableAspects) {
    aspectCategoryMap.set(aspect.id, aspect.category);
  }

  // Baseline suppression, the confidence gate, and level filtering all ran
  // after AuditRunner computed qualityDebt, so it must be recomputed here to
  // reflect only the issues the user still sees — otherwise the budget gate
  // could fail on debt from an issue simultaneously reported as suppressed.
  if (result.qualityDebt !== undefined) {
    result = { ...result, qualityDebt: computeQualityDebt(result.aspects, aspectCategoryMap) };
  }

  // Tech-debt-in-time/money: whole-codebase remediation estimate. Only meaningful
  // outside PR mode, where the results describe the full codebase rather than one diff.
  if (!result.isPullRequestMode) {
    result = {
      ...result,
      techDebt: estimateTechDebt(
        result.aspects,
        aspectCategoryMap,
        resolveTechDebtOptions(config, options),
      ),
    };
  }

  const budgetOverruns = findBudgetOverruns(result, config);

  applyFailUnderThreshold(result, options);
  applyBudgetGate(budgetOverruns);
  await setPullRequestCommitStatus(result, project, allProjects.length, options, budgetOverruns);
  await writeBadgeFile(result, project, allProjects.length, options);
  await writeScorecardFile(result, project, allProjects.length, options);
  result = await applyPeerBenchmark(result, project, options);
  await sendWebhookNotifications(result, options);

  // Score history: record and compare with previous run (skip in PR mode)
  let scoreComparison: ScoreComparison | undefined;
  if (options.history !== false && !result.isPullRequestMode) {
    try {
      const { recordAndCompare } = await import('../core/ScoreHistory');
      const historyDirectory = getReportsDirectory(project);
      scoreComparison = await recordAndCompare(historyDirectory, result);
      if (scoreComparison !== undefined) {
        const sign = (scoreComparison.overallDelta ?? 0) > 0 ? '+' : '';
        console.log(
          chalk.cyan(
            `Score trend: ${sign}${(scoreComparison.overallDelta ?? 0).toString()} points since last audit`,
          ),
        );
        if (scoreComparison.isRegression) {
          console.log(
            chalk.red(
              `⚠️ Regression warning: Overall score dropped by ${Math.abs(scoreComparison.overallDelta ?? 0).toString()} points`,
            ),
          );
        }
      }
    } catch (error) {
      console.warn(chalk.yellow('Warning: Failed to record score history:'), error);
    }
  }

  logTechDebtSummary(result.techDebt, scoreComparison);

  const isGitHubInlineMode =
    options.report === 'github-inline-all' || options.report === 'github-inline-select';

  if (isGitHubInlineMode) {
    await postToGitHub(result, project, options, aiService);
    return;
  }

  const isAzureInlineMode =
    options.report === 'azure-inline-all' || options.report === 'azure-inline-select';

  if (isAzureInlineMode) {
    await postToAzureDevOps(result, project, options, aiService);
    return;
  }

  const isGitlabInlineMode =
    options.report === 'gitlab-inline-all' || options.report === 'gitlab-inline-select';

  if (isGitlabInlineMode) {
    await postToGitlab(result, project, options, aiService);
    return;
  }

  const isBitbucketInlineMode =
    options.report === 'bitbucket-inline-all' || options.report === 'bitbucket-inline-select';

  if (isBitbucketInlineMode) {
    await postToBitbucket(result, project, options, aiService);
    return;
  }

  const { content: reportContent, extension } = await generateReport(
    result,
    options.report,
    {
      htmlReporter,
      jsonReporter,
      promptReporter,
      reportGenerator,
      sarifReporter,
      pdfReporter,
    },
    config,
    aspectCategoryMap,
    scoreComparison,
    project.path,
    options.issuesOnly ?? false,
  );

  const outputFilename = getOutputFilename(options.output, project, allProjects.length, extension);
  const reportsDirectory = getReportsDirectory(project);

  const outputPath = await writeReportToFile(
    reportsDirectory,
    outputFilename,
    reportContent,
    project,
    addProjectToHistory,
    options,
  );

  if (outputPath && (await shouldRunAiReview(true, aiService, options)) && aiService) {
    try {
      await runAiReview(result, aiService, outputPath);
    } catch (error) {
      console.error(chalk.red('Failed to run AI report review:'), error);
    }
  }

  if (outputPath && (await shouldRunFixSuggestions(aiService, options)) && aiService) {
    try {
      await runFixSuggestions(result, aiService, project.path, outputPath, options, config);
    } catch (error) {
      console.error(chalk.red('Failed to generate fix suggestions:'), error);
    }
  }

  if (outputPath && (await shouldRunStakeholderSummary(aiService, options)) && aiService) {
    try {
      await runStakeholderSummary(result, aiService, outputPath);
    } catch (error) {
      console.error(chalk.red('Failed to generate stakeholder summary:'), error);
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

async function selectAiModel(aiService: AiService): Promise<void> {
  if (isNonInteractiveModeEnabled) return;
  try {
    const availableModels = await aiService.getAvailableModels();
    if (availableModels.length === 0) return;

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
  } catch (error) {
    console.warn(
      chalk.yellow(
        // eslint-disable-next-line @typescript-eslint/restrict-template-expressions
        `Warning: Failed to fetch available AI models. Using default. (${error})`,
      ),
    );
  }
}

async function selectAiEffort(aiService: AiService): Promise<void> {
  if (isNonInteractiveModeEnabled) return;

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { selectedEffort } = (await inquirer.prompt([
    {
      type: 'list',
      name: 'selectedEffort',
      message: 'Select AI effort (reasoning depth and response length):',
      choices: aiEffortLevels,
      default: defaultEffort,
    },
  ])) as { selectedEffort: AiEffort };

  aiService.setEffort(selectedEffort);
  console.log(chalk.blue(`AI effort set to: ${selectedEffort}`));
}

function countConfiguredCloudProviders(options: CliOptions): number {
  let count = 0;
  if (options.anthropicKey ?? process.env['ANTHROPIC_API_KEY']) {
    count += 1;
  }
  if (options.openaiKey ?? process.env['OPENAI_API_KEY']) {
    count += 1;
  }
  if (options.grokKey ?? process.env['XAI_API_KEY']) {
    count += 1;
  }
  if (resolveGeminiApiKeyFromOptions(options)) {
    count += 1;
  }
  if (resolveAzureOpenAiCredentials(options)) {
    count += 1;
  }
  if (resolveOpenAiCompatibleCredentials(options)) {
    count += 1;
  }
  return count;
}

function inferDefaultCloudProvider(options: CliOptions): string | undefined {
  if (options.anthropicKey ?? process.env['ANTHROPIC_API_KEY']) {
    return 'anthropic';
  }
  if (options.openaiKey ?? process.env['OPENAI_API_KEY']) {
    return 'openai';
  }
  if (options.grokKey ?? process.env['XAI_API_KEY']) {
    return 'grok';
  }
  if (resolveGeminiApiKeyFromOptions(options)) {
    return 'gemini';
  }
  if (resolveAzureOpenAiCredentials(options)) {
    return 'azure-openai';
  }
  if (resolveOpenAiCompatibleCredentials(options)) {
    return 'openai-compatible';
  }
  return undefined;
}

export async function selectAiProvider(options: CliOptions): Promise<AiService | undefined> {
  const hasCloudKey = hasAnyCloudAiCredentials(options);

  let selectedProvider = options.provider ?? process.env['AI_PROVIDER'];

  if (!selectedProvider && !hasCloudKey) {
    // No explicit provider and no cloud key: fall back to a local Ollama server if one
    // is reachable, before giving up on AI entirely.
    if (await isOllamaAvailable()) {
      selectedProvider = 'ollama';
      console.log(chalk.blue('No cloud AI API key found — detected a local Ollama server.'));
    } else {
      console.warn(
        chalk.yellow(
          'Warning: No AI API Key provided, and no local Ollama server detected. AI-powered aspects will be skipped.',
        ),
      );
      console.warn(
        chalk.yellow(
          'Set a cloud AI key, start Ollama (`ollama serve`), or pass --provider ollama.',
        ),
      );
      return undefined;
    }
  }

  if (!selectedProvider && isNonInteractiveModeEnabled) {
    selectedProvider = inferDefaultCloudProvider(options);
  }

  if (!selectedProvider) {
    const cloudKeyCount = countConfiguredCloudProviders(options);
    if (cloudKeyCount >= 2) {
      const ollamaAvailable = await isOllamaAvailable();
      const providerChoices: Array<{ name: string; value: string }> = [];
      if (options.anthropicKey ?? process.env['ANTHROPIC_API_KEY']) {
        providerChoices.push({ name: 'Anthropic (Claude)', value: 'anthropic' });
      }
      if (options.openaiKey ?? process.env['OPENAI_API_KEY']) {
        providerChoices.push({ name: 'OpenAI (GPT)', value: 'openai' });
      }
      if (options.grokKey ?? process.env['XAI_API_KEY']) {
        providerChoices.push({ name: 'xAI (Grok)', value: 'grok' });
      }
      if (resolveGeminiApiKeyFromOptions(options)) {
        providerChoices.push({ name: 'Google (Gemini)', value: 'gemini' });
      }
      if (resolveAzureOpenAiCredentials(options)) {
        providerChoices.push({ name: 'Azure OpenAI', value: 'azure-openai' });
      }
      if (resolveOpenAiCompatibleCredentials(options)) {
        providerChoices.push({
          name: 'OpenAI-compatible (custom endpoint)',
          value: 'openai-compatible',
        });
      }
      if (ollamaAvailable) {
        providerChoices.push({ name: 'Ollama (local)', value: 'ollama' });
      }
      const inquirerModule = await import('inquirer');
      const inquirer = inquirerModule.default;
      const { provider } = (await inquirer.prompt([
        {
          type: 'list',
          name: 'provider',
          message: 'Select AI Provider:',
          choices: providerChoices,
          default: providerChoices[0]?.value ?? 'anthropic',
        },
      ])) as { provider: string };
      selectedProvider = provider;
    } else {
      selectedProvider = inferDefaultCloudProvider(options);
    }
  }

  const aiService = selectedProvider
    ? buildAiServiceForProvider(selectedProvider, options)
    : undefined;

  if (!aiService) {
    console.warn(chalk.yellow('Warning: Could not initialize AI service despite having keys.'));
    return undefined;
  }

  console.log(chalk.blue(`Using AI Provider: ${selectedProvider}`));
  await selectAiModel(aiService);
  await selectAiEffort(aiService);
  return aiService;
}
