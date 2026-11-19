import chalk from 'chalk';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { installHook } from '../bin/precommitAudit';
import { getAvailableAspects } from '../config/aspects';
import { getProfileDefaults } from '../config/profiles';
import { loadConfig } from '../core/ConfigLoader';
import {
  type ProjectProfile,
  detectProjectProfile,
  formatProfileSummary,
} from '../core/ProjectProfileDetector';
import { type AuditConfig, type AuditProfile } from '../types';
import { type LockfileType, lockfileCandidates } from '../utils/lockfiles';
import { toolVersion } from '../version';

const execFileAsync = promisify(execFile);

export const ciPlatforms = ['github', 'gitlab', 'bitbucket', 'azure', 'none'] as const;
export type CiPlatform = (typeof ciPlatforms)[number];

export const auditProfiles: ReadonlyArray<AuditProfile> = [
  'prototype',
  'startup',
  'production',
  'enterprise',
];

export const configFileName = '.techauditrc.json';

/** Command each generated CI job runs: a full non-interactive audit gated on the score. */
const auditCommand = 'npx tech-audit --ci';

const fallbackFailUnder = 50;

export interface InitAnswers {
  readonly profile: AuditProfile;
  readonly failUnder: number;
  readonly ciPlatform: CiPlatform;
  readonly shouldInstallHook: boolean;
}

export interface InitOptions {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --yes flag
  readonly yes?: boolean;
  readonly profile?: string;
  readonly ciPlatform?: string;
  readonly failUnder?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --hook/--no-hook flag
  readonly hook?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --force flag
  readonly force?: boolean;
}

export interface GeneratedFile {
  readonly path: string;
  readonly content: string;
  /** Setup the file cannot do itself and the user still has to perform. */
  readonly setupNote?: string;
}

/**
 * `skipped-nested-project`: the GitHub Action audits the whole repository, so no
 * workflow is generated for a project below the repository root.
 */
export type FileOutcome = 'written' | 'skipped-existing' | 'skipped-nested-project';

/** Where and how the generated CI job runs, relative to the repository root. */
export interface CiJob {
  readonly failUnder: number;
  /** Project directory relative to the repository root (`.` for the root itself). */
  readonly projectPath: string;
  /** Shell command that installs the project's dependencies before the audit. */
  readonly installCommand: string;
}

export interface InitFileResult {
  readonly path: string;
  readonly outcome: FileOutcome;
  readonly setupNote?: string;
}

export interface InitResult {
  readonly files: ReadonlyArray<InitFileResult>;
  readonly isHookInstalled: boolean;
  readonly config: AuditConfig;
}

/**
 * Proposes an audit profile from what the project already has in place: a
 * project with tests, CI and TypeScript is held to production standards, one
 * with tests or CI to startup standards, anything else is treated as a
 * prototype. `enterprise` is never proposed automatically; it is an opt-in.
 */
export function suggestAuditProfile(profile: ProjectProfile): AuditProfile {
  if (profile.hasTestingSetup && profile.hasCiPipeline && profile.hasTypeScript) {
    return 'production';
  }
  if (profile.hasTestingSetup || profile.hasCiPipeline) return 'startup';
  return 'prototype';
}

