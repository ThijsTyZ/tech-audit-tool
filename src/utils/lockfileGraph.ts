import path from 'node:path';
import { parse as parseYaml } from 'yaml';

import { type LockfileInfo } from './lockfiles';

/** The dependency sections of a `package.json`, used for importers a lockfile does not describe. */
export interface ImporterManifest {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

/** The graph locators an importer's direct dependencies resolve to, split by dependency kind. */
export interface ImporterRoots {
  readonly production: ReadonlyArray<string>;
  readonly development: ReadonlyArray<string>;
  /** Number of direct dependencies the importer declares, whether or not they resolved. */
  readonly declaredCount: number;
}

/**
 * A resolved dependency graph, keyed by an exact per-lockfile locator (not just a bare package
 * name) so that two different installed versions/instances of the same name are never conflated
 * into a single graph node.
 */
export interface LockfileDependencyGraph {
  readonly edges: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Importer (workspace) paths the lockfile records, relative to the lockfile directory with
   * `''` for the root. Formats that do not record their importers only list the root.
   */
  readonly importerPaths: ReadonlyArray<string>;
  /**
   * Whether `importerPaths` lists every workspace. yarn.lock records no importers, so for yarn
   * only the root is known and the dependencies of the other workspaces cannot be walked.
   */
  readonly areImportersComplete: boolean;
  /**
   * Maps a root importer's direct dependency (its declared name and, for yarn, its exact
   * declared range) to the locator it resolves to.
   */
  readonly resolveRoot: (name: string, range: string) => string | undefined;
  /**
   * Resolves the direct dependencies of the importer at `importerPath` (`''` for the root).
   * npm and pnpm read them from the lockfile; yarn records no importers, so `manifest` (the
   * importer's own `package.json`) is used instead.
   */
  readonly resolveImporterRoots: (
    importerPath: string,
    manifest: ImporterManifest | undefined,
  ) => ImporterRoots;
  /**
   * Like `resolveImporterRoots`, but keeps each direct dependency's declared name: maps the
   * name to the locator it resolves to, leaving out the ones that do not resolve.
   */
  readonly resolveImporterDependencies: (
    importerPath: string,
    manifest: ImporterManifest | undefined,
  ) => ReadonlyMap<string, string>;
  /** Returns the `name@version` of a locator, or `undefined` for workspace/importer nodes. */
  readonly toPackageIdentifier: (locator: string) => string | undefined;
}

interface NpmLockfilePackageEntry {
  readonly version?: string;
  readonly resolved?: string;
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly peerDependenciesMeta?: Record<
    string,
    // eslint-disable-next-line @typescript-eslint/naming-convention -- mirrors the npm lockfile schema
    { readonly optional?: boolean } | undefined
  >;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- mirrors the npm lockfile schema
  readonly link?: boolean;
}

interface NpmLegacyDependencyEntry {
  readonly version?: string;
  readonly requires?: Record<string, string>;
  readonly dependencies?: Record<string, NpmLegacyDependencyEntry>;
}

interface NpmLockfileWithGraph {
  readonly packages?: Record<string, NpmLockfilePackageEntry>;
  readonly dependencies?: Record<string, NpmLegacyDependencyEntry>;
}

interface PnpmPackageEntry {
  readonly dependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
}

type PnpmImporterDependency = { readonly version?: string } | string;

interface PnpmImporter {
  readonly dependencies?: Record<string, PnpmImporterDependency>;
  readonly devDependencies?: Record<string, PnpmImporterDependency>;
  readonly optionalDependencies?: Record<string, PnpmImporterDependency>;
}

interface PnpmLockfileWithGraph extends PnpmImporter {
  // A package/snapshot key with no nested mapping parses as `null`.
  readonly packages?: Record<string, PnpmPackageEntry | null>;
  // Lockfile v9 moves the resolved dependency graph here; `packages` becomes metadata-only.
  readonly snapshots?: Record<string, PnpmPackageEntry | null>;
  readonly importers?: Record<string, PnpmImporter | null>;
}

interface YarnBlock {
  readonly descriptors: ReadonlyArray<string>;
  readonly resolvedVersion: string | undefined;
  readonly dependencyDescriptors: ReadonlyArray<string>;
}

const nodeModulesSegment = 'node_modules/';
const pnpmImporterLocatorPrefix = 'importer:';
const pnpmLinkPrefix = 'link:';
const emptyRoots: ImporterRoots = { production: [], development: [], declaredCount: 0 };

function addEdges(
  graph: Map<string, Set<string>>,
  locator: string,
  dependencyLocators: ReadonlyArray<string>,
): void {
  const edges = graph.get(locator) ?? new Set<string>();
  for (const dependencyLocator of dependencyLocators) edges.add(dependencyLocator);
  graph.set(locator, edges);
}

/** Resolves every entry of a dependency section, keeping only the ones that resolve. */
function resolveSection(
  section: Readonly<Record<string, string>> | undefined,
  resolve: (name: string, range: string) => string | undefined,
): ReadonlyArray<string> {
  return Object.entries(section ?? {})
    .map(([name, range]) => resolve(name, range))
    .filter((locator): locator is string => locator !== undefined);
}

function buildImporterRoots(
  sections: ImporterManifest,
  resolve: (name: string, range: string) => string | undefined,
): ImporterRoots {
  return {
    production: [
      ...resolveSection(sections.dependencies, resolve),
      ...resolveSection(sections.optionalDependencies, resolve),
    ],
    development: resolveSection(sections.devDependencies, resolve),
    declaredCount:
      Object.keys(sections.dependencies ?? {}).length +
      Object.keys(sections.optionalDependencies ?? {}).length +
      Object.keys(sections.devDependencies ?? {}).length,
  };
}

/** Maps each declared dependency name of `sections` to the locator it resolves to. */
function buildImporterDependencies(
  sections: ImporterManifest | undefined,
  resolve: (name: string, range: string) => string | undefined,
): ReadonlyMap<string, string> {
  const locators = new Map<string, string>();
  for (const section of [
    sections?.dependencies,
    sections?.optionalDependencies,
    sections?.devDependencies,
  ]) {
    for (const [name, range] of Object.entries(section ?? {})) {
      const locator = resolve(name, range);
      if (locator !== undefined && !locators.has(name)) locators.set(name, locator);
    }
  }
  return locators;
}

/**
 * Lists the directories Node would search for a dependency required from `fromPath`, nearest
 * first: each package directory along the `node_modules` chain, then the workspace directory
 * the chain starts in (if any), then the lockfile root.
 */
function npmAncestorPrefixes(fromPath: string): ReadonlyArray<string> {
  const prefixes: Array<string> = [''];
  const firstSegmentIndex = fromPath.startsWith(nodeModulesSegment)
    ? 0
    : fromPath.indexOf(`/${nodeModulesSegment}`);
  if (fromPath !== '' && firstSegmentIndex !== 0) {
    prefixes.push(firstSegmentIndex === -1 ? fromPath : fromPath.slice(0, firstSegmentIndex));
  }

  let index = fromPath.indexOf(nodeModulesSegment);
  while (index !== -1) {
    const nameStart = index + nodeModulesSegment.length;
    // A scoped name (`@scope/name`) spans one extra path segment.
    const scopeEnd = fromPath.startsWith('@', nameStart) ? fromPath.indexOf('/', nameStart) : -1;
    const nextSlash = fromPath.indexOf('/', scopeEnd === -1 ? nameStart : scopeEnd + 1);
    prefixes.push(nextSlash === -1 ? fromPath : fromPath.slice(0, nextSlash));
    index = fromPath.indexOf(nodeModulesSegment, nameStart);
  }

  return prefixes.toReversed();
}

/**
 * Resolves a dependency `name` required from `fromPath` the way Node's module resolution would:
 * the nearest `node_modules/<name>` starting at `fromPath` and walking up through each ancestor
 * directory to the lockfile root. This is what makes the npm graph precise — two unrelated
 * packages named `foo` at different nesting depths are genuinely different locators, and a
 * dependency on `foo` only ever resolves to the one that would actually load at runtime.
 * Workspace symlinks (`link: true`) resolve to the workspace directory they point at.
 */
function resolveNpmDependencyPath(
  fromPath: string,
  dependencyName: string,
  knownPaths: ReadonlySet<string>,
  linkTargets: ReadonlyMap<string, string>,
): string | undefined {
  for (const prefix of npmAncestorPrefixes(fromPath)) {
    const candidate =
      prefix === ''
        ? `${nodeModulesSegment}${dependencyName}`
        : `${prefix}/${nodeModulesSegment}${dependencyName}`;
    if (knownPaths.has(candidate)) return candidate;
    const linkTarget = linkTargets.get(candidate);
    if (linkTarget !== undefined) return knownPaths.has(linkTarget) ? linkTarget : undefined;
  }
  return undefined;
}

/** Derives the package name from an npm `packages` key such as `node_modules/a/node_modules/b`. */
function npmKeyToName(key: string): string | undefined {
  const lastIndex = key.lastIndexOf(nodeModulesSegment);
  if (lastIndex === -1) return undefined;
  const name = key.slice(lastIndex + nodeModulesSegment.length);
  return name === '' ? undefined : name;
}

function isNpmImporterPath(key: string): boolean {
  return !key.startsWith(nodeModulesSegment) && !key.includes(`/${nodeModulesSegment}`);
}

interface NpmNode {
  readonly version: string | undefined;
  readonly dependencyNames: ReadonlyArray<string>;
}

/** Flattens npm lockfile v1's nested `dependencies` tree into the same path-keyed shape v2/v3 use. */
function flattenLegacyNpmTree(
  dependencies: Record<string, NpmLegacyDependencyEntry>,
  parentPath: string,
  flattened: Map<string, NpmNode>,
): void {
  for (const [packageName, entry] of Object.entries(dependencies)) {
    const packagePath = `${parentPath}${nodeModulesSegment}${packageName}`;
    flattened.set(packagePath, {
      version: entry.version,
      dependencyNames: Object.keys(entry.requires ?? entry.dependencies ?? {}),
    });
    if (entry.dependencies !== undefined) {
      flattenLegacyNpmTree(entry.dependencies, `${packagePath}/`, flattened);
    }
  }
}

function collectNpmGraph(lockfileContent: string): LockfileDependencyGraph | undefined {
  let lockfile: NpmLockfileWithGraph;
  try {
    lockfile = JSON.parse(lockfileContent) as NpmLockfileWithGraph;
  } catch {
    return undefined;
  }

  const nodesByPath = new Map<string, NpmNode>();
  const linkTargets = new Map<string, string>();
  if (lockfile.packages !== undefined) {
    for (const [packagePath, entry] of Object.entries(lockfile.packages)) {
      if (entry.link === true) {
        if (typeof entry.resolved === 'string') linkTargets.set(packagePath, entry.resolved);
        continue;
      }
      nodesByPath.set(packagePath, {
        version: entry.version,
        dependencyNames: [
          ...Object.keys(entry.dependencies ?? {}),
          ...Object.keys(entry.optionalDependencies ?? {}),
          // npm 7+ installs required peers, so they belong to the package's closure.
          ...Object.keys(entry.peerDependencies ?? {}).filter(
            (peerName) => entry.peerDependenciesMeta?.[peerName]?.optional !== true,
          ),
        ],
      });
    }
  } else if (lockfile.dependencies !== undefined) {
    flattenLegacyNpmTree(lockfile.dependencies, '', nodesByPath);
  }
  // If neither shape is present, nodesByPath stays empty and the graph below is a harmless
  // no-op (every lookup naturally resolves to undefined).

  const knownPaths = new Set(nodesByPath.keys());
  const resolveFrom =
    (fromPath: string) =>
    (name: string): string | undefined =>
      resolveNpmDependencyPath(fromPath, name, knownPaths, linkTargets);

  const edges = new Map<string, Set<string>>();
  for (const [packagePath, node] of nodesByPath) {
    if (packagePath === '') continue; // the project root itself isn't a graph node
    const resolve = resolveFrom(packagePath);
    addEdges(
      edges,
      packagePath,
      node.dependencyNames
        .map((dependencyName) => resolve(dependencyName))
        .filter((target): target is string => target !== undefined),
    );
  }

  const importerPaths = [
    '',
    ...[...knownPaths].filter((key) => key !== '' && isNpmImporterPath(key)),
  ];

  return {
    edges,
    importerPaths,
    areImportersComplete: true,
    resolveRoot: resolveFrom(''),
    resolveImporterRoots: (importerPath, manifest): ImporterRoots => {
      const sections = lockfile.packages?.[importerPath] ?? manifest;
      return sections === undefined
        ? emptyRoots
        : buildImporterRoots(sections, resolveFrom(importerPath));
    },
    resolveImporterDependencies: (importerPath, manifest): ReadonlyMap<string, string> =>
      buildImporterDependencies(
        lockfile.packages?.[importerPath] ?? manifest,
        resolveFrom(importerPath),
      ),
    toPackageIdentifier: (locator): string | undefined => {
      const name = npmKeyToName(locator);
      const version = nodesByPath.get(locator)?.version;
      return name === undefined || version === undefined || version === ''
        ? undefined
        : `${name}@${version}`;
    },
  };
}

/** Strips yarn Berry's `npm:` protocol prefix so Classic and Berry ranges compare equal. */
function normalizeYarnRange(dependencyRange: string): string {
  return dependencyRange.startsWith('npm:') ? dependencyRange.slice(4) : dependencyRange;
}

function splitYarnDescriptor(
  descriptor: string,
): { readonly name: string; readonly range: string } | undefined {
  const atIndex = descriptor.indexOf('@', 1);
  if (atIndex <= 0) return undefined;
  return {
    name: descriptor.slice(0, atIndex),
    range: normalizeYarnRange(descriptor.slice(atIndex + 1)),
  };
}

/**
 * Consumes the `dependencies:`/`optionalDependencies:` sub-list starting right after `lines[startIndex]`
 * (the header line itself), returning the parsed `name@range` descriptors and the index of the
 * first line after the sub-list.
 */
function parseYarnDependencyList(
  lines: ReadonlyArray<string>,
  startIndex: number,
): { readonly dependencyDescriptors: ReadonlyArray<string>; readonly nextIndex: number } {
  const dependencyDescriptors: Array<string> = [];
  let index = startIndex;

  while (index < lines.length && /^ {4}\S/.test(lines[index] ?? '')) {
    // Classic: `    name "range"`. Berry: `    "name": "range"` (colon optional, quotes optional).
    const dependencyMatch = /^ {4}"?([^"\s:]+)"?:?\s+"?([^"\s]+)"?\s*$/.exec(lines[index] ?? '');
    if (dependencyMatch?.[1] !== undefined && dependencyMatch[2] !== undefined) {
      dependencyDescriptors.push(`${dependencyMatch[1]}@${normalizeYarnRange(dependencyMatch[2])}`);
    }
    index++;
  }

  return { dependencyDescriptors, nextIndex: index };
}

/**
 * Consumes one block's body (everything indented under a header line), returning its resolved
 * version and dependency descriptors plus the index of the first line after the block.
 */
function parseYarnBlockBody(
  lines: ReadonlyArray<string>,
  startIndex: number,
): {
  readonly resolvedVersion: string | undefined;
  readonly dependencyDescriptors: ReadonlyArray<string>;
  readonly nextIndex: number;
} {
  let resolvedVersion: string | undefined;
  let dependencyDescriptors: ReadonlyArray<string> = [];
  let index = startIndex;

  while (index < lines.length && (lines[index] ?? '').startsWith(' ')) {
    const bodyLine = lines[index] ?? '';

    const versionMatch = /^ {2}version:?\s+"?([^"\s]+)"?\s*$/.exec(bodyLine);
    if (versionMatch?.[1] !== undefined) {
      resolvedVersion = versionMatch[1];
      index++;
      continue;
    }

