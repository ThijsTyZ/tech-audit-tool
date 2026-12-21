import path from 'node:path';

import {
  analyzeNextjsFile,
  dynamicPageMetadataLayouts,
  exportsGenerateMetadata,
  type NextjsFinding,
} from './nextjsPatternRules';
import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';

const severityPenalties: Readonly<Record<AuditIssue['severity'], number>> = {
  critical: 15,
  high: 10,
  medium: 5,
  low: 2,
  info: 0,
};

const sourceExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.js', '.jsx', '.mjs'];

async function readOptional(context: AuditContext, relativePath: string): Promise<string> {
  try {
    return await context.readFile(relativePath);
  } catch {
    return '';
  }
}

/**
 * A dynamic route page (`app/blog/[slug]/page.tsx`) without `generateMetadata` in itself or in
 * a layout between it and its dynamic segment: every route then shares one title.
 */
async function findMissingDynamicMetadata(
  context: AuditContext,
  relativePath: string,
  content: string,
): Promise<NextjsFinding | undefined> {
  const layouts = dynamicPageMetadataLayouts(relativePath);
  if (layouts === undefined || exportsGenerateMetadata(content)) return undefined;
  for (const layout of layouts) {
    if (exportsGenerateMetadata(await readOptional(context, layout))) return undefined;
  }
  const route = path.posix.dirname(relativePath);
  return {
    severity: 'low',
    message: `Dynamic route ${route} has no generateMetadata, so all its pages share one title`,
    recommendation:
      'Export `generateMetadata` from the page (or its dynamic segment layout) and derive the title and description from the route params.',
  };
}

function toIssue(finding: NextjsFinding, filePath: string): AuditIssue {
  return {
    severity: finding.severity,
    message: finding.message,
    filePath,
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
 * Next.js-specific patterns: `"use client"`/`"use server"` directives Next.js ignores, client
 * components that export metadata, are async, import server-only modules or read server
 * environment variables, `<img>` instead of `next/image`, server `fetch` calls without a
 * caching strategy, and dynamic routes without `generateMetadata`.
 */
export class NextjsPatternsAspect implements AuditAspect {
  public readonly id = 'nextjs-patterns' as AspectId;
  public readonly name = 'Next.js Patterns';
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const ignoreFilter = await createGitignoreFilter(context);
    const files = await filterSourceFiles(context, ignoreFilter, sourceExtensions);
    const issues: Array<AuditIssue> = [];

    for (const file of files) {
      const relativePath = toRelativePosixPath(file, context.projectRoot);
      let content: string;
      try {
        content = await context.readFile(file);
      } catch {
        continue;
      }
      const findings = [...analyzeNextjsFile(relativePath, content)];
      const missingMetadata = await findMissingDynamicMetadata(context, relativePath, content);
      if (missingMetadata !== undefined) findings.push(missingMetadata);
      issues.push(...findings.map((finding) => toIssue(finding, relativePath)));
    }

    let summary = context.isPullRequestMode
      ? 'No Next.js source changes in this PR.'
      : 'No Next.js source files found.';
    if (issues.length > 0) {
      summary = `Found ${issues.length.toString()} Next.js pattern issue(s).`;
    } else if (files.length > 0) {
      summary = 'No Next.js pattern issues found.';
    }
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: densityScore(issues, files.length),
      summary,
      details: `Scanned ${files.length.toString()} source file(s) for misplaced directives, client components with metadata exports, async components, server-only imports or server environment variables, <img> instead of next/image, uncached server fetches and dynamic routes without generateMetadata.`,
      issues,
    };
  }
}
