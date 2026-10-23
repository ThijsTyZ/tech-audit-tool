import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { type AspectId, type Severity } from '../types';

/** Name of the annotation file inside each fixture directory. */
export const fixtureManifestFileName = 'expected.json';

/** Sub-directory of a fixture that holds the mini project the aspects run on. */
export const fixtureProjectDirectoryName = 'project';

const severities: ReadonlySet<string> = new Set<Severity>([
  'info',
  'low',
  'medium',
  'high',
  'critical',
]);

/**
 * One annotated, known issue in a fixture. An expected issue matches a reported
 * issue of the same aspect when every given criterion holds: same `file`, a
 * `line` within the matcher's tolerance, and a message containing `messageIncludes`.
 */
export interface ExpectedIssue {
  readonly aspect: AspectId;
  readonly file?: string;
  readonly line?: number;
  readonly severity?: Severity;
  readonly messageIncludes?: string;
  readonly note?: string;
}

export interface EvalFixture {
  readonly name: string;
  readonly description: string;
  /** Absolute path of the fixture's mini project. */
  readonly projectDirectory: string;
  /** Aspects evaluated on this fixture; issues they report beyond `issues` are false positives. */
  readonly aspects: ReadonlyArray<AspectId>;
  readonly issues: ReadonlyArray<ExpectedIssue>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptionalString(
  record: Readonly<Record<string, unknown>>,
  key: string,
  where: string,
): string | undefined {
  const value = record[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${where}: "${key}" must be a non-empty string`);
  }
  return value;
}

function parseExpectedIssue(
  value: unknown,
  aspects: ReadonlySet<string>,
  where: string,
): ExpectedIssue {
  if (!isRecord(value)) throw new Error(`${where}: must be an object`);

  const aspect = readOptionalString(value, 'aspect', where);
  if (aspect === undefined) throw new Error(`${where}: "aspect" is required`);
  if (!aspects.has(aspect)) {
    throw new Error(`${where}: aspect "${aspect}" is not listed in the fixture's "aspects"`);
  }

  const file = readOptionalString(value, 'file', where);
  const messageIncludes = readOptionalString(value, 'messageIncludes', where);
  const note = readOptionalString(value, 'note', where);
  const severity = readOptionalString(value, 'severity', where);
  if (severity !== undefined && !severities.has(severity)) {
    throw new Error(`${where}: unknown severity "${severity}"`);
  }

  const { line } = value;
  if (line !== undefined && (typeof line !== 'number' || !Number.isInteger(line) || line < 1)) {
    throw new Error(`${where}: "line" must be a positive integer`);
  }
  if (line !== undefined && file === undefined) {
    throw new Error(`${where}: "line" requires "file"`);
  }
  if (file === undefined && messageIncludes === undefined) {
    throw new Error(`${where}: needs "file" or "messageIncludes" to be matchable`);
  }

  return {
    aspect: aspect as AspectId,
    ...(file === undefined ? {} : { file: file.replaceAll('\\', '/') }),
    ...(typeof line === 'number' ? { line } : {}),
    ...(severity === undefined ? {} : { severity: severity as Severity }),
    ...(messageIncludes === undefined ? {} : { messageIncludes }),
    ...(note === undefined ? {} : { note }),
  };
}

/**
 * Validates the parsed contents of a fixture's `expected.json`. Throws with a
 * message naming the fixture and the offending entry on malformed input, so a
 * broken annotation fails the eval loudly instead of skewing the metrics.
 */
export function parseFixtureManifest(
  name: string,
  projectDirectory: string,
  value: unknown,
): EvalFixture {
  const where = `fixture "${name}"`;
  if (!isRecord(value)) throw new Error(`${where}: ${fixtureManifestFileName} must be an object`);

  const description = readOptionalString(value, 'description', where) ?? '';

  const rawAspects = value['aspects'];
  if (
    !Array.isArray(rawAspects) ||
    rawAspects.length === 0 ||
    !rawAspects.every((aspect): aspect is string => typeof aspect === 'string')
  ) {
    throw new Error(`${where}: "aspects" must be a non-empty array of aspect ids`);
  }
  const aspectSet = new Set(rawAspects);

  const rawIssues = value['issues'] ?? [];
  if (!Array.isArray(rawIssues)) throw new Error(`${where}: "issues" must be an array`);
  const issues = rawIssues.map((issue: unknown, index) =>
    parseExpectedIssue(issue, aspectSet, `${where}, issues[${index.toString()}]`),
  );

  return {
    name,
    description,
    projectDirectory,
    aspects: [...aspectSet] as Array<AspectId>,
    issues,
  };
}

async function isDirectory(directory: string): Promise<boolean> {
  try {
    const stats = await stat(directory);
    return stats.isDirectory();
  } catch {
    return false;
  }
}

/**
 * Loads every fixture under `corpusDirectory` (one sub-directory per fixture,
 * each with an `expected.json` and a `project/` directory), sorted by name.
 */
export async function loadEvalFixtures(
  corpusDirectory: string,
): Promise<ReadonlyArray<EvalFixture>> {
  const entries = await readdir(corpusDirectory, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted((a, b) => a.localeCompare(b));

  const fixtures: Array<EvalFixture> = [];
  for (const name of names) {
    const fixtureDirectory = path.join(corpusDirectory, name);
    const projectDirectory = path.join(fixtureDirectory, fixtureProjectDirectoryName);
    if (!(await isDirectory(projectDirectory))) {
      throw new Error(`fixture "${name}": missing ${fixtureProjectDirectoryName}/ directory`);
    }
    const manifestPath = path.join(fixtureDirectory, fixtureManifestFileName);
    const raw = await readFile(manifestPath, 'utf8');
    fixtures.push(parseFixtureManifest(name, projectDirectory, JSON.parse(raw) as unknown));
  }
  return fixtures;
}
