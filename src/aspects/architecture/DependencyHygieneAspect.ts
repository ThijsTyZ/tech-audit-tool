import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseYaml } from 'yaml';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { findLineOfJsonKey } from '../../utils/lineFinder';
import {
  findLockfile,
  hasPullRequestDependencyChanges,
  type LockfileInfo,
  type LockfileType,
} from '../../utils/lockfiles';
import { createMissingPackageJsonResult, readPackageJson } from '../../utils/packageDependencies';
import { createProjectCommandEnvironment } from '../../utils/projectCommandEnvironment';

interface DuplicatePackage {
  readonly name: string;
  readonly versions: ReadonlyArray<string>;
}

interface NpmLockfilePackageEntry {
  readonly version?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- mirrors the npm lockfile schema
  readonly link?: boolean;
}

interface NpmLegacyDependencyEntry {
  readonly version?: string;
  readonly dependencies?: Record<string, NpmLegacyDependencyEntry>;
}

interface NpmLockfileWithVersions {
  readonly packages?: Record<string, NpmLockfilePackageEntry>;
  readonly dependencies?: Record<string, NpmLegacyDependencyEntry>;
}

interface PnpmLockfileWithPackages {
  readonly packages?: Record<string, unknown>;
}

// Packages that are commonly consumed implicitly (by the compiler or at runtime of
// compiled output) and therefore trigger depcheck false positives.
const implicitlyUsedPackages: ReadonlyArray<string> = ['tslib'];

/**
 * Command names of popular packages whose binary is not called like the package. depcheck reads
 * binaries from `node_modules`, so in a checkout without an install it cannot tell that a
 * script running `tsc` uses `typescript`.
 */
const binaryNameByPackage: Readonly<Record<string, ReadonlyArray<string>>> = {
  typescript: ['tsc', 'tsserver'],
  '@biomejs/biome': ['biome'],
  '@playwright/test': ['playwright'],
  '@angular/cli': ['ng'],
  '@vue/cli-service': ['vue-cli-service'],
  '@changesets/cli': ['changeset'],
  '@storybook/cli': ['storybook', 'sb'],
  'npm-run-all': ['npm-run-all', 'run-s', 'run-p'],
  'npm-run-all2': ['npm-run-all', 'run-s', 'run-p'],
};

function binaryNamesOf(packageName: string): ReadonlyArray<string> {
  const knownNames = binaryNameByPackage[packageName];
  if (knownNames !== undefined) return knownNames;
  // An unscoped package's binary is usually its own name; a scoped one's its last segment.
  return [packageName.slice(packageName.lastIndexOf('/') + 1)];
}

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/** Whether one of the package's binaries is run by a package.json script. */
function isRunByScript(packageName: string, scripts: ReadonlyArray<string>): boolean {
  return binaryNamesOf(packageName).some((binaryName) => {
    const commandPattern = new RegExp(
      String.raw`(?:^|[\s;&|(])${escapeRegExp(binaryName)}(?:$|[\s;&|)])`,
    );
    return scripts.some((script) => commandPattern.test(script));
  });
}

function parseScripts(packageJsonContent: string | undefined): ReadonlyArray<string> {
  if (packageJsonContent === undefined) return [];
  try {
    const { scripts } = JSON.parse(packageJsonContent) as { readonly scripts?: unknown };
    if (typeof scripts !== 'object' || scripts === null) return [];
    return Object.values(scripts).filter((script): script is string => typeof script === 'string');
  } catch {
    return [];
  }
}

const ignoredDirectoryPatterns: ReadonlyArray<string> = [
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.nuxt',
];

const maxReportedDuplicates = 10;

const execFileAsync = promisify(execFile);

/** The part of depcheck's result this aspect reads. */
interface DepcheckResult {
  readonly dependencies: ReadonlyArray<string>;
  readonly devDependencies: ReadonlyArray<string>;
}

/**
 * Runs depcheck in the child process started by `runDepcheck`: argv holds depcheck's module
 * path, the project root, the options as JSON and the result file. The result (the
 * unused-dependency lists, or the error message) goes to that file, not stdout, which the
 * project's configuration files can write to as well.
 */