    if (/^ {2}(?:dependencies|optionalDependencies):\s*$/.test(bodyLine)) {
      const parsed = parseYarnDependencyList(lines, index + 1);
      dependencyDescriptors = [...dependencyDescriptors, ...parsed.dependencyDescriptors];
      index = parsed.nextIndex;
      continue;
    }

    index++;
  }

  return { resolvedVersion, dependencyDescriptors, nextIndex: index };
}

/**
 * Parses a yarn.lock into blocks. Handles both Classic (`name "range"`, unquoted headers,
 * space-separated dependency lines) and Berry (`"name@npm:range":`, colon-separated dependency
 * lines) syntax.
 */
function parseYarnBlocks(lockfileContent: string): ReadonlyArray<YarnBlock> {
  const blocks: Array<YarnBlock> = [];
  const lines = lockfileContent.split('\n');
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';

    if (line.startsWith('#') || line.trim() === '' || line.startsWith(' ')) {
      index++;
      continue;
    }
    if (!line.trimEnd().endsWith(':')) {
      index++;
      continue;
    }

    const headerLine = line.trimEnd().slice(0, -1);
    const descriptors = headerLine
      .split(', ')
      .map((descriptor) => descriptor.replaceAll('"', '').trim());

    const body = parseYarnBlockBody(lines, index + 1);
    index = body.nextIndex;

    if (descriptors.some((descriptor) => descriptor.startsWith('__metadata'))) {
      continue;
    }

    blocks.push({
      descriptors,
      resolvedVersion: body.resolvedVersion,
      dependencyDescriptors: body.dependencyDescriptors,
    });
  }

  return blocks;
}

