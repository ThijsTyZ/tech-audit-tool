import { parse as parseYaml } from 'yaml';

import { type LockfileInfo } from './lockfiles';

/**
 * A single package resolved to an exact version by a lockfile. This is the raw material
 * for an SBOM: unlike `package.json`, a lockfile records the versions that are actually
 * installed, including transitive dependencies.
 */
export interface ResolvedPackage {
  readonly name: string;
  readonly version: string;
  readonly license: string | undefined;
  /**
   * Whether the package is only needed for development. `undefined` means the lockfile
   * format does not record it (yarn, and pnpm v9), so callers must not assert a scope
   * rather than guess one.
   */
  readonly isDevelopmentOnly: boolean | undefined;
}

interface NpmLockfileEntry {
  readonly version?: string;
  readonly license?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- mirrors the npm lockfile schema
  readonly dev?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- mirrors the npm lockfile schema
  readonly link?: boolean;
}

interface NpmLegacyEntry {
  readonly version?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- mirrors the npm lockfile schema
  readonly dev?: boolean;
  readonly dependencies?: Record<string, NpmLegacyEntry>;
}

interface NpmLockfile {
  readonly packages?: Record<string, NpmLockfileEntry>;
  readonly dependencies?: Record<string, NpmLegacyEntry>;
}

interface PnpmLockfileEntry {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- mirrors the pnpm lockfile schema
  readonly dev?: boolean;
}

interface PnpmLockfile {
  // A package key with no nested mapping parses as `null`.
  readonly packages?: Record<string, PnpmLockfileEntry | null>;
}

const nodeModulesSegment = 'node_modules/';

/**
 * Checks that a value is a non-null, non-array object. Deliberately returns a plain
 * boolean rather than a type predicate, so it can guard values that already carry a
 * precise lockfile-schema type without widening them to `Record<string, unknown>`.
 */
function isObjectValue(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Derives the package name from an npm lockfile `packages` key such as
 * `node_modules/a/node_modules/b` (nested install) — the name is whatever follows the
 * last `node_modules/` segment.
 */
function npmKeyToName(key: string): string | undefined {
  const lastIndex = key.lastIndexOf(nodeModulesSegment);
  if (lastIndex === -1) {
    return undefined;
  }
  const name = key.slice(lastIndex + nodeModulesSegment.length);
  return name === '' ? undefined : name;
}

function collectNpmLegacyPackages(
  entries: Record<string, NpmLegacyEntry>,
  collected: Array<ResolvedPackage>,
): void {
  for (const [name, entry] of Object.entries(entries)) {
    if (!isObjectValue(entry)) {
      continue;
    }
    const { version, dependencies } = entry;
    if (typeof version === 'string' && version !== '') {
      collected.push({
        name,
        version,
        license: undefined,
        isDevelopmentOnly: entry.dev === true,
      });
    }
    if (dependencies !== undefined && isObjectValue(dependencies)) {
      collectNpmLegacyPackages(dependencies, collected);
    }
  }
}

function collectNpmPackages(lockfileContent: string): ReadonlyArray<ResolvedPackage> | undefined {
  let lockfile: unknown;
  try {
    lockfile = JSON.parse(lockfileContent);
  } catch {
    return undefined;
  }
  if (!isObjectValue(lockfile)) {
    return undefined;
  }

  const typedLockfile = lockfile as NpmLockfile;
  const collected: Array<ResolvedPackage> = [];
  const { packages, dependencies } = typedLockfile;

  if (packages !== undefined && isObjectValue(packages)) {
    for (const [key, entry] of Object.entries(packages)) {
      if (!isObjectValue(entry) || entry.link === true) {
        continue;
      }
      const { version, license } = entry;
      const name = npmKeyToName(key);
      if (name === undefined || typeof version !== 'string' || version === '') {
        continue;
      }
      collected.push({
        name,
        version,
        license: typeof license === 'string' ? license : undefined,
        isDevelopmentOnly: entry.dev === true,
      });
    }
  }

  // Lockfile v1 has no `packages` map; the resolved tree lives under `dependencies`.
  if (collected.length === 0 && dependencies !== undefined && isObjectValue(dependencies)) {
    collectNpmLegacyPackages(dependencies, collected);
  }

  return collected;
}

/** Strips yarn Berry's `npm:` protocol prefix from a descriptor range. */
function stripYarnProtocol(range: string): string {
  return range.startsWith('npm:') ? range.slice(4) : range;
}

function yarnDescriptorToName(descriptor: string): string | undefined {
  const atIndex = descriptor.indexOf('@', 1);
  if (atIndex <= 0) {
    return undefined;
  }
  return descriptor.slice(0, atIndex);
}

/**
 * Parses a yarn.lock (Classic `version "1.2.3"` and Berry `version: 1.2.3` alike) into
 * resolved packages. Yarn lockfiles carry neither license nor dev/production metadata, so
 * both are left undefined for callers to fill in or leave unasserted.
 */
function collectYarnPackages(lockfileContent: string): ReadonlyArray<ResolvedPackage> {
  const collected: Array<ResolvedPackage> = [];
  const lines = lockfileContent.split('\n');
  let headerDescriptors: ReadonlyArray<string> = [];

  for (const line of lines) {
    if (line.startsWith('#') || line.trim() === '') {
      continue;
    }

    if (!line.startsWith(' ')) {
      const headerLine = line.trimEnd();
      headerDescriptors = headerLine.endsWith(':')
        ? headerLine
            .slice(0, -1)
            .split(', ')
            .map((descriptor) => descriptor.replaceAll('"', '').trim())
        : [];
      continue;
    }

    const versionMatch = /^\s{2,}"?version"?:?\s+"?([^"\s]+)"?\s*$/.exec(line);
    if (versionMatch?.[1] === undefined || headerDescriptors.length === 0) {
      continue;
    }

    for (const descriptor of headerDescriptors) {
      if (descriptor.startsWith('__metadata')) {
        continue;
      }
      const name = yarnDescriptorToName(stripYarnProtocol(descriptor));
      if (name !== undefined) {
        collected.push({
          name,
          version: versionMatch[1],
          license: undefined,
          // yarn.lock records no dev/production split; leave the scope unknown.
          isDevelopmentOnly: undefined,
        });
      }
    }
    headerDescriptors = [];
  }

  return collected;
}