/** The profile's overall threshold, used as the default `--fail-under` gate in CI. */
export function defaultFailUnder(profile: AuditProfile): number {
  return getProfileDefaults(profile).thresholds?.overall ?? fallbackFailUnder;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

const ciMarkers: ReadonlyArray<readonly [CiPlatform, string]> = [
  ['github', '.github'],
  ['gitlab', '.gitlab-ci.yml'],
  ['bitbucket', 'bitbucket-pipelines.yml'],
  ['azure', 'azure-pipelines.yml'],
];

/** Picks the CI platform the project already uses, defaulting to GitHub Actions. */
export async function detectCiPlatform(projectRoot: string): Promise<CiPlatform> {
  for (const [platform, marker] of ciMarkers) {
    if (await pathExists(path.join(projectRoot, marker))) return platform;
  }
  return 'github';
}

export function buildInitConfig(profile: AuditProfile): AuditConfig {
  return { profile };
}

const githubWorkflowPath = '.github/workflows/tech-audit.yml';

// The action reviews the PR in a fresh clone and skips the aspects that need
// installed dependencies itself, so it needs no install step.
function githubWorkflow({ failUnder }: CiJob): GeneratedFile {
  return {
    path: githubWorkflowPath,
    content: `name: Tech Audit

on:
  pull_request:

jobs:
  audit:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      statuses: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: ThijsTyZ/tech-audit-tool@v${toolVersion}
        with:
          pr-url: \${{ github.event.pull_request.html_url }}
          fail-under: '${failUnder.toString()}'
          # Optional: enables AI-powered aspects. Without it they are skipped.
          anthropic-api-key: \${{ secrets.ANTHROPIC_API_KEY }}
`,
  };
}

/** Ids of the aspects that run their tooling in Docker containers. */
function dockerAspectIds(): ReadonlyArray<string> {
  return getAvailableAspects()
    .filter((aspect) => aspect.isDockerRequired === true)
    .map((aspect) => aspect.id);
}

const quotedSingleQuote = String.raw`'\''`;

/** Quotes `value` as a single POSIX shell word when it is not plainly safe. */
export function shellQuote(value: string): string {
  return /^[\w./@-]+$/.test(value) ? value : `'${value.replaceAll("'", quotedSingleQuote)}'`;
}

/**
 * Renders a command as a YAML scalar: plain when that cannot be misread,
 * otherwise double-quoted (a JSON string is a valid YAML double-quoted scalar).
 */
function yamlScalar(command: string): string {
  return /^[\w(][\w ./()&@=-]*$/.test(command) ? command : JSON.stringify(command);
}

function auditStep({ failUnder, projectPath }: CiJob): string {
  return yamlScalar(
    `${auditCommand} --fail-under ${failUnder.toString()} ${shellQuote(projectPath)}`,
  );
}

function installStep({ installCommand }: CiJob): string {
  return yamlScalar(installCommand);
}

function gitlabPipeline(job: CiJob): GeneratedFile {
  return {
    path: '.gitlab-ci.yml',
    content: `tech-audit:
  image: node:22
  variables:
    # Docker-in-Docker cannot bind-mount the job's checkout, so the Docker-based aspects are skipped.
    DISABLED_ASPECTS: ${dockerAspectIds().join(',')}
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  script:
    - ${installStep(job)}
    - ${auditStep(job)}
  # Optional: set ANTHROPIC_API_KEY as a masked CI/CD variable to enable AI-powered aspects.
`,
  };
}

function bitbucketPipeline(job: CiJob): GeneratedFile {
  return {
    path: 'bitbucket-pipelines.yml',
    content: `image: node:22

pipelines:
  pull-requests:
    '**':
      - step:
          name: Tech Audit
          # The Docker-based aspects need the Docker service.
          services:
            - docker
          script:
            - ${installStep(job)}
            - ${auditStep(job)}
# Optional: set ANTHROPIC_API_KEY as a secured repository variable to enable AI-powered aspects.
`,
  };
}

function azurePipeline(job: CiJob): GeneratedFile {
  return {
    path: 'azure-pipelines.yml',
    content: `# The pr trigger only applies to GitHub and Bitbucket hosted repositories. For Azure Repos,
# add a build validation branch policy that runs this pipeline on pull requests.
trigger: none

pr:
  branches:
    include:
      - '*'

pool:
  vmImage: ubuntu-latest

steps:
  - task: NodeTool@0
    inputs:
      versionSpec: '22.x'
  - script: ${installStep(job)}
    displayName: Install dependencies
  - script: ${auditStep(job)}
    displayName: Tech Audit
    # Optional: define a secret ANTHROPIC_API_KEY pipeline variable and uncomment to enable
    # AI-powered aspects (secret variables must be mapped explicitly).
    # env:
    #   ANTHROPIC_API_KEY: $(ANTHROPIC_API_KEY)
`,
    setupNote:
      'Azure Repos ignores the YAML pr trigger: add a build validation branch policy ' +
      '(Project settings → Repositories → Policies → Branch policies → Build validation) ' +
      'that runs this pipeline, so pull requests are gated.',
  };
}

const ciGenerators: Readonly<Record<Exclude<CiPlatform, 'none'>, (job: CiJob) => GeneratedFile>> = {
  github: githubWorkflow,
  gitlab: gitlabPipeline,
  bitbucket: bitbucketPipeline,
  azure: azurePipeline,
};

/**
 * Renders the CI configuration (its path relative to the repository root) that
 * runs the audit on pull/merge requests for the given platform, gated on
 * `job.failUnder`. Returns `undefined` for `none`.
 */
export function generateCiConfig(platform: CiPlatform, job: CiJob): GeneratedFile | undefined {
  return platform === 'none' ? undefined : ciGenerators[platform](job);
}

const installCommands: Readonly<Record<LockfileType, string>> = {
  npm: 'npm ci',
  yarn: 'corepack enable && yarn install --frozen-lockfile',
  pnpm: 'corepack enable && pnpm install --frozen-lockfile',
};

async function findLockfileType(directory: string): Promise<LockfileType | undefined> {
  for (const candidate of lockfileCandidates) {
    if (await pathExists(path.join(directory, candidate.fileName))) return candidate.type;
  }
  return undefined;
}

function toPosixRelative(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join('/') || '.';
}

/**
 * The command that installs the dependencies the audit's tooling-based aspects
 * (licenses, vulnerabilities, ...) need, using the package manager of the
 * project's lockfile or, in a workspace, the repository root's lockfile.
 */
export async function resolveInstallCommand(
  projectRoot: string,
  repositoryRoot: string,
): Promise<string> {
  const candidates = projectRoot === repositoryRoot ? [projectRoot] : [projectRoot, repositoryRoot];
  for (const directory of candidates) {
    const lockfileType = await findLockfileType(directory);
    if (lockfileType === undefined) continue;
    const relativeDirectory = toPosixRelative(repositoryRoot, directory);
    const command = installCommands[lockfileType];
    return relativeDirectory === '.'
      ? command
      : `(cd ${shellQuote(relativeDirectory)} && ${command})`;
  }
  const relativeProject = toPosixRelative(repositoryRoot, projectRoot);
  return relativeProject === '.'
    ? 'npm install'
    : `(cd ${shellQuote(relativeProject)} && npm install)`;
}

/**
 * The git repository root containing `projectRoot` (symlinks resolved), or
 * `undefined` outside a git checkout. CI files must live there for the CI
 * platform to discover them.
 */
export async function resolveRepositoryRoot(projectRoot: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
      cwd: projectRoot,
    });
    const repositoryRoot = stdout.trim();
    return repositoryRoot === '' ? undefined : await fs.realpath(repositoryRoot);
  } catch {
    return undefined;
  }
}

