import chalk from 'chalk';
import fastGlob from 'fast-glob';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

import { isNonInteractiveMode, type PackageJson, type ProjectInfo } from '../cli/options';

export interface NxProjectJson {
  readonly name?: string;
}

export interface NxWorkspaceJson {
  readonly projects?: Readonly<Record<string, string | NxProjectJson>>;
}

export interface PnpmWorkspaceYaml {
  readonly packages?: ReadonlyArray<string>;
}

export interface LernaJson {
  readonly packages?: ReadonlyArray<string>;
}

export async function readJsonFile<T>(filePath: string): Promise<T | undefined> {
  const fs = await import('node:fs/promises');
  try {
    const content = await fs.readFile(filePath);
    return JSON.parse(content.toString('utf8')) as T;
  } catch {
    return undefined;
  }
}

export async function readYamlFile<T>(filePath: string): Promise<T | undefined> {
  const fs = await import('node:fs/promises');
  try {
    const content = await fs.readFile(filePath, 'utf8');
    return parseYaml(content) as T;
  } catch {
    return undefined;
  }
}

export async function fileExists(filePath: string): Promise<boolean> {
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

export async function resolveWorkspacePatterns(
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

export async function resolveNxProjects(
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

export function filterProjectsByNames(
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

  if (isNonInteractiveMode()) {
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
