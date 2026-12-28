import { type AngularFinding, analyzeAngularFile, templatePathsOf } from './angularPatternRules';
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

/** Source markers of the Angular view types this aspect inspects. */
const angularClassMarkers: ReadonlyArray<string> = ['@Component', '@Directive'];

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

/** Whether a file is a TypeScript source file the aspect reads (no specs, mocks or vendor code). */
function isScannedFile(
  context: AuditContext,
  ignoreFilter: GitignoreFilter,
  file: string,
): boolean {
  const relativePath = toRelativePosixPath(file, context.projectRoot);
  return (
    !ignoreFilter.ignores(relativePath) &&
    relativePath.endsWith('.ts') &&
    !relativePath.endsWith('.d.ts') &&
    fileFilters.isSourceFile(file)
  );
}

/**
 * The component files a PR's changes concern: changed TypeScript files, plus every component
 * whose `templateUrl` resolves to a changed template, since a template finding is reported
 * through its component. Components are only read for this when a template changed.
 */
async function changedComponentPaths(
  context: AuditContext,
  changedPaths: ReadonlyArray<string>,
  scannedPaths: ReadonlyArray<string>,
): Promise<ReadonlyArray<string>> {
  const scanned = new Set(scannedPaths);
  const paths = new Set(changedPaths.filter((changedPath) => scanned.has(changedPath)));
  const changedTemplates = new Set(
    changedPaths.filter((changedPath) => changedPath.endsWith('.html')),
  );
  if (changedTemplates.size === 0) return [...paths];
  for (const componentPath of scannedPaths) {
    if (paths.has(componentPath)) continue;
    const content = await readOptional(context, componentPath);
    if (content?.includes('templateUrl') !== true) continue;
    const templatePaths = templatePathsOf(componentPath, content);
    if (templatePaths.some((templatePath) => changedTemplates.has(templatePath))) {
      paths.add(componentPath);
    }
  }
  return [...paths];
}

function toIssue(finding: AngularFinding, componentPath: string): AuditIssue {
  return {
    severity: finding.severity,
    message: finding.message,
    filePath: finding.filePath ?? componentPath,
    ...(finding.line === undefined ? {} : { line: finding.line }),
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
 * Angular-specific patterns: subscriptions a component or directive never ends, large
 * components on the default change detection strategy, component methods called in template
 * bindings and `*ngFor` without `trackBy`.
 */
export class AngularPatternsAspect implements AuditAspect {
  public readonly id = 'angular-patterns' as AspectId;
  public readonly name = 'Angular Patterns';
  /** Each component is judged on its own file and template. */
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const packageJson = await readPackageJson(context);
    const isAngularProject =
      packageJson !== undefined && getAllDependencyNames(packageJson).includes('@angular/core');
    if (!isAngularProject) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'Not an Angular project; skipped.',
        details:
          'package.json does not depend on @angular/core, so the Angular checks do not apply.',
        issues: [],
      };
    }

    const ignoreFilter = await createGitignoreFilter(context);
    const toRelative = (file: string): string => toRelativePosixPath(file, context.projectRoot);
    const scannedPaths = context.files
      .filter((file) => isScannedFile(context, ignoreFilter, file))
      .map((file) => toRelative(file));
    const changedFiles = context.isPullRequestMode ? await context.getChangedFiles() : undefined;
    const files =
      changedFiles === undefined
        ? scannedPaths
        : await changedComponentPaths(
            context,
            changedFiles.map((file) => toRelative(file)),
            scannedPaths,
          );

    const issues: Array<AuditIssue> = [];
    let componentFileCount = 0;
    for (const relativePath of files) {
      const content = await readOptional(context, relativePath);
      if (content === undefined) continue;
      if (!angularClassMarkers.some((marker) => content.includes(marker))) continue;
      componentFileCount += 1;
      const templates = new Map<string, string>();
      for (const templatePath of templatePathsOf(relativePath, content)) {
        const template = await readOptional(context, templatePath);
        if (template !== undefined) templates.set(templatePath, template);
      }
      const findings = analyzeAngularFile(relativePath, content, templates);
      issues.push(...findings.map((finding) => toIssue(finding, relativePath)));
    }

    let summary = context.isPullRequestMode
      ? 'No Angular component changes in this PR.'
      : 'No Angular components or directives found.';
    if (issues.length > 0) {
      summary = `Found ${issues.length.toString()} Angular pattern issue(s).`;
    } else if (componentFileCount > 0) {
      summary = 'No Angular pattern issues found.';
    }
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: densityScore(issues, componentFileCount),
      summary,
      details: `Scanned ${componentFileCount.toString()} component or directive file(s) for unmanaged subscriptions, large components on default change detection, method calls in template bindings and *ngFor without trackBy.`,
      issues,
    };
  }
}