function parseProfile(value: string): AuditProfile {
  const profile = auditProfiles.find((candidate) => candidate === value);
  if (profile === undefined) {
    throw new Error(`Unknown profile "${value}". Use one of: ${auditProfiles.join(', ')}.`);
  }
  return profile;
}

function parseCiPlatform(value: string): CiPlatform {
  const platform = ciPlatforms.find((candidate) => candidate === value);
  if (platform === undefined) {
    throw new Error(`Unknown CI platform "${value}". Use one of: ${ciPlatforms.join(', ')}.`);
  }
  return platform;
}

function parseFailUnder(value: string): number {
  const score = Number(value);
  if (!Number.isInteger(score) || score < 0 || score > 100) {
    throw new Error(`--fail-under must be an integer between 0 and 100, got "${value}".`);
  }
  return score;
}

export interface DetectedDefaults {
  readonly profile: AuditProfile;
  readonly ciPlatform: CiPlatform;
  /** Effective overall threshold of an existing config that init will keep. */
  readonly failUnder?: number;
}

/**
 * Resolves the answers without prompting: explicit flags win, then the
 * threshold of a kept config, then the detected defaults. Used for `--yes` and
 * as the prompt defaults.
 */
export function resolveDefaultAnswers(
  options: InitOptions,
  detected: DetectedDefaults,
  isGitRepository: boolean,
): InitAnswers {
  const profile = options.profile === undefined ? detected.profile : parseProfile(options.profile);
  return {
    profile,
    failUnder:
      options.failUnder === undefined
        ? (detected.failUnder ?? defaultFailUnder(profile))
        : parseFailUnder(options.failUnder),
    ciPlatform:
      options.ciPlatform === undefined ? detected.ciPlatform : parseCiPlatform(options.ciPlatform),
    shouldInstallHook: options.hook ?? isGitRepository,
  };
}