function collectYarnGraph(lockfileContent: string): LockfileDependencyGraph {
  const blocks = parseYarnBlocks(lockfileContent);

  const descriptorToLocator = new Map<string, string>();
  for (const block of blocks) {
    if (block.resolvedVersion === undefined) continue;
    for (const descriptor of block.descriptors) {
      const parsed = splitYarnDescriptor(descriptor);
      if (parsed === undefined) continue;
      descriptorToLocator.set(
        `${parsed.name}@${parsed.range}`,
        `${parsed.name}@${block.resolvedVersion}`,
      );
    }
  }

  const edges = new Map<string, Set<string>>();
  for (const block of blocks) {
    if (block.resolvedVersion === undefined) continue;
    const targets = block.dependencyDescriptors
      .map((dependencyDescriptor) => descriptorToLocator.get(dependencyDescriptor))
      .filter((target): target is string => target !== undefined);

    for (const descriptor of block.descriptors) {
      const parsed = splitYarnDescriptor(descriptor);
      if (parsed === undefined) continue;
      addEdges(edges, `${parsed.name}@${block.resolvedVersion}`, targets);
    }
  }

  const resolveRoot = (name: string, range: string): string | undefined =>
    descriptorToLocator.get(`${name}@${normalizeYarnRange(range)}`);

  return {
    edges,
    // yarn.lock records no importers with a dependency-kind split, so only the root is known.
    importerPaths: [''],
    areImportersComplete: false,
    resolveRoot,
    resolveImporterRoots: (_importerPath, manifest): ImporterRoots =>
      manifest === undefined ? emptyRoots : buildImporterRoots(manifest, resolveRoot),
    resolveImporterDependencies: (_importerPath, manifest): ReadonlyMap<string, string> =>
      buildImporterDependencies(manifest, resolveRoot),
    toPackageIdentifier: (locator): string | undefined => locator,
  };
}

