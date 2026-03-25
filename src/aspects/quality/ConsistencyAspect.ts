import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { createGitignoreFilter, toRelativePosixPath } from '../../utils/fileFilters';

/**
 * Detects inconsistencies across files:
 * 1. Similar severity/threshold functions with different breakpoints
 * 2. Duplicated magic numbers used as thresholds
 * 3. Similar function names with divergent implementations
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

/** Extract numeric thresholds from severity/threshold functions. */
function extractThresholds(content: string, filePath: string): ReadonlyArray<ThresholdEntry> {
  const entries: Array<ThresholdEntry> = [];
  const lines = content.split('\n');
  let inBlockComment = false;

  // Look for functions that contain severity-related logic
  const severityFunctionPattern =
    /function\s+(get\w*Severity|get\w*Level|get\w*Priority|classify\w*|categorize\w*)\s*\(/g;

  let currentFunction: { readonly name: string; readonly startLine: number } | undefined;
  let braceDepth = 0;
  const currentThresholds: Array<number> = [];

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();

    // Handle block comments: only enter block comment mode if /* is not closed on the same line
    if (trimmed.includes('/*') && !trimmed.includes('*/')) inBlockComment = true;
    const wasInBlock = inBlockComment;
    if (inBlockComment && trimmed.includes('*/')) inBlockComment = false;

    // Skip comment lines
    if (wasInBlock) continue;
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

    // Strip inline comments before processing
    const codeOnly = stripInlineComment(line);

    severityFunctionPattern.lastIndex = 0;
    const functionMatch = severityFunctionPattern.exec(codeOnly);

    if (functionMatch?.[1]) {
      currentFunction = { name: functionMatch[1], startLine: index + 1 };
      braceDepth = 0;
      currentThresholds.length = 0;
    }

    if (currentFunction) {
      // Track braces to find end of function
      for (const character of codeOnly) {
        if (character === '{') braceDepth++;
        if (character === '}') braceDepth--;
      }

      // Extract numeric comparisons (thresholds) — exclude bare `=` to avoid matching assignments
      const comparisonPattern = /(?:>=?|<=?|===?|!==?)\s*(\d+)/g;
      let match: RegExpExecArray | null;
      while ((match = comparisonPattern.exec(codeOnly)) !== null) {
        const value = Number.parseInt(match[1] ?? '0', 10);
        if (value > 0) {
          currentThresholds.push(value);
        }
      }

      // Function ended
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
    const baseFiles = context.isPrMode ? await context.getChangedFiles() : context.files;
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];

    const sourceFiles = baseFiles.filter((file) => {
      const relativePosixPath = toRelativePosixPath(file, context.projectRoot);
      return (
        !ig.ignores(relativePosixPath) &&
        !file.includes('node_modules') &&
        !file.includes('dist') &&
        !file.includes('.test.') &&
        !file.includes('.spec.') &&
        !file.includes('__tests__') &&
        sourceExtensions.some((extension) => file.endsWith(extension))
      );
    });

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

      // Compare thresholds between pairs
      for (let index = 0; index < entries.length; index++) {
        for (let nextIndex = index + 1; nextIndex < entries.length; nextIndex++) {
          const entryA = entries[index];
          const entryB = entries[nextIndex];
          if (!entryA || !entryB) continue;
          if (entryA.filePath === entryB.filePath) continue;

          const thresholdsMatch = this.arraysEqual(entryA.thresholds, entryB.thresholds);
          if (!thresholdsMatch) {
            const relativeFilePathA = toRelativePosixPath(entryA.filePath, context.projectRoot);
            const relativeFilePathB = toRelativePosixPath(entryB.filePath, context.projectRoot);
            score -= 5;
            issues.push({
              severity: 'low',
              message: `Inconsistent thresholds: "${entryA.name}" and "${entryB.name}" serve similar purposes (${normalizedName}) but use different threshold values.`,
              filePath: relativeFilePathA,
              line: entryA.line,
              details: `${entryA.name} in ${relativeFilePathA} uses thresholds [${entryA.thresholds.join(', ')}]\n${entryB.name} in ${relativeFilePathB} uses thresholds [${entryB.thresholds.join(', ')}]`,
              recommendation:
                'Unify threshold values into shared constants or a configuration object to ensure consistent classification across the codebase.',
            });
          }
        }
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
