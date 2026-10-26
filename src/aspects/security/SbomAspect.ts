import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import {
  buildLockfileGraph,
  collectReachableLocators,
  type ImporterManifest,
  toPackageIdentifiers,
} from '../../utils/lockfileGraph';
import { extractLockfilePackages, type ResolvedPackage } from '../../utils/lockfilePackages';
import {
  findLockfile,
  hasPullRequestDependencyChanges,
  type LockfileInfo,
} from '../../utils/lockfiles';
import { createMissingPackageJsonResult, readPackageJson } from '../../utils/packageDependencies';
import { toolVersion } from '../../version';

interface CycloneDxLicenseChoice {
  readonly license: { readonly name: string };
}

interface CycloneDxComponent {
  readonly type: 'library';
  readonly 'bom-ref': string;
  readonly name: string;
  readonly version: string;
  readonly purl: string;
  readonly scope?: 'required' | 'optional';
  readonly licenses?: ReadonlyArray<CycloneDxLicenseChoice>;
}

interface CycloneDxDocument {
  readonly bomFormat: 'CycloneDX';
  readonly specVersion: '1.5';
  readonly serialNumber: string;
  readonly version: number;
  readonly metadata: {
    readonly timestamp: string;
    readonly tools: ReadonlyArray<{
      readonly vendor: string;
      readonly name: string;
      readonly version: string;
    }>;
    readonly component: {
      readonly type: 'application';
      readonly name: string;
      readonly version: string;
      readonly 'bom-ref': string;
    };
  };
  readonly components: ReadonlyArray<CycloneDxComponent>;
}

interface ProjectPackageJson extends ImporterManifest {
  readonly name?: string;
  readonly version?: string;
  readonly workspaces?: unknown;
}

/**
 * Package identifiers (`name@version`) classified by walking the lockfile's dependency graph
 * from the importers' declared roots.
 */
interface DependencyScoping {
  /** Whether the SBOM is narrowed to one workspace's closure of a monorepo-root lockfile. */
  readonly isWorkspaceScoped: boolean;
  readonly productionIdentifiers: ReadonlySet<string>;
  readonly reachableIdentifiers: ReadonlySet<string>;
}

export const defaultSbomFileName = '.techaudit-sbom.json';

const missingLockfileScore = 40;
const writeFailurePenalty = 25;
const maxUnlicensedPenalty = 20;
const maxListedComponents = 5;
// Reading a package.json per component is cheap but not free; enrich only the first N
// components that the lockfile left without a license.
const maxLicenseLookups = 400;
const licenseLookupConcurrency = 8;

/**
 * Builds the package URL (purl) for an npm package. The `@` of a scope must be
 * percent-encoded, since purl uses `@` as the version separator.
 */
function toPackageUrl(name: string, version: string): string {
  const encodedName = name.startsWith('@') ? `%40${name.slice(1)}` : name;
  return `pkg:npm/${encodedName}@${version}`;
}

/**
 * Walks the lockfile's dependency graph from the declared roots. For a workspace that falls
 * back to the monorepo-root lockfile only that workspace's importer is walked; otherwise every
 * importer the lockfile records is, since the SBOM then covers all of them.
 *
 * Returns `undefined` — so callers keep the unscoped inventory and the lockfile's own scope —
 * when the graph cannot be built, when a declared root does not resolve (a lockfile out of
 * sync with package.json, or a yarn Classic workspace link, which yarn.lock does not record),
 * or when the SBOM covers workspaces whose dependencies the lockfile does not enumerate (yarn).
 */
function resolveDependencyScoping(
  lockfile: LockfileInfo,
  packageJson: ProjectPackageJson,
): DependencyScoping | undefined {
  const graph = buildLockfileGraph(lockfile);
  if (graph === undefined) {
    return undefined;
  }

  if (
    !lockfile.isInMonorepoRoot &&
    !graph.areImportersComplete &&
    packageJson.workspaces !== undefined
  ) {
    return undefined;
  }

  const ownImporterPath = lockfile.isInMonorepoRoot ? lockfile.projectRelativePath : '';
  const ownRoots = graph.resolveImporterRoots(ownImporterPath, packageJson);

  const importerRoots = lockfile.isInMonorepoRoot
    ? [ownRoots]
    : graph.importerPaths.map((importerPath) =>
        importerPath === ownImporterPath
          ? ownRoots
          : graph.resolveImporterRoots(importerPath, undefined),
      );
  const isFullyResolved = importerRoots.every(
    (roots) => roots.production.length + roots.development.length === roots.declaredCount,
  );
  if (!isFullyResolved) {
    return undefined;
  }

  const productionLocators = collectReachableLocators(
    graph,
    importerRoots.flatMap((roots) => roots.production),
  );
  const reachableLocators = collectReachableLocators(
    graph,
    importerRoots.flatMap((roots) => [...roots.production, ...roots.development]),
  );

  return {
    isWorkspaceScoped: lockfile.isInMonorepoRoot,
    productionIdentifiers: toPackageIdentifiers(graph, productionLocators),
    reachableIdentifiers: toPackageIdentifiers(graph, reachableLocators),
  };
}