function stripPnpmPeerSuffix(version: string): string {
  return version.replace(/(?:\([^()]*\))+$/, '');
}

/**
 * Splits a pnpm package key into name and version. Handles the leading slash of v5/v6
 * keys, the `/name/1.0.0` separator of v5 with its `_peer@2.0.0` suffix, and any number of
 * trailing peer-dependency suffixes such as `foo@1.0.0(bar@2.0.0)(baz@3.0.0)`.
 */
export function parsePnpmKey(
  key: string,
): { readonly name: string; readonly version: string } | undefined {
  const normalizedKey = key.startsWith('/') ? key.slice(1) : key;
  const withoutPeerSuffix = stripPnpmPeerSuffix(normalizedKey);
  const match = /^((?:@[^/@]+\/)?[^/@]+)([@/])(.+)$/.exec(withoutPeerSuffix);
  if (match?.[1] === undefined || match[3] === undefined) return undefined;
  // v5 keys (`/name/1.0.0_peer@2.0.0`) append peers after an underscore, which semver never uses.
  const version = match[2] === '/' ? (match[3].split('_', 1)[0] ?? match[3]) : match[3];
  return { name: match[1], version };
}

/** pnpm keys importers by POSIX path with `.` for the root; this module uses `''` for the root. */
function toPnpmImporterKey(importerPath: string): string {
  return importerPath === '' ? '.' : importerPath;
}

