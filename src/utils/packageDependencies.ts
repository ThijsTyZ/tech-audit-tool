import { type AspectId, type AspectResult, type AuditContext } from '../types';

export interface PackageJsonWithDependencies {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
}

const dependencySections = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Reads and parses the project's package.json. Returns undefined when the file is
 * missing, unreadable, or does not contain a JSON object (e.g. the valid JSON texts
 * `null` or `[]`), so aspects can report a graceful "missing or invalid" result
 * instead of crashing on property access later.
 */
export async function readPackageJson(
  context: AuditContext,
): Promise<PackageJsonWithDependencies | undefined> {
  try {
    const parsed: unknown = JSON.parse(await context.readFile('package.json'));
    return isPlainObject(parsed) ? (parsed as PackageJsonWithDependencies) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Standard failure result for aspects that cannot run without a valid package.json.
 */
export function createMissingPackageJsonResult(
  aspectId: AspectId,
  aspectName: string,
  details: string,
): AspectResult {
  return {
    aspectId,
    aspectName,
    score: 0,
    summary: 'Could not read package.json.',
    details,
    issues: [
      {
        severity: 'critical',
        message: 'Missing or invalid package.json',
        recommendation: 'Ensure the project contains a valid package.json file.',
      },
    ],
  };
}

export function getAllDependencyNames(
  packageJson: PackageJsonWithDependencies,
): ReadonlyArray<string> {
  return dependencySections.flatMap((section) => {
    const sectionValue: unknown = packageJson[section];
    // Guard against malformed sections (e.g. an array), whose numeric keys are not names.
    return isPlainObject(sectionValue) ? Object.keys(sectionValue) : [];
  });
}

/**
 * Filters SDK-style descriptors to those whose dependencyPrefixes match one of the
 * installed dependency names.
 */
export function filterByDependencyPrefixes<
  T extends { readonly dependencyPrefixes: ReadonlyArray<string> },
>(items: ReadonlyArray<T>, dependencyNames: ReadonlyArray<string>): ReadonlyArray<T> {
  return items.filter((item) =>
    dependencyNames.some((dependencyName) =>
      item.dependencyPrefixes.some((prefix) => dependencyName.startsWith(prefix)),
    ),
  );
}