/**
 * Narrows a workspace SBOM to that workspace's dependency closure and fills in the
 * dev/production scope from graph reachability. A scope the lockfile records itself (npm,
 * pnpm v5/v6) is kept for a whole-lockfile SBOM, because it also accounts for edges the graph
 * does not model (such as auto-installed peer dependencies).
 */
function applyDependencyScoping(
  packages: ReadonlyArray<ResolvedPackage>,
  scoping: DependencyScoping,
): ReadonlyArray<ResolvedPackage> {
  return packages
    .filter(
      (entry) =>
        !scoping.isWorkspaceScoped ||
        scoping.reachableIdentifiers.has(`${entry.name}@${entry.version}`),
    )
    .map((entry) => {
      if (!scoping.isWorkspaceScoped && entry.isDevelopmentOnly !== undefined) {
        return entry;
      }
      const identifier = `${entry.name}@${entry.version}`;
      if (scoping.productionIdentifiers.has(identifier)) {
        return { ...entry, isDevelopmentOnly: false };
      }
      if (scoping.reachableIdentifiers.has(identifier)) {
        return { ...entry, isDevelopmentOnly: true };
      }
      return entry;
    });
}

export class SbomAspect implements AuditAspect {
  public readonly id = 'sbom' as AspectId;
  public readonly name = 'Software Bill of Materials (CycloneDX)';
  // The SBOM file is a side effect of running, so a cache hit would silently leave a
  // deleted or stale artifact in place.
  public readonly isResultCacheable = false;

