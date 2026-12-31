import path from 'node:path';

import { toRelativePosixPath } from './fileFilters';
import { parseDiffHeaderPath } from './typeSafetyCounts';
import { type AuditContext } from '../types';

/** Reads a file, or undefined when it does not exist (at `commit`, when given). */
export type FileReader = (relativePath: string) => Promise<string | undefined>;

/** Reads files as they were at `commit`; `git show` failing means the file did not exist. */
export function createCommitReader(context: AuditContext, commit: string): FileReader {
  return async (relativePath) => {
    const result = await context.runCommand('git', ['show', `${commit}:./${relativePath}`]);
    return result.exitCode === 0 ? result.stdout : undefined;
  };
}

/**
 * The commit a change is compared against: the PR's diff base, or `HEAD` for staged changes
 * (pre-commit), which have no diff base. Undefined outside PR mode.
 */
export async function changeBaseCommit(context: AuditContext): Promise<string | undefined> {
  if (!context.isPullRequestMode) return undefined;
  const diffBase = await context.getPullRequestDiffBase?.();
  return diffBase?.commit ?? 'HEAD';
}

/** The project-relative path each renamed file had before the change, by its current path. */
export async function readRenames(context: AuditContext): Promise<ReadonlyMap<string, string>> {
  const gitRoot = context.monorepoRoot ?? context.projectRoot;
  const renames = new Map<string, string>();
  const diff = await context.getDiff();
  for (const section of diff.split(/^(?=diff --git )/mu)) {
    const header = section.split('\n', 1)[0] ?? '';
    const currentPath = parseDiffHeaderPath(header);
    const previousPath = /^rename from (?<path>[^"\n].*)$/mu.exec(section)?.groups?.['path'];
    if (currentPath === undefined || previousPath === undefined) continue;
    renames.set(
      toRelativePosixPath(path.resolve(gitRoot, currentPath), context.projectRoot),
      toRelativePosixPath(path.resolve(gitRoot, previousPath), context.projectRoot),
    );
  }
  return renames;
}

interface AttributableFinding {
  readonly message: string;
  readonly line?: number | undefined;
}

/**
 * Marks the findings the change introduced: a finding matches a base finding with the same
 * message on the same line first, then any remaining base finding with the same message (code
 * above it moved); findings left without a match are new. A finding keeps its line when only a
 * line elsewhere changed (a removed dependency array, a changed delay or a removed `gzip on;`),
 * so the changed lines alone cannot tell.
 */
export function markIntroduced<Finding extends AttributableFinding>(
  findings: ReadonlyArray<Finding>,
  baseFindings: ReadonlyArray<AttributableFinding>,
): ReadonlyArray<Finding & { readonly isIntroducedByChange?: true }> {
  const unmatched = [...baseFindings];
  const take = (isMatch: (base: AttributableFinding) => boolean): boolean => {
    const index = unmatched.findIndex((base) => isMatch(base));
    if (index !== -1) unmatched.splice(index, 1);
    return index !== -1;
  };
  const isOnSameLine = findings.map((finding) =>
    take((base) => base.message === finding.message && base.line === finding.line),
  );
  return findings.map((finding, index) => {
    if (isOnSameLine[index] === true || take((base) => base.message === finding.message)) {
      return finding;
    }
    return { ...finding, isIntroducedByChange: true };
  });
}
