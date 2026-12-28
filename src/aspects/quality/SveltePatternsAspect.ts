import { type SvelteFinding, analyzeSvelteFile } from './svelteRules';
import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import {
  createGitignoreFilter,
  fileFilters,
  type GitignoreFilter,
  toRelativePosixPath,
} from '../../utils/fileFilters';
import { getAllDependencyNames, readPackageJson } from '../../utils/packageDependencies';

const severityPenalties: Readonly<Record<AuditIssue['severity'], number>> = {
  critical: 15,
  high: 10,
  medium: 5,
  low: 2,
  info: 0,
};

async function readOptional(
  context: AuditContext,
  relativePath: string,
): Promise<string | undefined> {
  try {
    return await context.readFile(relativePath);
  } catch {
    return undefined;
  }
}

/** Whether a file is a Svelte component the aspect reads (no specs, mocks or vendor code). */
function isScannedFile(
  context: AuditContext,
  ignoreFilter: GitignoreFilter,
  file: string,
): boolean {
  const relativePath = toRelativePosixPath(file, context.projectRoot);
  return (
    !ignoreFilter.ignores(relativePath) &&
    relativePath.endsWith('.svelte') &&
    fileFilters.isSourceFile(file)
  );
}

function toIssue(finding: SvelteFinding, filePath: string): AuditIssue {
  return {
    severity: finding.severity,
    message: finding.message,
    filePath,
    line: finding.line,
    recommendation: finding.recommendation,
  };
}

/** Density score: severity penalties normalized against the number of scanned files. */
function densityScore(issues: ReadonlyArray<AuditIssue>, fileCount: number): number {
  const penalty = issues.reduce((sum, issue) => sum + severityPenalties[issue.severity], 0);
  const normalized = Math.min(penalty, penalty / (Math.max(1, fileCount) / 10));
  return Math.max(0, Math.round(100 - normalized));
}

/**
 * Svelte-specific patterns: `$:` reactive statements that never re-run, `$effect` blocks that
 * should be `$derived`, store subscriptions that are never unsubscribed, and accessibility
 * problems in Svelte event handlers.
 */
export class SveltePatternsAspect implements AuditAspect {
  public readonly id = 'svelte-patterns' as AspectId;
  public readonly name = 'Svelte Patterns';
  /** Each component is judged on its own file. */
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const packageJson = await readPackageJson(context);
    const isSvelteProject =
      packageJson !== undefined && getAllDependencyNames(packageJson).includes('svelte');
    if (!isSvelteProject) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'Not a Svelte project; skipped.',
        details: 'package.json does not depend on svelte, so the Svelte checks do not apply.',
        issues: [],
      };
    }

    const ignoreFilter = await createGitignoreFilter(context);
    const toRelative = (file: string): string => toRelativePosixPath(file, context.projectRoot);
    const scannedPaths = context.files
      .filter((file) => isScannedFile(context, ignoreFilter, file))
      .map((file) => toRelative(file));
    const changedFiles = context.isPullRequestMode ? await context.getChangedFiles() : undefined;
    const changedPaths =
      changedFiles === undefined
        ? undefined
        : new Set(changedFiles.map((file) => toRelative(file)));
    const files =
      changedPaths === undefined
        ? scannedPaths
        : scannedPaths.filter((scannedPath) => changedPaths.has(scannedPath));

    const issues: Array<AuditIssue> = [];
    let componentCount = 0;
    for (const relativePath of files) {
      const content = await readOptional(context, relativePath);
      if (content === undefined) continue;
      componentCount += 1;
      issues.push(
        ...analyzeSvelteFile(relativePath, content).map((finding) =>
          toIssue(finding, relativePath),
        ),
      );
    }

    let summary = context.isPullRequestMode
      ? 'No Svelte component changes in this PR.'
      : 'No Svelte components found.';
    if (issues.length > 0) {
      summary = `Found ${issues.length.toString()} Svelte pattern issue(s).`;
    } else if (componentCount > 0) {
      summary = 'No Svelte pattern issues found.';
    }
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: densityScore(issues, componentCount),
      summary,
      details: `Scanned ${componentCount.toString()} Svelte component(s) for reactive statements that never re-run, $effect blocks that should be $derived, unsubscribed store subscriptions and click handlers without keyboard access.`,
      issues,
    };
  }
}
