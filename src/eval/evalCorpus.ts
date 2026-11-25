import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { type IssueClassification } from '../core/DiffAwareness';
import { type AspectId, type Severity } from '../types';

/** Name of the annotation file inside each fixture directory. */
export const fixtureManifestFileName = 'expected.json';

/** Sub-directory of a fixture that holds the mini project the aspects run on. */
export const fixtureProjectDirectoryName = 'project';

/**
 * Optional sub-directory holding the PR's base state. A fixture with one is a PR-mode
 * scenario: `base/` is committed first, `project/` on top of it as the PR's head.
 */
export const fixtureBaseDirectoryName = 'base';

const diffClassifications: ReadonlySet<string> = new Set<IssueClassification>([
  'in-diff',
  'pre-existing',
]);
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
  /** PR-mode scenarios only: whether the finding must sit on changed or untouched code. */
  readonly diff?: IssueClassification;
  readonly note?: string;
}

export interface EvalFixture {
  readonly name: string;
  readonly description: string;
  /** Absolute path of the fixture's mini project (the PR's head in a PR-mode scenario). */
  readonly projectDirectory: string;
  /** Absolute path of the PR's base state; set for PR-mode scenarios only. */
  readonly baseDirectory?: string;
  /** PR-mode scenarios only: message of the PR commit (default `feat: change`). */
  readonly commitMessage?: string;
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
  isPullRequestScenario: boolean,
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
  const diff = readOptionalString(value, 'diff', where);
  if (diff !== undefined && !diffClassifications.has(diff)) {
    throw new Error(`${where}: "diff" must be "in-diff" or "pre-existing"`);
  }
  if (diff !== undefined && !isPullRequestScenario) {
    throw new Error(`${where}: "diff" requires a ${fixtureBaseDirectoryName}/ directory`);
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
    ...(diff === undefined ? {} : { diff: diff as IssueClassification }),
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
  baseDirectory?: string,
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

  const commitMessage = readOptionalString(value, 'commitMessage', where);
  if (commitMessage !== undefined && baseDirectory === undefined) {
    throw new Error(`${where}: "commitMessage" requires a ${fixtureBaseDirectoryName}/ directory`);
  }

  const rawIssues = value['issues'] ?? [];
  if (!Array.isArray(rawIssues)) throw new Error(`${where}: "issues" must be an array`);
  const issues = rawIssues.map((issue: unknown, index) =>
    parseExpectedIssue(
      issue,
      aspectSet,
      baseDirectory !== undefined,
      `${where}, issues[${index.toString()}]`,
    ),
  );

  return {
    name,
    description,
    projectDirectory,
    ...(baseDirectory === undefined ? {} : { baseDirectory }),
    ...(commitMessage === undefined ? {} : { commitMessage }),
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
 * each with an `expected.json`, a `project/` directory and, for a PR-mode
 * scenario, a `base/` directory), sorted by name.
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
    const baseDirectory = path.join(fixtureDirectory, fixtureBaseDirectoryName);
    const manifestPath = path.join(fixtureDirectory, fixtureManifestFileName);
    const raw = await readFile(manifestPath, 'utf8');
    fixtures.push(
      parseFixtureManifest(
        name,
        projectDirectory,
        JSON.parse(raw) as unknown,
        (await isDirectory(baseDirectory)) ? baseDirectory : undefined,
      ),
    );
  }
  return fixtures;
}