  public async run(context: AuditContext): Promise<AspectResult> {
    if (context.isPullRequestMode && !(await hasPullRequestDependencyChanges(context))) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No dependency changes in this PR.',
        details: 'Skipped SBOM generation because package.json and lockfiles were not modified.',
        issues: [],
      };
    }

    const packageJson = await readPackageJson(context);
    if (packageJson === undefined) {
      return createMissingPackageJsonResult(
        this.id,
        this.name,
        'Cannot build an SBOM without a valid package.json.',
      );
    }

    const lockfile = await findLockfile(context);
    if (lockfile === undefined) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: missingLockfileScore,
        summary: 'No lockfile found; a complete SBOM cannot be generated.',
        details:
          'An SBOM records the exact installed versions of every dependency. Without a lockfile ' +
          'only version ranges are known, which is not enough to identify components.',
        issues: [
          {
            severity: 'high',
            message: 'No lockfile found, so no SBOM could be generated',
            filePath: 'package.json',
            recommendation:
              'Commit a lockfile (package-lock.json, yarn.lock or pnpm-lock.yaml) so the exact dependency versions can be recorded.',
          },
        ],
      };
    }

    const extracted = extractLockfilePackages(lockfile);
    if (extracted === undefined) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: missingLockfileScore,
        summary: `Could not parse ${lockfile.fileName}; no SBOM was generated.`,
        details:
          `The SBOM is built from the lockfile's resolved versions, but ${lockfile.fileName} ` +
          'could not be parsed as a lockfile of its format.',
        issues: [
          {
            severity: 'high',
            message: `Could not parse ${lockfile.fileName}, so no SBOM could be generated`,
            filePath: lockfile.filePathFromProjectRoot,
            recommendation:
              'Regenerate the lockfile with your package manager (e.g. `npm install --package-lock-only`) so its contents can be inventoried.',
          },
        ],
      };
    }

    const projectPackageJson = packageJson as ProjectPackageJson;
    const scoping = resolveDependencyScoping(lockfile, projectPackageJson);
    const scoped = scoping === undefined ? extracted : applyDependencyScoping(extracted, scoping);
    const isWorkspaceScoped = scoping?.isWorkspaceScoped === true;

    const packages = await this.enrichLicenses(context, scoped);
    const document = this.buildDocument(projectPackageJson, packages);

    const issues: Array<AuditIssue> = [];
    let score = 100;

    const isWriteEnabled = context.config.sbom?.enabled !== false;
    const outputPath = context.config.sbom?.path ?? defaultSbomFileName;
    let writtenPath: string | undefined;

    if (isWriteEnabled) {
      writtenPath = await this.writeDocument(context, outputPath, document);
      if (writtenPath === undefined) {
        score -= writeFailurePenalty;
        issues.push({
          severity: 'medium',
          message: `Could not write the SBOM to '${outputPath}'`,
          recommendation:
            'Check that the configured "sbom.path" is writable, or disable SBOM output with "sbom": { "enabled": false }.',
        });
      }
    } else {
      issues.push({
        severity: 'info',
        message: 'SBOM output is disabled in the configuration',
        recommendation:
          'Set "sbom": { "enabled": true } to write a CycloneDX SBOM artifact on every audit.',
      });
    }

    score -= this.checkLicenseCoverage(document.components, issues);

    if (lockfile.isInMonorepoRoot && !isWorkspaceScoped) {
      issues.push({
        severity: 'info',
        message:
          'The SBOM was built from the monorepo-root lockfile, so it inventories every workspace, not just this project',
        filePath: lockfile.filePathFromProjectRoot,
        recommendation:
          "Treat this SBOM as covering the whole monorepo. Per-workspace scoping needs this workspace's dependencies to be resolvable in the lockfile; regenerate it if it is out of sync with package.json.",
      });
    }

    if (document.components.length === 0) {
      issues.push({
        severity: 'info',
        message: 'The lockfile resolved no dependencies, so the SBOM has no components',
        filePath: lockfile.filePathFromProjectRoot,
      });
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, score),
      summary: this.buildSummary(document.components.length, writtenPath),
      details: this.buildDetails(
        document,
        lockfile,
        isWorkspaceScoped,
        writtenPath,
        isWriteEnabled,
      ),
      issues,
    };
  }

  private buildDocument(
    packageJson: ProjectPackageJson,
    packages: ReadonlyArray<ResolvedPackage>,
  ): CycloneDxDocument {
    const projectName = packageJson.name ?? 'unknown-project';
    const projectVersion = packageJson.version ?? '0.0.0';

    const components: ReadonlyArray<CycloneDxComponent> = packages.map((resolvedPackage) => {
      const purl = toPackageUrl(resolvedPackage.name, resolvedPackage.version);
      return {
        type: 'library',
        'bom-ref': purl,
        name: resolvedPackage.name,
        version: resolvedPackage.version,
        purl,
        // Omitted when the lockfile format records no dev/production split, rather than
        // asserting a scope that was never resolved.
        ...(resolvedPackage.isDevelopmentOnly === undefined
          ? {}
          : { scope: resolvedPackage.isDevelopmentOnly ? 'optional' : 'required' }),
        ...(resolvedPackage.license === undefined
          ? {}
          : { licenses: [{ license: { name: resolvedPackage.license } }] }),
      };
    });

    return {
      bomFormat: 'CycloneDX',
      specVersion: '1.5',
      serialNumber: `urn:uuid:${randomUUID()}`,
      version: 1,
      metadata: {
        timestamp: new Date().toISOString(),
        tools: [{ vendor: 'tech-audit-tool', name: 'tech-audit', version: toolVersion }],
        component: {
          type: 'application',
          name: projectName,
          version: projectVersion,
          'bom-ref': toPackageUrl(projectName, projectVersion),
        },
      },
      components,
    };
  }

  /**
   * Fills in licenses that the lockfile format does not record (yarn and pnpm carry none)
   * by reading the installed package's own package.json, when node_modules is present.
   */
  private async enrichLicenses(
    context: AuditContext,
    packages: ReadonlyArray<ResolvedPackage>,
  ): Promise<ReadonlyArray<ResolvedPackage>> {
    const missingLicense = packages.filter((entry) => entry.license === undefined);
    if (missingLicense.length === 0 || !(await context.fileExists('node_modules'))) {
      return packages;
    }

    const lookupTargets = missingLicense.slice(0, maxLicenseLookups);
    const licenseByIdentifier = new Map<string, string>();
    let nextIndex = 0;

    const runWorker = async (): Promise<void> => {
      while (nextIndex < lookupTargets.length) {
        const target = lookupTargets[nextIndex];
        nextIndex += 1;
        if (target === undefined) {
          continue;
        }
        const license = await this.readInstalledLicense(context, target.name, target.version);
        if (license !== undefined) {
          licenseByIdentifier.set(`${target.name}@${target.version}`, license);
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(licenseLookupConcurrency, lookupTargets.length) }, () =>
        runWorker(),
      ),
    );

    return packages.map((entry) =>
      entry.license === undefined
        ? { ...entry, license: licenseByIdentifier.get(`${entry.name}@${entry.version}`) }
        : entry,
    );
  }

  /**
   * Reads the license of the installed copy of `name`, but only when that copy is the
   * exact `version` being described. node_modules holds one hoisted copy per name, so
   * without the version check a lockfile with two versions of a package would get the
   * hoisted copy's license attached to both.
   */
  private async readInstalledLicense(
    context: AuditContext,
    name: string,
    version: string,
  ): Promise<string | undefined> {
    try {
      const content = await context.readFile(path.join('node_modules', name, 'package.json'));
      const parsed: unknown = JSON.parse(content);
      if (typeof parsed !== 'object' || parsed === null) {
        return undefined;
      }
      const installed = parsed as Record<string, unknown>;
      if (installed['version'] !== version) {
        return undefined;
      }
      const license: unknown = installed['license'];
      return typeof license === 'string' && license !== '' ? license : undefined;
    } catch {
      return undefined;
    }
  }

  private async writeDocument(
    context: AuditContext,
    outputPath: string,
    document: CycloneDxDocument,
  ): Promise<string | undefined> {
    const absolutePath = path.isAbsolute(outputPath)
      ? outputPath
      : path.join(context.projectRoot, outputPath);
    try {
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, `${JSON.stringify(document, undefined, 2)}\n`, 'utf8');
      return absolutePath;
    } catch {
      return undefined;
    }
  }

  private checkLicenseCoverage(
    components: ReadonlyArray<CycloneDxComponent>,
    issues: Array<AuditIssue>,
  ): number {
    if (components.length === 0) {
      return 0;
    }

    const unlicensed = components.filter((component) => component.licenses === undefined);
    if (unlicensed.length === 0) {
      return 0;
    }

    // With no license data at all, the lockfile format simply doesn't record licenses and
    // node_modules wasn't available to fall back on — that is a tooling gap, not a project defect.
    if (unlicensed.length === components.length) {
      issues.push({
        severity: 'info',
        message: 'No license metadata available, so the SBOM lists components without licenses',
        recommendation:
          'Run an install so node_modules is present when auditing; licenses are then read from each installed package.',
      });
      return 0;
    }

    const unlicensedShare = unlicensed.length / components.length;
    const listed = unlicensed
      .slice(0, maxListedComponents)
      .map((component) => component.name)
      .join(', ');
    const remaining = unlicensed.length - Math.min(unlicensed.length, maxListedComponents);

    issues.push({
      severity: 'low',
      message: `${unlicensed.length.toString()} of ${components.length.toString()} SBOM components have no license (${listed}${remaining > 0 ? `, +${remaining.toString()} more` : ''})`,
      recommendation:
        'Components without a declared license block SBOM-based compliance checks. Verify these packages and replace or document the ones without a usable license.',
    });

    return Math.round(unlicensedShare * maxUnlicensedPenalty);
  }

  private buildSummary(componentCount: number, writtenPath: string | undefined): string {
    if (writtenPath === undefined) {
      return `Inventoried ${componentCount.toString()} component(s); no SBOM file was written.`;
    }
    return `Generated a CycloneDX SBOM with ${componentCount.toString()} component(s).`;
  }

  private buildDetails(
    document: CycloneDxDocument,
    lockfile: LockfileInfo,
    isWorkspaceScoped: boolean,
    writtenPath: string | undefined,
    isWriteEnabled: boolean,
  ): string {
    const scopedCount = document.components.filter(
      (component) => component.scope !== undefined,
    ).length;
    const productionCount = document.components.filter(
      (component) => component.scope === 'required',
    ).length;
    const licensedCount = document.components.filter(
      (component) => component.licenses !== undefined,
    ).length;

    const scopeSummary =
      scopedCount === 0
        ? 'production/development scope not recorded by this lockfile format'
        : `${productionCount.toString()} in production scope`;

    const parts: Array<string> = [
      `Built a CycloneDX ${document.specVersion} SBOM from ${lockfile.fileName}: ` +
        `${document.components.length.toString()} component(s), ` +
        `${scopeSummary}, ` +
        `${licensedCount.toString()} with a declared license.`,
    ];

    if (isWorkspaceScoped) {
      parts.push(
        `Scoped to the dependency closure of workspace '${lockfile.projectRelativePath}' in the monorepo-root lockfile.`,
      );
    }

    if (writtenPath !== undefined) {
      parts.push(`SBOM written to ${writtenPath}.`);
    } else if (isWriteEnabled) {
      parts.push('The SBOM could not be written to disk.');
    } else {
      parts.push('SBOM output is disabled (sbom.enabled = false).');
    }

    return parts.join(' ');
  }
}
