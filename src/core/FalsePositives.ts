import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { type ProjectFileReader, readFromWorkingTree } from './projectFileReader';
import { type AspectResult, type AuditResult } from '../types';
import { computeIssueFingerprint } from '../utils/issueFingerprint';

export const defaultFalsePositivesFileName = '.techauditrc.falsepositives.json';

export interface FalsePositiveEntry {
  readonly fingerprint: string;
  readonly reason: string;
  readonly markedBy: string;
  readonly markedAt: string;
}

interface FalsePositivesFile {
  readonly version: 1;
  readonly entries: ReadonlyArray<FalsePositiveEntry>;
}

export interface FalsePositiveSuppressionResult {
  readonly result: AuditResult;
  readonly suppressedCount: number;
}

function resolveFalsePositivesPath(projectRoot: string, falsePositivesPath?: string): string {
  const trimmed = falsePositivesPath?.trim();
  const target = trimmed === undefined || trimmed === '' ? defaultFalsePositivesFileName : trimmed;
  return path.isAbsolute(target) ? target : path.join(projectRoot, target);
}

function isFalsePositiveEntry(value: unknown): value is FalsePositiveEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Partial<FalsePositiveEntry>;
  return (
    typeof entry.fingerprint === 'string' &&
    typeof entry.reason === 'string' &&
    typeof entry.markedBy === 'string' &&
    typeof entry.markedAt === 'string'
  );
}

/**
 * Loads the recorded false-positive entries for a project. Returns undefined
 * when no file exists, so callers can distinguish "nothing marked yet" from
 * "marked, but the list happens to be empty".
 */
export async function loadFalsePositives(
  projectRoot: string,
  falsePositivesPath?: string,
  readProjectFile: ProjectFileReader = readFromWorkingTree,
): Promise<ReadonlyArray<FalsePositiveEntry> | undefined> {
  const filePath = resolveFalsePositivesPath(projectRoot, falsePositivesPath);
  let content: string;
  try {
    content = await readProjectFile(filePath);
  } catch {
    return undefined;
  }

  try {
    const parsed = JSON.parse(content) as Partial<FalsePositivesFile>;
    if (!Array.isArray(parsed.entries)) {
      console.warn(
        `Warning: False-positives file ${filePath} has no "entries" array; treating it as empty (no issues will be suppressed).`,
      );
      return [];
    }
    return parsed.entries.filter((entry) => isFalsePositiveEntry(entry));
  } catch {
    console.warn(
      `Warning: False-positives file ${filePath} is not valid JSON; treating it as empty (no issues will be suppressed).`,
    );
    return [];
  }
}

/**
 * Appends a new false-positive entry to the file, creating it if necessary.
 * Entries are auditable: each carries who marked the issue, when, and why,
 * and the file itself is intended to be committed so history is visible via
 * `git log`/`git blame`.
 */
export async function addFalsePositive(
  projectRoot: string,
  entry: FalsePositiveEntry,
  falsePositivesPath?: string,
): Promise<{ readonly filePath: string; readonly count: number }> {
  const filePath = resolveFalsePositivesPath(projectRoot, falsePositivesPath);
  const existing = (await loadFalsePositives(projectRoot, falsePositivesPath)) ?? [];

  const withoutDuplicate = existing.filter((existingEntry) => {
    return existingEntry.fingerprint !== entry.fingerprint;
  });
  const entries = [...withoutDuplicate, entry].toSorted((a, b) =>
    a.fingerprint.localeCompare(b.fingerprint),
  );

  const file: FalsePositivesFile = { version: 1, entries };
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(file, undefined, 2)}\n`, 'utf8');
  return { filePath, count: entries.length };
}

/**
 * Removes issues whose fingerprint has been marked as a false positive.
 * Scores are left untouched (mirroring baseline suppression): they reflect
 * overall code quality, not the count of currently-visible issues.
 */
export function applyFalsePositiveSuppression(
  result: AuditResult,
  entries: ReadonlyArray<FalsePositiveEntry>,
): FalsePositiveSuppressionResult {
  if (entries.length === 0) {
    return { result, suppressedCount: 0 };
  }

  const fingerprints = new Set(entries.map((entry) => entry.fingerprint));

  let suppressedCount = 0;
  const aspects: ReadonlyArray<AspectResult> = result.aspects.map((aspect): AspectResult => {
    const keptIssues = aspect.issues.filter((issue) => {
      const isFalsePositive = fingerprints.has(computeIssueFingerprint(aspect.aspectId, issue));
      if (isFalsePositive) {
        suppressedCount++;
      }
      return !isFalsePositive;
    });
    return { ...aspect, issues: keptIssues };
  });

  return { result: { ...result, aspects }, suppressedCount };
}
