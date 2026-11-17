import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { type ProjectFileReader, readFromWorkingTree } from './projectFileReader';
import { type AspectResult, type AuditResult } from '../types';
import { computeIssueFingerprint } from '../utils/issueFingerprint';

export const defaultBaselineFileName = '.techauditrc.baseline.json';

interface BaselineFile {
  readonly version: 1;
  readonly generatedAt: string;
  readonly fingerprints: ReadonlyArray<string>;
}

export interface BaselineSuppressionResult {
  readonly result: AuditResult;
  readonly suppressedCount: number;
}

function resolveBaselinePath(projectRoot: string, baselinePath?: string): string {
  const trimmed = baselinePath?.trim();
  const target = trimmed === undefined || trimmed === '' ? defaultBaselineFileName : trimmed;
  return path.isAbsolute(target) ? target : path.join(projectRoot, target);
}

/**
 * Collects the fingerprints of every issue in an audit result. Used both to
 * generate a baseline and to compare against an existing one.
 */
export function collectFingerprints(result: AuditResult): ReadonlyArray<string> {
  const fingerprints = new Set<string>();
  for (const aspect of result.aspects) {
    for (const issue of aspect.issues) {
      fingerprints.add(computeIssueFingerprint(aspect.aspectId, issue));
    }
  }
  return [...fingerprints].toSorted((a, b) => a.localeCompare(b));
}

/**
 * Writes a baseline file capturing every currently-reported issue, so future
 * runs can suppress them and surface only new findings.
 */
export async function writeBaseline(
  projectRoot: string,
  result: AuditResult,
  baselinePath?: string,
): Promise<{ readonly filePath: string; readonly count: number }> {
  const fingerprints = collectFingerprints(result);
  const baseline: BaselineFile = {
    version: 1,
    generatedAt: new Date().toISOString(),
    fingerprints,
  };
  const filePath = resolveBaselinePath(projectRoot, baselinePath);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(baseline, undefined, 2)}\n`, 'utf8');
  return { filePath, count: fingerprints.length };
}

/**
 * Loads the set of baselined fingerprints. Returns undefined when no baseline
 * file exists, so callers can distinguish "no baseline" from "empty baseline".
 */
export async function loadBaselineFingerprints(
  projectRoot: string,
  baselinePath?: string,
  readProjectFile: ProjectFileReader = readFromWorkingTree,
): Promise<ReadonlySet<string> | undefined> {
  const filePath = resolveBaselinePath(projectRoot, baselinePath);
  let content: string;
  try {
    content = await readProjectFile(filePath);
  } catch {
    return undefined;
  }

  try {
    const parsed = JSON.parse(content) as Partial<BaselineFile>;
    if (!Array.isArray(parsed.fingerprints)) {
      console.warn(
        `Warning: Baseline file ${filePath} has no "fingerprints" array; treating it as empty (no issues will be suppressed).`,
      );
      return new Set();
    }
    return new Set(
      parsed.fingerprints.filter((value): value is string => typeof value === 'string'),
    );
  } catch {
    console.warn(
      `Warning: Baseline file ${filePath} is not valid JSON; treating it as empty (no issues will be suppressed).`,
    );
    return new Set();
  }
}

/**
 * Removes issues whose fingerprint is present in the baseline. Scores are left
 * untouched (mirroring level filtering): they reflect overall code quality, not
 * the count of currently-visible issues.
 */
export function applyBaselineSuppression(
  result: AuditResult,
  baselined: ReadonlySet<string>,
): BaselineSuppressionResult {
  if (baselined.size === 0) {
    return { result, suppressedCount: 0 };
  }

  let suppressedCount = 0;
  const aspects: ReadonlyArray<AspectResult> = result.aspects.map((aspect): AspectResult => {
    const keptIssues = aspect.issues.filter((issue) => {
      const isBaselined = baselined.has(computeIssueFingerprint(aspect.aspectId, issue));
      if (isBaselined) {
        suppressedCount++;
      }
      return !isBaselined;
    });
    return { ...aspect, issues: keptIssues };
  });

  return { result: { ...result, aspects }, suppressedCount };
}
