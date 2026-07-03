import fs from 'node:fs/promises';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';

type LockfileType = 'npm' | 'yarn' | 'pnpm';

interface LockfileInfo {
  readonly type: LockfileType;
  readonly fileName: string;
  readonly content: string;
  readonly isInMonorepoRoot: boolean;
  // Path of the project relative to the lockfile location ('' when the lockfile is local).
  readonly projectRelativePath: string;
}

interface PackageJson {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
}

interface NpmLockfilePackage {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
}

interface NpmLockfile {
  readonly lockfileVersion?: number;
  readonly packages?: Record<string, NpmLockfilePackage>;
  readonly dependencies?: Record<string, unknown>;
}

interface PnpmLockfile {
  readonly importers?: Record<
    string,
    {
      readonly dependencies?: Record<string, { readonly specifier?: string } | string>;
      readonly devDependencies?: Record<string, { readonly specifier?: string } | string>;
    }
  >;
}

const lockfileCandidates: ReadonlyArray<{
  readonly fileName: string;
  readonly type: LockfileType;
}> = [
  { fileName: 'package-lock.json', type: 'npm' },
  { fileName: 'npm-shrinkwrap.json', type: 'npm' },
  { fileName: 'yarn.lock', type: 'yarn' },
  { fileName: 'pnpm-lock.yaml', type: 'pnpm' },
];

const nonRegistryRangePrefixes: ReadonlyArray<string> = [
  'file:',
  'link:',
  'workspace:',
  'portal:',
  'git',
  'github:',
  'http:',
  'https:',
  'npm:',
  'patch:',
];

