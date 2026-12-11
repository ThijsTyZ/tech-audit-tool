import { defaultMaxLibyears, defaultTargetLibyears } from '../../config/dependencyFreshness';
import {
  type AspectCacheInput,
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type DependencyFreshnessConfig,
} from '../../types';
import { findLineOfJsonKey } from '../../utils/lineFinder';
import { buildLockfileGraph } from '../../utils/lockfileGraph';
import { extractLockfilePackages } from '../../utils/lockfilePackages';
import { findLockfile, type LockfileInfo } from '../../utils/lockfiles';
import {
  createMissingPackageJsonResult,
  type PackageJsonWithDependencies,
  readPackageJson,
} from '../../utils/packageDependencies';
import { timeDependentCacheTtlMs } from '../../utils/resultCache';

/** The parts of an npm registry packument this aspect reads. */
interface Packument {
  readonly 'dist-tags'?: Readonly<Record<string, string>>;
  readonly time?: Readonly<Record<string, string>>;
}

interface DirectDependency {
  readonly name: string;
  readonly specifier: string;
  readonly isDevelopment: boolean;
}

/** How far one direct dependency lags behind its latest release. */
interface DependencyFreshness {
  readonly name: string;
  readonly installedVersion: string;
  readonly latestVersion: string;
  readonly libyears: number;
  readonly majorsBehind: number;
}

