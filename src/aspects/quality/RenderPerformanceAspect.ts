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

const inlineObjectInJsxPattern = /(?:style|className|options|config|data)\s*=\s*\{\s*\{/;
const inlineFunctionInJsxPattern =
  // eslint-disable-next-line sonarjs/super-linear-regex -- matched against one source line, so the input stays short
  /(?:onClick|onChange|onSubmit|onBlur|onFocus|onKeyDown|onKeyUp|onMouseEnter|onMouseLeave)\s*=\s*\{\s*\(\s*(?:\)|[^)]*\))\s*=>/;
const inlineArrayPattern = /(?:items|options|columns|data|children)\s*=\s*\{\s*\[/;

function scanFileForRenderPerformance(
  content: string,
  file: string,
  projectRoot: string,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const relativePath = toRelativePosixPath(file, projectRoot);
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }

    // Inline objects in JSX props
    if (inlineObjectInJsxPattern.test(trimmed)) {
      findings.push({
        issue: {
          severity: 'low',
          message: 'Inline object in JSX prop causes re-renders',
          filePath: relativePath,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          recommendation:
            'Extract inline objects to constants or use useMemo() to prevent unnecessary re-renders on every render cycle.',
        },
        deduction: 1,
      });
    }

    // Inline arrow functions in JSX event handlers
    if (inlineFunctionInJsxPattern.test(trimmed)) {
      findings.push({
        issue: {
          severity: 'low',
          message: 'Inline function in JSX event handler',
          filePath: relativePath,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          recommendation:
            'Extract inline event handlers to useCallback() or class methods to prevent child component re-renders.',
        },
        deduction: 1,
      });
    }

    // Inline arrays in JSX props
    if (inlineArrayPattern.test(trimmed)) {
      findings.push({
        issue: {
          severity: 'low',
          message: 'Inline array in JSX prop causes re-renders',
          filePath: relativePath,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          recommendation:
            'Extract inline arrays to constants or use useMemo() to maintain referential equality.',
        },
        deduction: 1,
      });
    }
  }

  return findings;
}

export class RenderPerformanceAspect implements AuditAspect {
  public readonly id = 'render-performance' as AspectId;
  public readonly name = 'Render Performance';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.tsx', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        const findings = scanFileForRenderPerformance(content, file, context.projectRoot);
        for (const { issue, deduction } of findings) {
          score -= deduction;
          issues.push(issue);
        }
      } catch {
        // Ignore read errors
      }
    }

    // Density-based scoring
    const fileCount = Math.max(1, sourceFiles.length);
    const densityPenalty = Math.min(issues.length * 1.5, (issues.length / fileCount) * 25);
    score = Math.max(0, Math.round(100 - densityPenalty));

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} render performance issue(s).`
          : 'No render performance issues detected.',
      details: `Scanned ${sourceFiles.length.toString()} component files for re-render risks (inline objects, functions, arrays in JSX props).`,
      issues,
    };
  }
}