const depcheckChildScript = [
  "const { writeFileSync } = require('node:fs');",
  'const [, modulePath, projectRoot, options, resultPath] = process.argv;',
  'const depcheck = require(modulePath);',
  'const run = depcheck.default ?? depcheck;',
  'run(projectRoot, JSON.parse(options)).then(',
  '  (result) => writeFileSync(resultPath, JSON.stringify({',
  '    dependencies: result.dependencies, devDependencies: result.devDependencies })),',
  '  (error) => writeFileSync(resultPath, JSON.stringify({ error: String(error?.message ?? error) })),',
  ');',
].join('\n');

const depcheckTimeoutMs = 300_000;
const depcheckMaxBuffer = 16 * 1024 * 1024;

function depcheckError(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const error = (value as Record<string, unknown>)['error'];
  return typeof error === 'string' ? error : undefined;
}

function isStringArray(value: unknown): value is ReadonlyArray<string> {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

function isDepcheckResult(value: unknown): value is DepcheckResult {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return isStringArray(candidate['dependencies']) && isStringArray(candidate['devDependencies']);
}

/**
 * Runs depcheck on `projectRoot` in a separate Node process with the project-command
 * environment. depcheck `require`s the project's own JavaScript configuration (ESLint, Babel,
 * webpack, Storybook) and TypeScript, which is checkout code and must not see the tool's
 * secrets.
 */
async function runDepcheck(projectRoot: string): Promise<DepcheckResult> {
  const options = {
    ignoreMatches: implicitlyUsedPackages,
    ignorePatterns: ignoredDirectoryPatterns,
  };
  const resultDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tech-audit-depcheck-'));
  const resultPath = path.join(resultDirectory, 'result.json');
  try {
    await execFileAsync(
      process.execPath,
      [
        '-e',
        depcheckChildScript,
        require.resolve('depcheck'),
        projectRoot,
        JSON.stringify(options),
        resultPath,
      ],
      {
        cwd: projectRoot,
        env: createProjectCommandEnvironment(),
        timeout: depcheckTimeoutMs,
        maxBuffer: depcheckMaxBuffer,
      },
    );
    // eslint-disable-next-line unicorn/prefer-json-parse-buffer -- JSON.parse takes a string
    const parsed: unknown = JSON.parse(await fs.readFile(resultPath, 'utf8'));
    const error = depcheckError(parsed);
    if (error !== undefined) {
      throw new Error(error);
    }
    if (!isDepcheckResult(parsed)) {
      throw new Error('depcheck returned an unexpected result');
    }
    return parsed;
  } finally {
    await fs.rm(resultDirectory, { recursive: true, force: true });
  }
}

const dedupeCommands: Readonly<Record<LockfileType, string>> = {
  npm: 'npm dedupe',
  yarn: 'yarn dedupe',
  pnpm: 'pnpm dedupe',
};

const nodeModulesSegment = 'node_modules/';

function addVersion(
  versionsByPackage: Map<string, Set<string>>,
  packageName: string,
  version: string,
): void {
  const versions = versionsByPackage.get(packageName) ?? new Set<string>();
  versions.add(version);
  versionsByPackage.set(packageName, versions);
}

function collectLegacyNpmVersions(
  dependencies: Record<string, NpmLegacyDependencyEntry>,
  versionsByPackage: Map<string, Set<string>>,
): void {
  for (const [packageName, entry] of Object.entries(dependencies)) {
    if (entry.version !== undefined) {
      addVersion(versionsByPackage, packageName, entry.version);
    }
    if (entry.dependencies !== undefined) {
      collectLegacyNpmVersions(entry.dependencies, versionsByPackage);
    }
  }
}

function collectNpmVersions(
  lockfileContent: string,
): ReadonlyMap<string, ReadonlySet<string>> | undefined {
  let lockfile: NpmLockfileWithVersions;
  try {
    lockfile = JSON.parse(lockfileContent) as NpmLockfileWithVersions;
  } catch {
    return undefined;
  }

  const versionsByPackage = new Map<string, Set<string>>();
  if (lockfile.packages !== undefined) {
    // Lockfile v2/v3 keys installed packages by their node_modules path; nested paths
    // indicate a second copy. Keys without node_modules are workspace entries.
    for (const [packagePath, entry] of Object.entries(lockfile.packages)) {
      const separatorIndex = packagePath.lastIndexOf(nodeModulesSegment);
      if (separatorIndex === -1 || entry.version === undefined || entry.link === true) {
        continue;
      }
      const packageName = packagePath.slice(separatorIndex + nodeModulesSegment.length);
      addVersion(versionsByPackage, packageName, entry.version);
    }
    return versionsByPackage;
  }

  if (lockfile.dependencies !== undefined) {
    // Lockfile v1 nests duplicated packages under the dependency that requires them.
    collectLegacyNpmVersions(lockfile.dependencies, versionsByPackage);
  }
  return versionsByPackage;
}

function parseYarnDescriptorName(descriptor: string): string | undefined {
  const unquoted = descriptor.replaceAll('"', '');
  if (unquoted.startsWith('__metadata')) {
    return undefined;
  }
  const atIndex = unquoted.indexOf('@', 1);
  if (atIndex <= 0) {
    return undefined;
  }
  const range = unquoted.slice(atIndex + 1);
  // Skip non-registry resolutions (Berry workspaces, patches, links) whose versions
  // are placeholders rather than real registry versions.
  if (/^(?:npm:)?(?:workspace|patch|link|portal|file):/.test(range)) {
    return undefined;
  }
  return unquoted.slice(0, atIndex);
}

function collectYarnVersions(lockfileContent: string): ReadonlyMap<string, ReadonlySet<string>> {
  const versionsByPackage = new Map<string, Set<string>>();
  let currentBlockNames: ReadonlySet<string> = new Set<string>();

  for (const line of lockfileContent.split('\n')) {
    if (line.startsWith('#') || line.trim() === '') {
      continue;
    }
    if (!line.startsWith(' ') && line.trimEnd().endsWith(':')) {
      // Descriptor line, e.g. `lodash@^4.17.20, lodash@^4.17.21:` or `"@babel/core@npm:^7.0.0":`.
      const descriptors = line.trimEnd().slice(0, -1).split(',');
      currentBlockNames = new Set(
        descriptors
          .map((descriptor) => parseYarnDescriptorName(descriptor.trim()))
          .filter((packageName): packageName is string => packageName !== undefined),
      );
      continue;
    }
    const versionMatch = /^ {2}version:? "?([^"\s]+)"?\s*$/.exec(line);
    if (versionMatch?.[1] !== undefined) {
      for (const packageName of currentBlockNames) {
        addVersion(versionsByPackage, packageName, versionMatch[1]);
      }
      currentBlockNames = new Set<string>();
    }
  }

  return versionsByPackage;
}