interface Version {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

export { defaultMaxLibyears, defaultTargetLibyears } from '../../config/dependencyFreshness';

const registryFetchTimeoutMs = 8000;
const registryConcurrency = 8;
/** Lookups per run: a very large manifest is measured on its first dependencies alphabetically. */
const maxRegistryLookups = 150;
const maxReportedDependencies = 25;
const millisecondsPerYear = 365.25 * 24 * 60 * 60 * 1000;

interface CachedPackument {
  readonly packument: Promise<Packument | undefined>;
  readonly expiresAtMs: number;
}

/** How long fetched release metadata is reused in a long-lived process (`runAudit`, servers). */
const packumentTtlMs = 60 * 60 * 1000;
/** How long a failed lookup is remembered: long enough for one run, short enough to recover. */
const failedLookupTtlMs = 5 * 60 * 1000;

/**
 * Packuments fetched in this process, shared by every project of a monorepo run. A failed lookup
 * is cached as `undefined` for a few minutes, so an unreachable registry costs one timeout per
 * package in a run but is retried once it is reachable again.
 */
const packumentCache = new Map<string, CachedPackument>();

/** Empties the in-process packument cache (tests use it to isolate registry stubs). */
export function clearPackumentCache(): void {
  packumentCache.clear();
}

async function requestPackument(packageName: string): Promise<Packument | undefined> {
  const controller = new AbortController();
  const timeout = setTimeout(() => {
    controller.abort();
  }, registryFetchTimeoutMs);
  try {
    const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}`, {
      signal: controller.signal,
      headers: { 'User-Agent': 'tech-audit-tool' },
    });
    if (!response.ok) return undefined;
    return (await response.json()) as Packument;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}

/** Requests a packument and shortens the cache lifetime of a failed lookup. */
async function requestAndCachePackument(packageName: string): Promise<Packument | undefined> {
  const packument = await requestPackument(packageName);
  const cached = packumentCache.get(packageName);
  if (packument === undefined && cached !== undefined) {
    packumentCache.set(packageName, { ...cached, expiresAtMs: Date.now() + failedLookupTtlMs });
  }
  return packument;
}

function fetchPackument(packageName: string): Promise<Packument | undefined> {
  const cached = packumentCache.get(packageName);
  if (cached !== undefined && cached.expiresAtMs > Date.now()) return cached.packument;
  const packument = requestAndCachePackument(packageName);
  packumentCache.set(packageName, { packument, expiresAtMs: Date.now() + packumentTtlMs });
  return packument;
}

/** Runs `task` over `items` with at most `limit` in flight, keeping the input order. */
async function mapWithConcurrency<Item, Result>(
  items: ReadonlyArray<Item>,
  limit: number,
  task: (item: Item) => Promise<Result>,
): Promise<Array<Result>> {
  const results: Array<Result> = [];
  let nextIndex = 0;
  const worker = async (): Promise<void> => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      const item = items[index] as Item;
      results[index] = await task(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function parseVersion(text: string): Version | undefined {
  const match = /(\d+)(?:\.(\d+))?(?:\.(\d+))?/u.exec(text);
  if (match === null) return undefined;
  return {
    major: Number(match[1]),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0),
  };
}

function compareVersions(first: Version, second: Version): number {
  return first.major - second.major || first.minor - second.minor || first.patch - second.patch;
}

/**
 * Whether a manifest specifier resolves through the npm registry by version: a semver range such
 * as `^1.2.3`, `~1.2` or `>=2`, or a wildcard (`*`, `x`, empty) that only a lockfile pins down.
 * Tags, `workspace:`, `file:`, `link:`, git, URL and `npm:` alias specifiers are not measured.
 */
function isRegistryRange(specifier: string): boolean {
  if (['', '*', 'x', 'X'].includes(specifier.trim())) return true;
  return /^[\s^~<>=v]*\d/u.test(specifier) && !specifier.includes(':');
}

/**
 * The lowest version a range admits, read from the first comparator of each `||` alternative.
 * An alternative that starts with `<`, `<=` or `>` has no includable lower bound and is skipped,
 * so `<2.0.0` or `>1.0.0` alone yields `undefined` rather than an excluded version. A prerelease
 * suffix is kept, so the release date is looked up for the exact version.
 */
function lowerBoundOf(specifier: string): string | undefined {
  const bounds = specifier
    .split('||')
    .map((alternative) => {
      const trimmed = alternative.trim();
      const operator = /^[<>=^~]*/u.exec(trimmed)?.[0] ?? '';
      if (operator.startsWith('<') || operator === '>') return undefined;
      const versionText = trimmed.slice(operator.length).trimStart().replace(/^v/u, '');
      const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+)(-[\w.-]+)?)?/u.exec(versionText);
      if (match === null) return undefined;
      return `${match[1] ?? '0'}.${match[2] ?? '0'}.${match[3] ?? '0'}${match[4] ?? ''}`;
    })
    .filter((bound): bound is string => bound !== undefined);
  return bounds.toSorted((first, second) => {
    const firstVersion = parseVersion(first);
    const secondVersion = parseVersion(second);
    return firstVersion === undefined || secondVersion === undefined
      ? 0
      : compareVersions(firstVersion, secondVersion);
  })[0];
}

/** What the lockfile records for this project's own direct dependencies. */
interface DirectLockfileEntries {
  /** Exact installed version per dependency name. */
  readonly versions: ReadonlyMap<string, string>;
  /** Dependencies that resolve to a local workspace package rather than a registry release. */
  readonly workspaceNames: ReadonlySet<string>;
}

/**
 * Reads the importer's own lockfile entries (rather than every locked copy of a name), so a
 * nested, transitive copy cannot stand in for the direct dependency, and a dependency linked to
 * a local workspace is recognised even when it is declared with an ordinary semver range.
 */
function directLockfileEntries(
  lockfile: LockfileInfo,
  manifest: PackageJsonWithDependencies,
): DirectLockfileEntries {
  const versions = new Map<string, string>();
  const workspaceNames = new Set<string>();
  const graph = buildLockfileGraph(lockfile);
  if (graph === undefined) return { versions, workspaceNames };
  const importerPath = lockfile.isInMonorepoRoot ? lockfile.projectRelativePath : '';
  for (const [name, locator] of graph.resolveImporterDependencies(importerPath, manifest)) {
    const identifier = graph.toPackageIdentifier(locator);
    if (identifier === undefined) {
      workspaceNames.add(name);
    } else if (identifier.startsWith(`${name}@`)) {
      versions.set(name, identifier.slice(name.length + 1));
    }
  }
  return { versions, workspaceNames };
}

/**
 * The installed version of a direct dependency: its own lockfile entry when the lockfile records
 * the importer, else the highest locked version on the specifier's major line, else the highest
 * locked version, else the specifier's own lower bound when there is no lockfile entry.
 */
function resolveInstalledVersion(
  specifier: string,
  directVersion: string | undefined,
  lockedVersions: ReadonlyArray<string>,
): string | undefined {
  if (directVersion !== undefined) return directVersion;
  const lowerBound = lowerBoundOf(specifier);
  const lowerBoundMajor = lowerBound === undefined ? undefined : parseVersion(lowerBound)?.major;
  const locked = lockedVersions
    .map((text) => ({ text, version: parseVersion(text) }))
    .filter((entry): entry is { text: string; version: Version } => entry.version !== undefined)
    .toSorted((first, second) => compareVersions(second.version, first.version));
  const onMajorLine = locked.find((entry) => entry.version.major === lowerBoundMajor);
  return onMajorLine?.text ?? locked[0]?.text ?? lowerBound;
}

function directDependenciesOf(
  manifest: PackageJsonWithDependencies,
  includeDevelopment: boolean,
): Array<DirectDependency> {
  const byName = new Map<string, DirectDependency>();
  const add = (entries: unknown, isDevelopment: boolean): void => {
    if (typeof entries !== 'object' || entries === null) return;
    for (const [name, specifier] of Object.entries(entries as Readonly<Record<string, unknown>>)) {
      if (typeof specifier !== 'string' || !isRegistryRange(specifier) || byName.has(name)) {
        continue;
      }
      byName.set(name, { name, specifier, isDevelopment });
    }
  };
  add(manifest.dependencies, false);
  if (includeDevelopment) add(manifest.devDependencies, true);
  return [...byName.values()].toSorted((first, second) => first.name.localeCompare(second.name));
}

function measure(
  dependency: DirectDependency,
  installedVersion: string,
  packument: Packument,
): DependencyFreshness | undefined {
  const latestVersion = packument['dist-tags']?.['latest'];
  const installedTime = Date.parse(packument.time?.[installedVersion] ?? '');
  const latestTime = Date.parse(
    latestVersion === undefined ? '' : (packument.time?.[latestVersion] ?? ''),
  );
  const installed = parseVersion(installedVersion);
  const latest = latestVersion === undefined ? undefined : parseVersion(latestVersion);
  if (
    latestVersion === undefined ||
    installed === undefined ||
    latest === undefined ||
    Number.isNaN(installedTime) ||
    Number.isNaN(latestTime)
  ) {
    return undefined;
  }
  return {
    name: dependency.name,
    installedVersion,
    latestVersion,
    libyears: Math.max(0, (latestTime - installedTime) / millisecondsPerYear),
    majorsBehind: Math.max(0, latest.major - installed.major),
  };
}

/** 100 up to `target` total libyears, 0 from `max` on, linear in between. */
export function scoreForLibyears(totalLibyears: number, target: number, max: number): number {
  if (totalLibyears <= target) return 100;
  if (totalLibyears >= max) return 0;
  return Math.round((100 * (max - totalLibyears)) / (max - target));
}

function resolveThresholds(config: DependencyFreshnessConfig | undefined): {
  readonly target: number;
  readonly max: number;
} {
  const target = config?.targetLibyears ?? defaultTargetLibyears;
  const max = config?.maxLibyears ?? defaultMaxLibyears;
  // ConfigLoader already rejects an incompatible pair; a programmatic config falls back the same way.
  return max > target
    ? { target, max }
    : { target: defaultTargetLibyears, max: defaultMaxLibyears };
}

function formatLibyears(libyears: number): string {
  return libyears.toFixed(1);
}

function describeLag(freshness: DependencyFreshness): string {
  const plural = freshness.majorsBehind === 1 ? '' : 's';
  const majors =
    freshness.majorsBehind === 0
      ? ''
      : `${String(freshness.majorsBehind)} major version${plural} behind, `;
  return `${majors}${formatLibyears(freshness.libyears)} libyears (${freshness.installedVersion} → ${freshness.latestVersion})`;
}

export class DependencyFreshnessAspect implements AuditAspect {
  public readonly id = 'dependency-freshness' as AspectId;
  public readonly name = 'Dependency Freshness (libyear)';
  public readonly cacheTtlMs = timeDependentCacheTtlMs;
  public readonly cacheInputs: ReadonlyArray<AspectCacheInput> = ['lockfile'];

  public async run(context: AuditContext): Promise<AspectResult> {
    const manifest = await readPackageJson(context);
    if (manifest === undefined) {
      return createMissingPackageJsonResult(
        this.id,
        this.name,
        'A valid package.json is required to measure dependency freshness.',
      );
    }

    const config = context.config.dependencyFreshness;
    const lockfile = await findLockfile(context);
    const lockedPackages = lockfile === undefined ? undefined : extractLockfilePackages(lockfile);
    const direct: DirectLockfileEntries =
      lockfile === undefined
        ? { versions: new Map(), workspaceNames: new Set() }
        : directLockfileEntries(lockfile, manifest);
    // A dependency linked to a local workspace has no registry release to lag behind.
    const dependencies = directDependenciesOf(manifest, config?.scope !== 'production').filter(
      (dependency) => !direct.workspaceNames.has(dependency.name),
    );
    if (dependencies.length === 0) {
      return this.result(100, 'No registry dependencies to measure.', '', []);
    }

    const lockedVersionsByName = new Map<string, Array<string>>();
    for (const lockedPackage of lockedPackages ?? []) {
      const versions = lockedVersionsByName.get(lockedPackage.name) ?? [];
      versions.push(lockedPackage.version);
      lockedVersionsByName.set(lockedPackage.name, versions);
    }

    const sampled = dependencies.slice(0, maxRegistryLookups);
    const measurements = await mapWithConcurrency(
      sampled,
      registryConcurrency,
      async (dependency) => {
        const installedVersion = resolveInstalledVersion(
          dependency.specifier,
          direct.versions.get(dependency.name),
          lockedVersionsByName.get(dependency.name) ?? [],
        );
        if (installedVersion === undefined) return undefined;
        const packument = await fetchPackument(dependency.name);
        return packument === undefined
          ? undefined
          : measure(dependency, installedVersion, packument);
      },
    );
    const measured = measurements.filter(
      (freshness): freshness is DependencyFreshness => freshness !== undefined,
    );

    if (measured.length === 0) {
      return this.result(
        100,
        'Dependency freshness not measured: the npm registry was unreachable or returned no release dates.',
        `Tried ${String(sampled.length)} direct dependencies.`,
        [],
      );
    }

    const totalLibyears = measured.reduce((total, freshness) => total + freshness.libyears, 0);
    const totalMajorsBehind = measured.reduce(
      (total, freshness) => total + freshness.majorsBehind,
      0,
    );
    const { target, max } = resolveThresholds(config);
    const manifestContent = await context.readFile('package.json');

    const outdated = measured
      .filter((freshness) => freshness.libyears >= 1 || freshness.majorsBehind >= 1)
      .toSorted((first, second) => second.libyears - first.libyears);
    const issues: Array<AuditIssue> = outdated
      .slice(0, maxReportedDependencies)
      .map((freshness) => {
        const line = findLineOfJsonKey(manifestContent, freshness.name);
        return {
          severity: freshness.majorsBehind >= 2 || freshness.libyears >= 3 ? 'medium' : 'low',
          confidence: 'high',
          message: `'${freshness.name}' is ${describeLag(freshness)}`,
          filePath: 'package.json',
          ...(line === undefined ? {} : { line }),
          recommendation:
            freshness.majorsBehind === 0
              ? `Update '${freshness.name}' to ${freshness.latestVersion}.`
              : `Plan the upgrade of '${freshness.name}' to ${freshness.latestVersion}: read its changelog for breaking changes across the skipped major versions.`,
        } satisfies AuditIssue;
      });
    if (outdated.length > maxReportedDependencies) {
      issues.push({
        severity: 'info',
        message: `${String(outdated.length - maxReportedDependencies)} more outdated dependencies are not listed individually`,
        filePath: 'package.json',
      });
    }

    const unmeasured = sampled.length - measured.length;
    const skipped = dependencies.length - sampled.length;
    // Past the lookup cap the result is partial: the score uses the measured average libyears
    // extrapolated to every direct dependency, so omitted ones cannot count as up to date.
    const scoredLibyears =
      skipped > 0 ? (totalLibyears / measured.length) * (measured.length + skipped) : totalLibyears;
    const partialNote =
      skipped > 0
        ? ` Partial: ${String(skipped)} more direct dependencies were not looked up.`
        : '';
    if (skipped > 0) {
      issues.push({
        severity: 'info',
        message: `Partial measurement: ${String(skipped)} of ${String(dependencies.length)} direct dependencies were not looked up`,
        filePath: 'package.json',
        recommendation: `The score extrapolates the measured average (${formatLibyears(totalLibyears / measured.length)} libyears per dependency) to all ${String(dependencies.length)} direct dependencies.`,
      });
    }
    const detailLines = [
      `Total: ${formatLibyears(totalLibyears)} libyears and ${String(totalMajorsBehind)} major versions behind, across ${String(measured.length)} direct dependencies.`,
      `Score thresholds: 100 up to ${String(target)} libyears, 0 from ${String(max)} libyears.`,
      ...(unmeasured > 0
        ? [
            `${String(unmeasured)} dependencies could not be measured (registry lookup failed or no release date).`,
          ]
        : []),
      ...(skipped > 0
        ? [
            `${String(skipped)} dependencies beyond the first ${String(maxRegistryLookups)} were not looked up; the score uses an estimated ${formatLibyears(scoredLibyears)} libyears for all ${String(dependencies.length)}.`,
          ]
        : []),
      ...(lockedPackages === undefined
        ? [
            'No readable lockfile: installed versions are the lower bounds of the package.json ranges.',
          ]
        : []),
    ];

    return this.result(
      scoreForLibyears(scoredLibyears, target, max),
      `${formatLibyears(totalLibyears)} libyears behind across ${String(measured.length)} direct dependencies; ${String(outdated.length)} outdated.${partialNote}`,
      detailLines.map((line) => `- ${line}`).join('\n'),
      issues,
    );
  }

  private result(
    score: number,
    summary: string,
    details: string,
    issues: ReadonlyArray<AuditIssue>,
  ): AspectResult {
    return { aspectId: this.id, aspectName: this.name, score, summary, details, issues };
  }
}