/**
 * Splits a pnpm package key into name and version. Handles the leading slash of v5/v6
 * keys, the `/name/1.0.0` separator of v5, and any number of trailing peer-dependency
 * suffixes such as `foo@1.0.0(bar@2.0.0)(baz@3.0.0)`.
 */
function parsePnpmKey(
  key: string,
): { readonly name: string; readonly version: string } | undefined {
  const normalizedKey = key.startsWith('/') ? key.slice(1) : key;
  const withoutPeerSuffix = normalizedKey.replace(/(?:\([^()]*\))+$/, '');
  const match = /^((?:@[^/@]+\/)?[^/@]+)[@/](.+)$/.exec(withoutPeerSuffix);
  if (match?.[1] === undefined || match[2] === undefined) {
    return undefined;
  }
  return { name: match[1], version: match[2] };
}

function collectPnpmPackages(lockfileContent: string): ReadonlyArray<ResolvedPackage> | undefined {
  let lockfile: unknown;
  try {
    lockfile = parseYaml(lockfileContent) as unknown;
  } catch {
    return undefined;
  }
  if (!isObjectValue(lockfile)) {
    return undefined;
  }

  const { packages } = lockfile as PnpmLockfile;
  if (packages === undefined || !isObjectValue(packages)) {
    return undefined;
  }

  // Lockfile v9 dropped the per-package `dev` flag (root dependency kinds moved to
  // `importers`), so scope is only known when at least one entry still carries the flag.
  const hasDevelopmentFlags = Object.values(packages).some((entry) => entry?.dev !== undefined);

  const collected: Array<ResolvedPackage> = [];
  for (const [key, entry] of Object.entries(packages)) {
    const parsed = parsePnpmKey(key);
    if (parsed === undefined) {
      continue;
    }
    collected.push({
      name: parsed.name,
      version: parsed.version,
      license: undefined,
      isDevelopmentOnly: hasDevelopmentFlags ? entry !== null && entry.dev === true : undefined,
    });
  }

  return collected;
}

/**
 * Merges the dev scope of two entries for the same `name@version`: a package installed
 * for production anywhere is a production dependency, and an unknown scope stays unknown
 * only when neither entry knows better.
 */
function mergeDevelopmentScope(
  first: boolean | undefined,
  second: boolean | undefined,
): boolean | undefined {
  if (first === false || second === false) {
    return false;
  }
  if (first === undefined && second === undefined) {
    return undefined;
  }
  return true;
}

/**
 * Extracts every package a lockfile resolves to an exact version, deduplicated by
 * `name@version`. A package that appears as both a dev and a production dependency is
 * kept as a production dependency.
 *
 * Returns `undefined` when the lockfile cannot be parsed, so callers can tell a
 * malformed lockfile apart from one that genuinely resolves no dependencies.
 */
export function extractLockfilePackages(
  lockfile: LockfileInfo,
): ReadonlyArray<ResolvedPackage> | undefined {
  let collected: ReadonlyArray<ResolvedPackage> | undefined;
  switch (lockfile.type) {
    case 'npm': {
      collected = collectNpmPackages(lockfile.content);
      break;
    }
    case 'yarn': {
      collected = collectYarnPackages(lockfile.content);
      break;
    }
    case 'pnpm': {
      collected = collectPnpmPackages(lockfile.content);
      break;
    }
    default: {
      collected = undefined;
      break;
    }
  }

  if (collected === undefined) {
    return undefined;
  }

  const byIdentifier = new Map<string, ResolvedPackage>();
  for (const resolvedPackage of collected) {
    const identifier = `${resolvedPackage.name}@${resolvedPackage.version}`;
    const existing = byIdentifier.get(identifier);
    if (existing === undefined) {
      byIdentifier.set(identifier, resolvedPackage);
      continue;
    }
    byIdentifier.set(identifier, {
      name: existing.name,
      version: existing.version,
      license: existing.license ?? resolvedPackage.license,
      isDevelopmentOnly: mergeDevelopmentScope(
        existing.isDevelopmentOnly,
        resolvedPackage.isDevelopmentOnly,
      ),
    });
  }

  return [...byIdentifier.values()].toSorted((first, second) =>
    `${first.name}@${first.version}`.localeCompare(`${second.name}@${second.version}`),
  );
}
