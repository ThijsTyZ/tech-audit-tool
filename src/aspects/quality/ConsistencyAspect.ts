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

/**
 * Detects inconsistencies across files:
 * - Similar severity/threshold functions with different breakpoints
 */

interface ThresholdEntry {
  readonly name: string;
  readonly filePath: string;
  readonly line: number;
  readonly thresholds: ReadonlyArray<number>;
}

/** Strip inline // comment from a line, returning only the code portion. */
function stripInlineComment(line: string): string {
  const commentIndex = line.indexOf('//');
  return commentIndex === -1 ? line : line.slice(0, commentIndex);
}

function updateBlockCommentState(
  trimmed: string,
  inBlockComment: boolean,
): { readonly shouldSkip: boolean; readonly isInBlockComment: boolean } {
  let currentState = inBlockComment;
  if (trimmed.includes('/*') && !trimmed.includes('*/')) currentState = true;
  const wasInBlock = currentState;
  if (currentState && trimmed.includes('*/')) currentState = false;

  if (wasInBlock || trimmed.startsWith('//') || trimmed.startsWith('*')) {
    return { shouldSkip: true, isInBlockComment: currentState };
  }
  return { shouldSkip: false, isInBlockComment: currentState };
}

function extractNumericComparisons(codeOnly: string): ReadonlyArray<number> {
  const results: Array<number> = [];
  const comparisonPattern = /(?:>=?|<=?|===?|!==?)\s*(\d+)/g;
  let match: RegExpExecArray | null;
  while ((match = comparisonPattern.exec(codeOnly)) !== null) {
    const value = Number.parseInt(match[1] ?? '0', 10);
    if (value > 0) {
      results.push(value);
    }
  }
  return results;
}

/** Extract numeric thresholds from severity/threshold functions. */
function extractThresholds(content: string, filePath: string): ReadonlyArray<ThresholdEntry> {
  const entries: Array<ThresholdEntry> = [];
  const lines = content.split('\n');
  let inBlockComment = false;

  const severityFunctionPattern =
    /function\s+(get\w*Severity|get\w*Level|get\w*Priority|classify\w*|categorize\w*)\s*\(/g;

  let currentFunction: { readonly name: string; readonly startLine: number } | undefined;
  let braceDepth = 0;
  const currentThresholds: Array<number> = [];

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    const commentState = updateBlockCommentState(trimmed, inBlockComment);
    inBlockComment = commentState.isInBlockComment;
    if (commentState.shouldSkip) continue;

    const codeOnly = stripInlineComment(line);

    severityFunctionPattern.lastIndex = 0;
    const functionMatch = severityFunctionPattern.exec(codeOnly);

    if (functionMatch?.[1]) {
      currentFunction = { name: functionMatch[1], startLine: index + 1 };
      braceDepth = 0;
      currentThresholds.length = 0;
    }

    if (currentFunction) {
      for (const character of codeOnly) {
        if (character === '{') braceDepth++;
        if (character === '}') braceDepth--;
      }

      currentThresholds.push(...extractNumericComparisons(codeOnly));

      if (braceDepth <= 0 && currentThresholds.length > 0) {
        entries.push({
          name: currentFunction.name,
          filePath,
          line: currentFunction.startLine,
          thresholds: [...currentThresholds],
        });
        currentFunction = undefined;
        currentThresholds.length = 0;
      }
    }
  }

  return entries;
}

/** Extract the purpose suffix from a function name to group similar functions. */
function extractPurposeSuffix(name: string): string {
  // Extract the suffix that indicates purpose: getSomethingSeverity -> severity
  const suffixMatch = /(Severity|Level|Priority|Category|Rating|Grade)$/i.exec(name);
  if (suffixMatch?.[1]) {
    return suffixMatch[1].toLowerCase();
  }
  // For classify/categorize patterns, use the prefix as the group
  const prefixMatch = /^(classify|categorize)/i.exec(name);
  if (prefixMatch?.[1]) {
    return prefixMatch[1].toLowerCase();
  }
  return name.toLowerCase();
}

export class ConsistencyAspect implements AuditAspect {
  public readonly id = 'consistency' as AspectId;
  public readonly name = 'Cross-file Consistency';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    const allThresholds: Array<ThresholdEntry> = [];

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        allThresholds.push(...extractThresholds(content, file));
      } catch {
        // Ignore read errors
      }
    }

    // 1. Check for inconsistent thresholds in similarly-named functions
    const thresholdGroups = this.groupByNormalizedName(allThresholds);
    for (const [normalizedName, entries] of Object.entries(thresholdGroups)) {
      if (entries.length < 2) continue;

      const inconsistencies = this.compareThresholdPairs(
        entries,
        normalizedName,
        context.projectRoot,
      );
      for (const { issue, deduction } of inconsistencies) {
        score -= deduction;
        issues.push(issue);
      }
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} consistency issue(s) across files.`
          : 'No cross-file consistency issues found.',
      details: `Analyzed ${sourceFiles.length.toString()} source files. Found ${allThresholds.length.toString()} threshold functions and checked for consistency.`,
      issues,
    };
  }

  private compareThresholdPairs(
    entries: ReadonlyArray<ThresholdEntry>,
    normalizedName: string,
    projectRoot: string,
  ): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
    const results: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];

    for (let index = 0; index < entries.length; index++) {
      for (let nextIndex = index + 1; nextIndex < entries.length; nextIndex++) {
        const entryA = entries[index];
        const entryB = entries[nextIndex];
        if (!entryA || !entryB) continue;
        if (entryA.filePath === entryB.filePath) continue;

        if (!this.arraysEqual(entryA.thresholds, entryB.thresholds)) {
          const relativeFilePathA = toRelativePosixPath(entryA.filePath, projectRoot);
          const relativeFilePathB = toRelativePosixPath(entryB.filePath, projectRoot);
          results.push({
            issue: {
              severity: 'low',
              message: `Inconsistent thresholds: "${entryA.name}" and "${entryB.name}" serve similar purposes (${normalizedName}) but use different threshold values.`,
              filePath: relativeFilePathA,
              line: entryA.line,
              details: `${entryA.name} in ${relativeFilePathA} uses thresholds [${entryA.thresholds.join(', ')}]\n${entryB.name} in ${relativeFilePathB} uses thresholds [${entryB.thresholds.join(', ')}]`,
              recommendation:
                'Unify threshold values into shared constants or a configuration object to ensure consistent classification across the codebase.',
            },
            deduction: 5,
          });
        }
      }
    }

    return results;
  }

  private groupByNormalizedName(
    entries: ReadonlyArray<ThresholdEntry>,
  ): Record<string, Array<ThresholdEntry>> {
    const groups: Record<string, Array<ThresholdEntry>> = {};
    for (const entry of entries) {
      const key = extractPurposeSuffix(entry.name);
      groups[key] ??= [];
      groups[key].push(entry);
    }
    return groups;
  }

  private arraysEqual(arrayA: ReadonlyArray<number>, arrayB: ReadonlyArray<number>): boolean {
    if (arrayA.length !== arrayB.length) return false;
    const sortedA = arrayA.toSorted((a, b) => a - b);
    const sortedB = arrayB.toSorted((a, b) => a - b);
    return sortedA.every((value, index) => value === sortedB[index]);
  }
}