/**
 * `isFailUnderFixed`: the gate came from `--fail-under` or a kept config, so it
 * does not follow the profile chosen in the prompt.
 */
async function promptAnswers(
  defaults: InitAnswers,
  isFailUnderFixed: boolean,
): Promise<InitAnswers> {
  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;

  const { profile } = (await inquirer.prompt([
    {
      type: 'list',
      name: 'profile',
      message: 'Audit profile (sets score thresholds and category weights):',
      choices: auditProfiles,
      default: defaults.profile,
    },
  ])) as { profile: AuditProfile };

  const { failUnder, ciPlatform, shouldInstallHook } = (await inquirer.prompt([
    {
      type: 'number',
      name: 'failUnder',
      message: 'Fail CI when the overall score is below:',
      default: isFailUnderFixed ? defaults.failUnder : defaultFailUnder(profile),
    },
    {
      type: 'list',
      name: 'ciPlatform',
      message: 'Generate a CI configuration for:',
      choices: ciPlatforms,
      default: defaults.ciPlatform,
    },
    {
      type: 'confirm',
      name: 'shouldInstallHook',
      message: 'Install the pre-commit fast-mode hook (tech-audit-precommit)?',
      default: defaults.shouldInstallHook,
    },
  ])) as { failUnder: number; ciPlatform: CiPlatform; shouldInstallHook: boolean };

  return {
    profile,
    failUnder: parseFailUnder(String(failUnder)),
    ciPlatform,
    shouldInstallHook,
  };
}

async function writeIfAbsent(
  projectRoot: string,
  file: GeneratedFile,
  shouldOverwrite: boolean,
): Promise<FileOutcome> {
  const target = path.join(projectRoot, file.path);
  if (!shouldOverwrite && (await pathExists(target))) return 'skipped-existing';
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, file.content, 'utf8');
  return 'written';
}

/**
 * `loadConfig` only warns and falls back to defaults on unparsable JSON, so the
 * file is parsed here to fail loudly. A valid config without a `profile` (e.g. a
 * kept, hand-written one) is fine.
 */
async function assertConfigParses(projectRoot: string): Promise<void> {
  const content = await fs.readFile(path.join(projectRoot, configFileName));
  try {
    JSON.parse(content.toString());
  } catch (error) {
    throw new Error(
      `${configFileName} could not be loaded back; check it for errors (${(error as Error).message}).`,
    );
  }
}

async function writeCiFile(
  projectRoot: string,
  repositoryRoot: string,
  answers: InitAnswers,
  shouldOverwrite: boolean,
): Promise<InitFileResult | undefined> {
  const projectPath = toPosixRelative(repositoryRoot, projectRoot);
  const ciFile = generateCiConfig(answers.ciPlatform, {
    failUnder: answers.failUnder,
    projectPath,
    installCommand: await resolveInstallCommand(projectRoot, repositoryRoot),
  });
  if (ciFile === undefined) return undefined;

  const displayPath = toPosixRelative(projectRoot, path.join(repositoryRoot, ciFile.path));
  if (answers.ciPlatform === 'github' && projectPath !== '.') {
    return {
      path: displayPath,
      outcome: 'skipped-nested-project',
      setupNote:
        `The GitHub Action audits the whole repository, not ${projectPath}: run ` +
        '`tech-audit init --ci-platform github` from the repository root to add the workflow.',
    };
  }
  return {
    path: displayPath,
    outcome: await writeIfAbsent(repositoryRoot, ciFile, shouldOverwrite),
    ...(ciFile.setupNote === undefined ? {} : { setupNote: ciFile.setupNote }),
  };
}

