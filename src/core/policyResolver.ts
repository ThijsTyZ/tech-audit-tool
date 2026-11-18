import path from 'node:path';

import { type ProjectFileReader, readFromWorkingTree } from './projectFileReader';
import { type AuditConfig } from '../types';

/** Hard cap on `extends` nesting depth, guarding against pathological chains. */
const maxExtendsDepth = 10;

/** The bare-package fallback file looked for at a policy package's root. */
const packagePolicyFileName = '.techauditrc.json';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Deep-merges two config-shaped objects. Plain objects are merged recursively;
 * arrays and primitives from `override` replace the corresponding value in
 * `base`. `undefined` values in `override` are ignored so an absent key never
 * clears an inherited one.
 */
function deepMerge(
  base: Readonly<Record<string, unknown>>,
  override: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };

  for (const [key, overrideValue] of Object.entries(override)) {
    if (overrideValue === undefined) {
      continue;
    }

    const baseValue = result[key];
    result[key] =
      isPlainObject(baseValue) && isPlainObject(overrideValue)
        ? deepMerge(baseValue, overrideValue)
        : overrideValue;
  }

  return result;
}

async function fileExists(candidate: string, readFile: ProjectFileReader): Promise<boolean> {
  try {
    await readFile(candidate);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves a single `extends` entry to an absolute path to an existing policy
 * file, or `undefined` when nothing matches. Relative and absolute paths are
 * resolved as-is (with a `.json` suffix tried as a fallback); a bare specifier
 * is treated as an npm package and resolved from `<projectRoot>/node_modules`.
 */
async function resolveExtendsEntry(
  entry: string,
  fromDirectory: string,
  projectRoot: string,
  readFile: ProjectFileReader,
): Promise<string | undefined> {
  const candidates: Array<string> = [];

  if (path.isAbsolute(entry)) {
    candidates.push(entry);
  } else if (entry.startsWith('.')) {
    candidates.push(path.resolve(fromDirectory, entry));
  } else {
    const packageRoot = path.join(projectRoot, 'node_modules', entry);
    if (entry.endsWith('.json')) {
      candidates.push(path.join(projectRoot, 'node_modules', entry));
    } else {
      candidates.push(path.join(packageRoot, packagePolicyFileName));
    }
  }

  const withJsonFallback = candidates.flatMap((candidate) =>
    candidate.endsWith('.json') ? [candidate] : [candidate, `${candidate}.json`],
  );

  for (const candidate of withJsonFallback) {
    if (await fileExists(candidate, readFile)) {
      return path.resolve(candidate);
    }
  }

  return undefined;
}

async function resolveRecursive(
  rawConfig: AuditConfig,
  fromDirectory: string,
  projectRoot: string,
  configLabel: string,
  visited: Set<string>,
  depth: number,
  readFile: ProjectFileReader,
): Promise<AuditConfig> {
  const { extends: extendsField, ...ownConfig } = rawConfig;

  if (extendsField === undefined) {
    return ownConfig;
  }

  if (depth >= maxExtendsDepth) {
    console.warn(
      `Warning: "extends" nesting exceeds ${maxExtendsDepth} levels (at ${configLabel}). ` +
        `Ignoring deeper policies.`,
    );
    return ownConfig;
  }

  const entries = Array.isArray(extendsField) ? extendsField : [extendsField];
  let merged: Record<string, unknown> = {};

  for (const entry of entries) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      console.warn(
        `Warning: Invalid "extends" entry ${JSON.stringify(entry)} in ${configLabel}. ` +
          `Expected a non-empty string.`,
      );
      continue;
    }

    const target = await resolveExtendsEntry(entry, fromDirectory, projectRoot, readFile);
    if (target === undefined) {
      console.warn(
        `Warning: Could not resolve "extends" policy "${entry}" referenced from ${configLabel}. ` +
          `Skipping it.`,
      );
      continue;
    }

    if (visited.has(target)) {
      console.warn(
        `Warning: Circular "extends" reference to "${entry}" from ${configLabel}. Skipping it.`,
      );
      continue;
    }
    visited.add(target);

    let baseRaw: AuditConfig;
    try {
      baseRaw = JSON.parse(await readFile(target)) as AuditConfig;
    } catch (error) {
      console.warn(`Warning: Failed to read "extends" policy at ${target}:`, error);
      continue;
    }

    const baseResolved = await resolveRecursive(
      baseRaw,
      path.dirname(target),
      projectRoot,
      target,
      visited,
      depth + 1,
      readFile,
    );
    merged = deepMerge(merged, baseResolved as Readonly<Record<string, unknown>>);
  }

  return deepMerge(merged, ownConfig as Readonly<Record<string, unknown>>) as AuditConfig;
}

/**
 * Applies layered policy resolution to a freshly parsed config: any `extends`
 * chain is loaded and deep-merged (org defaults first, this repo's file last and
 * winning) before validation and profile merging run on the result. The returned
 * config never carries an `extends` key.
 */
export async function resolveLayeredConfig(
  rawConfig: AuditConfig,
  configPath: string,
  projectRoot: string,
  readFile: ProjectFileReader = readFromWorkingTree,
): Promise<AuditConfig> {
  const resolvedConfigPath = path.resolve(configPath);
  const visited = new Set<string>([resolvedConfigPath]);

  return resolveRecursive(
    rawConfig,
    path.dirname(resolvedConfigPath),
    projectRoot,
    configPath,
    visited,
    0,
    readFile,
  );
}