function fromPnpmImporterKey(importerKey: string): string {
  return importerKey === '.' ? '' : importerKey;
}

function toPnpmVersions(
  section: Record<string, PnpmImporterDependency> | undefined,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(section ?? {}).map(([name, entry]) => [
      name,
      typeof entry === 'string' ? entry : (entry.version ?? ''),
    ]),
  );
}

function toPnpmImporterSections(importer: PnpmImporter): ImporterManifest {
  return {
    dependencies: toPnpmVersions(importer.dependencies),
    devDependencies: toPnpmVersions(importer.devDependencies),
    optionalDependencies: toPnpmVersions(importer.optionalDependencies),
  };
}

function collectPnpmGraph(lockfileContent: string): LockfileDependencyGraph | undefined {
  let lockfile: PnpmLockfileWithGraph | null;
  try {
    lockfile = parseYaml(lockfileContent) as PnpmLockfileWithGraph | null;
  } catch {
    return undefined;
  }

  // Lockfile v9 moved the resolved dependency graph into `snapshots`; `packages` there is
  // metadata-only. Older lockfile versions (v5/v6) keep dependencies directly under `packages`.
  const entriesByKey = lockfile?.snapshots ?? lockfile?.packages ?? {};

  // Single-project v5/v6 lockfiles carry the root importer's sections at the top level.
  const importersByKey = new Map<string, PnpmImporter>();
  if (lockfile?.importers === undefined) {
    if (lockfile !== null) importersByKey.set('.', lockfile);
  } else {
    for (const [key, importer] of Object.entries(lockfile.importers)) {
      importersByKey.set(key, importer ?? {});
    }
  }

  const locatorByNameVersion = new Map<string, string>();
  for (const key of Object.keys(entriesByKey)) {
    const parsed = parsePnpmKey(key);
    if (parsed === undefined) continue;
    locatorByNameVersion.set(`${parsed.name}@${parsed.version}`, key);
  }

  const resolveFrom =
    (importerKey: string) =>
    (name: string, version: string): string | undefined => {
      if (version.startsWith(pnpmLinkPrefix)) {
        const target = path.posix.normalize(
          path.posix.join(importerKey, version.slice(pnpmLinkPrefix.length)),
        );
        return importersByKey.has(target) ? `${pnpmImporterLocatorPrefix}${target}` : undefined;
      }
      // Keys carry the peer suffix (v9 `name@1.0.0(peer@2.0.0)`, v6 with a leading slash, v5
      // `/name/1.0.0_peer@2.0.0`), so an exact match picks the right peer variant.
      const exactKey = [`${name}@${version}`, `/${name}@${version}`, `/${name}/${version}`].find(
        (candidate) => candidate in entriesByKey,
      );
      if (exactKey !== undefined) return exactKey;
      return locatorByNameVersion.get(`${name}@${stripPnpmPeerSuffix(version)}`);
    };

  const edges = new Map<string, Set<string>>();
  const resolveFromRoot = resolveFrom('.');
  for (const [key, entry] of Object.entries(entriesByKey)) {
    const dependencyEntries = { ...entry?.dependencies, ...entry?.optionalDependencies };
    addEdges(
      edges,
      key,
      resolveSection(dependencyEntries, (name, version) => resolveFromRoot(name, version)),
    );
  }

  // A workspace reached through a `link:` dependency contributes its own production closure.
  for (const [importerKey, importer] of importersByKey) {
    const sections = toPnpmImporterSections(importer);
    addEdges(edges, `${pnpmImporterLocatorPrefix}${importerKey}`, [
      ...resolveSection(sections.dependencies, resolveFrom(importerKey)),
      ...resolveSection(sections.optionalDependencies, resolveFrom(importerKey)),
    ]);
  }

  const rootSections = toPnpmImporterSections(importersByKey.get('.') ?? {});

  return {
    edges,
    importerPaths: [...importersByKey.keys()].map((key) => fromPnpmImporterKey(key)),
    areImportersComplete: true,
    resolveRoot: (name): string | undefined => {
      const version =
        rootSections.dependencies?.[name] ?? rootSections.optionalDependencies?.[name];
      return version === undefined ? undefined : resolveFromRoot(name, version);
    },
    resolveImporterRoots: (importerPath, manifest): ImporterRoots => {
      const importerKey = toPnpmImporterKey(importerPath);
      const importer = importersByKey.get(importerKey);
      if (importer !== undefined) {
        return buildImporterRoots(toPnpmImporterSections(importer), resolveFrom(importerKey));
      }
      // A stale lockfile without this importer: report the manifest's declared dependencies
      // as unresolved rather than claiming the importer has none.
      return manifest === undefined ? emptyRoots : buildImporterRoots(manifest, () => undefined);
    },
    resolveImporterDependencies: (importerPath, _manifest): ReadonlyMap<string, string> => {
      const importerKey = toPnpmImporterKey(importerPath);
      const importer = importersByKey.get(importerKey);
      return importer === undefined
        ? new Map()
        : buildImporterDependencies(toPnpmImporterSections(importer), resolveFrom(importerKey));
    },
    toPackageIdentifier: (locator): string | undefined => {
      if (locator.startsWith(pnpmImporterLocatorPrefix)) return undefined;
      const parsed = parsePnpmKey(locator);
      return parsed === undefined ? undefined : `${parsed.name}@${parsed.version}`;
    },
  };
}