function parsePnpmPackageKey(
  packageKey: string,
): { readonly name: string; readonly version: string } | undefined {
  // Supported layouts: `/name/1.2.3` (v5), `/name@1.2.3(peer)` (v6) and `name@1.2.3` (v9),
  // each optionally scoped and optionally suffixed with a peer-dependency hash.
  const normalizedKey = packageKey.startsWith('/') ? packageKey.slice(1) : packageKey;
  const match = /^((?:@[^/@]+\/)?[^/@]+)[/@]([^(_]+)/.exec(normalizedKey);
  const packageName = match?.[1];
  const version = match?.[2];
  if (packageName === undefined || version === undefined) {
    return undefined;
  }
  return { name: packageName, version };
}

function collectPnpmVersions(
  lockfileContent: string,
): ReadonlyMap<string, ReadonlySet<string>> | undefined {
  let lockfile: PnpmLockfileWithPackages | null;
  try {
    lockfile = parseYaml(lockfileContent) as PnpmLockfileWithPackages | null;
  } catch {
    return undefined;
  }

  const versionsByPackage = new Map<string, Set<string>>();
  for (const packageKey of Object.keys(lockfile?.packages ?? {})) {
    const parsedKey = parsePnpmPackageKey(packageKey);
    if (parsedKey !== undefined) {
      addVersion(versionsByPackage, parsedKey.name, parsedKey.version);
    }
  }
  return versionsByPackage;
}

function findDuplicatePackages(
  lockfile: LockfileInfo,
): ReadonlyArray<DuplicatePackage> | undefined {
  let versionsByPackage: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  switch (lockfile.type) {
    case 'npm': {
      versionsByPackage = collectNpmVersions(lockfile.content);
      break;
    }
    case 'yarn': {
      versionsByPackage = collectYarnVersions(lockfile.content);
      break;
    }
    case 'pnpm': {
      versionsByPackage = collectPnpmVersions(lockfile.content);
      break;
    }
    default: {
      versionsByPackage = undefined;
    }
  }

  if (versionsByPackage === undefined) {
    return undefined;
  }

  return [...versionsByPackage.entries()]
    .filter(([, versions]) => versions.size > 1)
    .map(([packageName, versions]) => ({
      name: packageName,
      versions: [...versions].toSorted((first, second) => first.localeCompare(second)),
    }))
    .toSorted((first, second) => first.name.localeCompare(second.name));
}

async function checkUnusedDependencies(
  context: AuditContext,
  issues: Array<AuditIssue>,
  detailLines: Array<string>,
): Promise<number> {
  let depcheckResults: DepcheckResult;
  try {
    depcheckResults = await runDepcheck(context.projectRoot);
  } catch (error) {
    detailLines.push(
      `Unused dependency check skipped: ${error instanceof Error ? error.message : String(error)}.`,
    );
    return 0;
  }

  let packageJsonContent: string | undefined;
  try {
    packageJsonContent = await context.readFile('package.json');
  } catch {
    // Line numbers are a nice-to-have; issues are still reported without them.
  }

  // depcheck misses packages used only through their binary when nothing is installed, and
  // the TypeScript compiler when only tsconfig.json refers to it.
  const scripts = parseScripts(packageJsonContent);
  const hasTsconfig = await context.fileExists('tsconfig.json');
  const isUnused = (packageName: string): boolean =>
    !isRunByScript(packageName, scripts) && !(packageName === 'typescript' && hasTsconfig);

  const unusedProduction = depcheckResults.dependencies
    .filter((packageName) => isUnused(packageName))
    .toSorted((first, second) => first.localeCompare(second));
  const unusedDevelopment = depcheckResults.devDependencies
    .filter((packageName) => isUnused(packageName))
    .toSorted((first, second) => first.localeCompare(second));
  if (unusedProduction.length === 0 && unusedDevelopment.length === 0) {
    detailLines.push('No unused dependencies detected (depcheck).');
    return 0;
  }

  const createIssue = (packageName: string, isProduction: boolean): AuditIssue => {
    const line =
      packageJsonContent === undefined
        ? undefined
        : findLineOfJsonKey(packageJsonContent, packageName);
    const section = isProduction ? 'dependencies' : 'devDependencies';
    return {
      severity: isProduction ? 'medium' : 'low',
      message: `Unused ${isProduction ? 'production dependency' : 'devDependency'} '${packageName}'`,
      filePath: 'package.json',
      ...(line === undefined ? {} : { line }),
      recommendation: `Remove '${packageName}' from ${section} if it is truly unused; if it is consumed implicitly (e.g. by a build tool), configure depcheck or the audit ignore list accordingly.`,
    };
  };

  if (unusedProduction.length > 0) {
    const formattedNames = unusedProduction.map((name) => `\`${name}\``).join(', ');
    detailLines.push(`Unused production dependencies: ${formattedNames}.`);
    for (const packageName of unusedProduction) {
      issues.push(createIssue(packageName, true));
    }
  }
  if (unusedDevelopment.length > 0) {
    const formattedNames = unusedDevelopment.map((name) => `\`${name}\``).join(', ');
    detailLines.push(`Unused devDependencies: ${formattedNames}.`);
    for (const packageName of unusedDevelopment) {
      issues.push(createIssue(packageName, false));
    }
  }

  return Math.min(40, unusedProduction.length * 8) + Math.min(15, unusedDevelopment.length * 3);
}

async function checkDuplicateVersions(
  context: AuditContext,
  issues: Array<AuditIssue>,
  detailLines: Array<string>,
): Promise<number> {
  const lockfile = await findLockfile(context);
  if (lockfile === undefined) {
    detailLines.push('Duplicate version check skipped: no lockfile found.');
    return 0;
  }

  const duplicates = findDuplicatePackages(lockfile);
  if (duplicates === undefined) {
    detailLines.push(`Duplicate version check skipped: could not parse ${lockfile.fileName}.`);
    return 0;
  }
  if (duplicates.length === 0) {
    detailLines.push(`No duplicate package versions in ${lockfile.fileName}.`);
    return 0;
  }

  const duplicateCountSuffix = duplicates.length === 1 ? '' : 's';
  const formattedDuplicates = duplicates
    .slice(0, maxReportedDuplicates)
    .map((duplicate) => `\`${duplicate.name}\` (${duplicate.versions.join(', ')})`)
    .join(', ');
  const truncationSuffix = duplicates.length > maxReportedDuplicates ? ', …' : '';
  detailLines.push(
    `${duplicates.length} package${duplicateCountSuffix} resolved to multiple versions in ` +
      `${lockfile.fileName}: ${formattedDuplicates}${truncationSuffix}.`,
  );

  const dedupeCommand = dedupeCommands[lockfile.type];
  for (const duplicate of duplicates.slice(0, maxReportedDuplicates)) {
    issues.push({
      severity: 'low',
      message: `Package '${duplicate.name}' is resolved to ${duplicate.versions.length} different versions`,
      details: `Resolved versions in ${lockfile.fileName}: ${duplicate.versions.join(', ')}`,
      filePath: lockfile.filePathFromProjectRoot,
      recommendation: `Align the version ranges that pull in '${duplicate.name}' or run \`${dedupeCommand}\` to collapse duplicates.`,
    });
  }
  if (duplicates.length > maxReportedDuplicates) {
    issues.push({
      severity: 'info',
      message: `${duplicates.length - maxReportedDuplicates} more packages are resolved to multiple versions`,
      filePath: lockfile.filePathFromProjectRoot,
      recommendation: `Run \`${dedupeCommand}\` to collapse duplicated packages.`,
    });
  }

  return Math.min(20, duplicates.length * 3);
}

export class DependencyHygieneAspect implements AuditAspect {
  public readonly id = 'dependency-hygiene' as AspectId;
  public readonly name = 'Dependency Hygiene';

  public async run(context: AuditContext): Promise<AspectResult> {
    if (context.isPullRequestMode && !(await hasPullRequestDependencyChanges(context))) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No dependency changes in this PR.',
        details:
          'Skipped dependency hygiene check because package.json and lockfiles were not modified.',
        issues: [],
      };
    }

    if ((await readPackageJson(context)) === undefined) {
      return createMissingPackageJsonResult(
        this.id,
        this.name,
        'A valid package.json is required to analyze dependency hygiene.',
      );
    }

    const issues: Array<AuditIssue> = [];
    const detailLines: Array<string> = [];
    let score = 100;

    score -= await checkUnusedDependencies(context, issues, detailLines);
    score -= await checkDuplicateVersions(context, issues, detailLines);
    score = Math.max(0, score);

    const issueCountSuffix = issues.length === 1 ? '' : 's';
    const summary =
      issues.length === 0
        ? 'No unused dependencies or duplicate package versions detected.'
        : `Found ${issues.length} dependency hygiene issue${issueCountSuffix}.`;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details: detailLines.map((line) => `- ${line}`).join('\n'),
      issues,
    };
  }
}