/**
 * Writes the config (in the project) and CI file (in the repository root, where
 * the CI platform discovers it) for the given answers, never overwriting
 * existing files unless `shouldOverwrite`. Installs the hook when asked and
 * reloads the config through `ConfigLoader` so a broken result fails loudly.
 */
export async function applyInit(
  projectRoot: string,
  answers: InitAnswers,
  shouldOverwrite = false,
): Promise<InitResult> {
  const configFile: GeneratedFile = {
    path: configFileName,
    content: `${JSON.stringify(buildInitConfig(answers.profile), undefined, 2)}\n`,
  };
  const resolvedProjectRoot = await fs.realpath(projectRoot);
  const repositoryRoot = (await resolveRepositoryRoot(projectRoot)) ?? resolvedProjectRoot;

  const files: Array<InitFileResult> = [
    {
      path: configFile.path,
      outcome: await writeIfAbsent(projectRoot, configFile, shouldOverwrite),
    },
  ];
  const ciFile = await writeCiFile(resolvedProjectRoot, repositoryRoot, answers, shouldOverwrite);
  if (ciFile !== undefined) files.push(ciFile);

  if (answers.shouldInstallHook) await installHook(projectRoot);

  await assertConfigParses(projectRoot);
  const config = await loadConfig(projectRoot);
  return { files, isHookInstalled: answers.shouldInstallHook, config };
}

function formatFileOutcome({ path: filePath, outcome }: InitFileResult): string {
  if (outcome === 'written') return chalk.green(`✔ Wrote ${filePath}`);
  if (outcome === 'skipped-existing') {
    return chalk.yellow(`• Kept existing ${filePath} (use --force to overwrite)`);
  }
  return chalk.yellow(`• Did not write ${filePath}`);
}

/**
 * The existing config init will keep (none with `--force`), so the CI gate can
 * default to the policy that stays in effect instead of a new profile's.
 */
async function loadKeptConfig(
  projectRoot: string,
  shouldOverwrite: boolean,
): Promise<AuditConfig | undefined> {
  if (shouldOverwrite || !(await pathExists(path.join(projectRoot, configFileName)))) {
    return undefined;
  }
  await assertConfigParses(projectRoot);
  return loadConfig(projectRoot);
}

/** Entry point of `tech-audit init`. */
export async function runInit(projectRoot: string, options: InitOptions): Promise<InitResult> {
  const projectProfile = await detectProjectProfile(projectRoot);
  console.log(chalk.blue('Detected project setup:'));
  console.log(formatProfileSummary(projectProfile));

  const repositoryRoot = await resolveRepositoryRoot(projectRoot);
  const keptConfig = await loadKeptConfig(projectRoot, options.force === true);
  const keptFailUnder = keptConfig?.thresholds?.overall;
  const defaults = resolveDefaultAnswers(
    options,
    {
      profile: keptConfig?.profile ?? suggestAuditProfile(projectProfile),
      // CI files live in the repository root, also for a nested project.
      ciPlatform: await detectCiPlatform(repositoryRoot ?? projectRoot),
      ...(keptFailUnder === undefined ? {} : { failUnder: keptFailUnder }),
    },
    repositoryRoot !== undefined,
  );
  const answers =
    options.yes === true
      ? defaults
      : await promptAnswers(
          defaults,
          options.failUnder !== undefined || keptFailUnder !== undefined,
        );

  const result = await applyInit(projectRoot, answers, options.force === true);
  for (const file of result.files) {
    console.log(formatFileOutcome(file));
    if (file.outcome !== 'skipped-existing' && file.setupNote !== undefined) {
      console.log(chalk.yellow(`  Next step: ${file.setupNote}`));
    }
  }
  const profile =
    result.config.profile === undefined
      ? 'No profile set in the existing config'
      : `Profile "${result.config.profile}"`;
  const gate = answers.ciPlatform === 'none' ? '' : `, CI gate at ${answers.failUnder.toString()}`;
  console.log(chalk.green(`\nDone. ${profile}${gate}. Run \`tech-audit\` for a first audit.`));
  return result;
}