function escapeRegularExpression(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

function isRegistryRange(range: string): boolean {
  return !nonRegistryRangePrefixes.some((prefix) => range.startsWith(prefix));
}

function isLooseRange(range: string): boolean {
  const trimmed = range.trim();
  if (!isRegistryRange(trimmed)) {
    return false;
  }
  if (trimmed === '' || trimmed === '*' || trimmed === 'x' || trimmed === 'latest') {
    return true;
  }
  return trimmed.startsWith('>=') || trimmed.startsWith('>');
}

async function findLockfile(context: AuditContext): Promise<LockfileInfo | undefined> {
  for (const candidate of lockfileCandidates) {
    if (await context.fileExists(candidate.fileName)) {
      return {
        type: candidate.type,
        fileName: candidate.fileName,
        content: await context.readFile(candidate.fileName),
        isInMonorepoRoot: false,
        projectRelativePath: '',
      };
    }
  }

  if (context.monorepoRoot !== undefined && context.monorepoRoot !== context.projectRoot) {
    for (const candidate of lockfileCandidates) {
      const monorepoLockfilePath = path.join(context.monorepoRoot, candidate.fileName);
      try {
        const content = await fs.readFile(monorepoLockfilePath, 'utf8');
        return {
          type: candidate.type,
          fileName: candidate.fileName,
          content,
          isInMonorepoRoot: true,
          projectRelativePath: path
            .relative(context.monorepoRoot, context.projectRoot)
            .split(path.sep)
            .join('/'),
        };
      } catch {
        // Not present in the monorepo root either; try the next candidate.
      }
    }
  }

  return undefined;
}

function findOutOfSyncInNpmLockfile(
  declaredDependencies: ReadonlyArray<[string, string]>,
  lockfileContent: string,
  projectRelativePath: string,
): ReadonlyArray<string> | undefined {
  let lockfile: NpmLockfile;
  try {
    lockfile = JSON.parse(lockfileContent) as NpmLockfile;
  } catch {
    return declaredDependencies.map(([name]) => name);
  }

  // Lockfile v2/v3 mirrors each (workspace) package.json under its relative path;
  // the project itself lives under '' and a workspace under e.g. 'packages/app'.
  const projectPackage = lockfile.packages?.[projectRelativePath];
  if (projectPackage !== undefined) {
    const recordedRanges = new Map<string, string>();
    for (const section of [
      projectPackage.dependencies,
      projectPackage.devDependencies,
      projectPackage.optionalDependencies,
    ]) {
      for (const [name, range] of Object.entries(section ?? {})) {
        recordedRanges.set(name, range);
      }
    }
    return declaredDependencies
      .filter(([name, range]) => recordedRanges.get(name) !== range)
      .map(([name]) => name);
  }

  if (projectRelativePath !== '') {
    // Workspace not recorded in the monorepo lockfile; skip rather than report false positives.
    return undefined;
  }

  // Lockfile v1 only records resolved versions; verify presence of each dependency.
  return declaredDependencies
    .filter(([name]) => lockfile.dependencies?.[name] === undefined)
    .map(([name]) => name);
}

function hasYarnDescriptor(lockfileContent: string, name: string, range: string): boolean {
  // Yarn lockfiles key entries by descriptor: `name@range` (Classic) or `name@npm:range` (Berry),
  // optionally quoted and comma-grouped. Anchor the match so that e.g. `react@^18.2.0` does not
  // match inside `"@types/react@^18.2.0":`.
  const descriptorPattern = new RegExp(
    String.raw`(?:^|[",\s])${escapeRegularExpression(name)}@(?:npm:)?${escapeRegularExpression(range)}(?=[",:\s])`,
    'm',
  );
  return descriptorPattern.test(lockfileContent);
}

function findOutOfSyncInYarnLockfile(
  declaredDependencies: ReadonlyArray<[string, string]>,
  lockfileContent: string,
): ReadonlyArray<string> {
  return declaredDependencies
    .filter(
      ([name, range]) => isRegistryRange(range) && !hasYarnDescriptor(lockfileContent, name, range),
    )
    .map(([name]) => name);
}

function findOutOfSyncInPnpmLockfile(
  declaredDependencies: ReadonlyArray<[string, string]>,
  lockfileContent: string,
  projectRelativePath: string,
): ReadonlyArray<string> | undefined {
  let lockfile: PnpmLockfile;
  try {
    lockfile = parseYaml(lockfileContent) as PnpmLockfile;
  } catch {
    return declaredDependencies.map(([name]) => name);
  }

  // pnpm records each (workspace) package.json under an importer keyed by its relative path.
  const importerKey = projectRelativePath === '' ? '.' : projectRelativePath;
  const projectImporter = lockfile.importers?.[importerKey];
  if (projectImporter === undefined) {
    // Unknown or legacy lockfile layout; skip the sync check rather than report false positives.
    return undefined;
  }

  const recordedSpecifiers = new Map<string, string>();
  for (const section of [projectImporter.dependencies, projectImporter.devDependencies]) {
    for (const [name, entry] of Object.entries(section ?? {})) {
      const specifier = typeof entry === 'string' ? entry : entry.specifier;
      if (specifier !== undefined) {
        recordedSpecifiers.set(name, specifier);
      }
    }
  }

  return declaredDependencies
    .filter(([name, range]) => recordedSpecifiers.get(name) !== range)
    .map(([name]) => name);
}

function findOutOfSyncDependencies(
  packageJson: PackageJson,
  lockfile: LockfileInfo,
): ReadonlyArray<string> | undefined {
  const declaredDependencies: ReadonlyArray<[string, string]> = [
    ...Object.entries(packageJson.dependencies ?? {}),
    ...Object.entries(packageJson.devDependencies ?? {}),
  ];

  switch (lockfile.type) {
    case 'npm': {
      return findOutOfSyncInNpmLockfile(
        declaredDependencies,
        lockfile.content,
        lockfile.projectRelativePath,
      );
    }
    case 'yarn': {
      return findOutOfSyncInYarnLockfile(declaredDependencies, lockfile.content);
    }
    case 'pnpm': {
      return findOutOfSyncInPnpmLockfile(
        declaredDependencies,
        lockfile.content,
        lockfile.projectRelativePath,
      );
    }
    default: {
      return undefined;
    }
  }
}

export class LockfileIntegrityAspect implements AuditAspect {
  public readonly id = 'lockfile-integrity' as AspectId;
  public readonly name = 'Lockfile Integrity & Dependency Pinning';

  public async run(context: AuditContext): Promise<AspectResult> {
    if (context.isPullRequestMode) {
      const changedFiles = await context.getChangedFiles();
      const hasDependencyChanges = changedFiles.some(
        (file) =>
          file.endsWith('package.json') ||
          lockfileCandidates.some((candidate) => file.endsWith(candidate.fileName)),
      );
      if (!hasDependencyChanges) {
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 100,
          summary: 'No dependency changes in this PR.',
          details: 'Skipped lockfile check because package.json and lockfiles were not modified.',
          issues: [],
        };
      }
    }

    let packageJson: PackageJson;
    try {
      packageJson = JSON.parse(await context.readFile('package.json')) as PackageJson;
    } catch {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Could not read package.json.',
        details: 'A valid package.json is required to verify lockfile integrity.',
        issues: [
          {
            severity: 'critical',
            message: 'Missing or invalid package.json',
            recommendation: 'Ensure the project contains a valid package.json file.',
          },
        ],
      };
    }

    const lockfile = await findLockfile(context);
    const issues: Array<AuditIssue> = [];
    const detailLines: Array<string> = [];
    let score = 100;
    let isSyncVerified = false;

    if (lockfile === undefined) {
      score -= 60;
      detailLines.push(
        'No lockfile found (`package-lock.json`, `npm-shrinkwrap.json`, `yarn.lock` or `pnpm-lock.yaml`).',
      );
      issues.push({
        severity: 'high',
        message: 'Missing lockfile',
        recommendation:
          'Commit a lockfile (package-lock.json, yarn.lock or pnpm-lock.yaml) to ensure reproducible builds.',
      });
    } else {
      const monorepoSuffix = lockfile.isInMonorepoRoot ? ' (in monorepo root)' : '';
      detailLines.push(`Detected **${lockfile.fileName}**${monorepoSuffix}.`);
      const outOfSyncDependencies = findOutOfSyncDependencies(packageJson, lockfile);
      if (outOfSyncDependencies === undefined) {
        detailLines.push(
          'Sync check skipped: this project could not be located in the lockfile layout.',
        );
      } else if (outOfSyncDependencies.length > 0) {
        score -= Math.min(40, outOfSyncDependencies.length * 15);
        const dependencyList = outOfSyncDependencies.map((name) => `\`${name}\``).join(', ');
        detailLines.push(`Out of sync with package.json: ${dependencyList}.`);
        issues.push({
          severity: 'high',
          message: `Lockfile is out of sync with package.json (${outOfSyncDependencies.length} dependencies)`,
          details: `The following dependencies are declared in package.json but not (or differently) recorded in ${lockfile.fileName}: ${outOfSyncDependencies.join(', ')}`,
          filePath: lockfile.fileName,
          recommendation:
            'Run your package manager install command and commit the updated lockfile.',
        });
      } else {
        isSyncVerified = true;
        detailLines.push('Lockfile is in sync with package.json.');
      }
    }

    const looseDependencies = Object.entries(packageJson.dependencies ?? {}).filter(([, range]) =>
      isLooseRange(range),
    );
    if (looseDependencies.length > 0) {
      score -= Math.min(30, looseDependencies.length * 10);
      const looseList = looseDependencies
        .map(([name, range]) => `\`${name}: ${range || "''"}\``)
        .join(', ');
      detailLines.push(`Loose version ranges in production dependencies: ${looseList}.`);
      for (const [name, range] of looseDependencies) {
        issues.push({
          severity: 'medium',
          message: `Production dependency '${name}' uses loose version range '${range}'`,
          filePath: 'package.json',
          recommendation: `Pin '${name}' to a specific version or a caret/tilde range instead of '${range}'.`,
        });
      }
    } else {
      detailLines.push('No `latest` or overly-loose version ranges in production dependencies.');
    }

    score = Math.max(0, score);
    let summary: string;
    if (issues.length === 0) {
      summary = isSyncVerified
        ? 'Lockfile present and in sync; production dependencies are properly pinned.'
        : 'Lockfile present; production dependencies are properly pinned (sync not verified).';
    } else {
      const issueCountSuffix = issues.length === 1 ? '' : 's';
      summary = `Found ${issues.length} lockfile/pinning issue${issueCountSuffix}.`;
    }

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