/**
 * Builds the resolved dependency graph of a lockfile (npm v1/v2/v3, yarn Classic and Berry,
 * pnpm v5/v6/v9). Returns `undefined` when the lockfile cannot be parsed.
 */
export function buildLockfileGraph(lockfile: LockfileInfo): LockfileDependencyGraph | undefined {
  switch (lockfile.type) {
    case 'npm': {
      return collectNpmGraph(lockfile.content);
    }
    case 'yarn': {
      return collectYarnGraph(lockfile.content);
    }
    case 'pnpm': {
      return collectPnpmGraph(lockfile.content);
    }
    default: {
      return undefined;
    }
  }
}

/** Collects every locator reachable from `roots`, the roots themselves included. */
export function collectReachableLocators(
  graph: LockfileDependencyGraph,
  roots: Iterable<string>,
): ReadonlySet<string> {
  const reachable = new Set<string>(roots);
  const pending = [...reachable];
  let current = pending.pop();
  while (current !== undefined) {
    for (const dependencyLocator of graph.edges.get(current) ?? []) {
      if (reachable.has(dependencyLocator)) continue;
      reachable.add(dependencyLocator);
      pending.push(dependencyLocator);
    }
    current = pending.pop();
  }
  return reachable;
}

/** Maps reachable locators to their `name@version` identifiers, dropping workspace nodes. */
export function toPackageIdentifiers(
  graph: LockfileDependencyGraph,
  locators: Iterable<string>,
): ReadonlySet<string> {
  const identifiers = new Set<string>();
  for (const locator of locators) {
    const identifier = graph.toPackageIdentifier(locator);
    if (identifier !== undefined) identifiers.add(identifier);
  }
  return identifiers;
}
