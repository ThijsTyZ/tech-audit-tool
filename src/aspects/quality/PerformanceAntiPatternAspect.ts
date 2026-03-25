import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';

const jsonClonePattern = /JSON\.parse\s*\(\s*JSON\.stringify\s*\(/;
const newRegExpPattern = /new\s+RegExp\s*\(/;
const loopStartPattern = /\b(?:for|while|do)\s*[({]/;
const callbackLoopPattern = /\.(?:forEach|map|filter|reduce|flatMap|some|every|find)\s*\(/;

interface LoopContext {
  readonly depth: number;
  readonly isCallbackStyle: boolean;
}

function analyzeFile(content: string, filePath: string): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  const lines = content.split('\n');
  let overallBraceDepth = 0;
  const loopStack: Array<LoopContext> = [];

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }

    // Track entering loops (for/while/do)
    if (loopStartPattern.test(trimmed)) {
      loopStack.push({ depth: overallBraceDepth, isCallbackStyle: false });
    }

    // Track entering callback-style loops (.forEach, .map, etc.)
    if (callbackLoopPattern.test(trimmed)) {
      loopStack.push({ depth: overallBraceDepth, isCallbackStyle: true });
    }

    // Track brace depth
    for (const character of line) {
      if (character === '{') overallBraceDepth++;
      if (character === '}') {
        overallBraceDepth--;
        // Pop loop contexts that have closed
        while (loopStack.length > 0 && (loopStack.at(-1)?.depth ?? -1) >= overallBraceDepth) {
          loopStack.pop();
        }
      }
    }

    const isInsideLoop = loopStack.length > 0;

    // Detection 1: new RegExp() inside loops
    if (isInsideLoop && newRegExpPattern.test(trimmed)) {
      issues.push({
        severity: 'medium',
        message: 'new RegExp() inside a loop — consider compiling the regex outside the loop.',
        filePath,
        line: index + 1,
        snippet: trimmed.slice(0, 120),
        recommendation:
          'Move the RegExp construction outside the loop to avoid recompiling on every iteration.',
      });
    }

    // Detection 2: JSON.parse(JSON.stringify()) for deep cloning
    if (jsonClonePattern.test(trimmed)) {
      issues.push({
        severity: 'low',
        message: 'JSON.parse(JSON.stringify()) used for deep cloning.',
        filePath,
        line: index + 1,
        snippet: trimmed.slice(0, 120),
        recommendation:
          'Use structuredClone() (ES2022) for deep cloning. It handles circular references and is more performant.',
      });
    }

    // Detection 3: String concatenation in loops
    if (isInsideLoop && trimmed.includes('+=')) {
      // Only flag if it looks like string concatenation (not numeric +=)
      const concatMatch = /(\w+)\s*\+=/.exec(trimmed);
      if (concatMatch) {
        // Heuristic: skip obvious numeric patterns like `count += 1` or `sum += value`
        const afterOperator = trimmed.slice(trimmed.indexOf('+=') + 2).trim();
        const isLikelyNumeric = /^\d+\s*;?\s*$/.test(afterOperator);
        if (!isLikelyNumeric) {
          issues.push({
            severity: 'low',
            message: 'String concatenation with += inside a loop.',
            filePath,
            line: index + 1,
            snippet: trimmed.slice(0, 120),
            recommendation:
              'Collect values in an array and use .join() instead of += in loops for better performance.',
          });
        }
      }
    }

    // Clean up brace-less callback contexts to prevent false positives on subsequent lines.
    // Single-expression arrow callbacks never open a new brace scope, so their depth remains
    // equal to overallBraceDepth after line processing. Pop those now so the next line is not
    // incorrectly treated as being inside a loop.
    while (
      loopStack.length > 0 &&
      loopStack.at(-1)?.isCallbackStyle === true &&
      (loopStack.at(-1)?.depth ?? -1) >= overallBraceDepth
    ) {
      loopStack.pop();
    }
  }

  return issues;
}

export class PerformanceAntiPatternAspect implements AuditAspect {
  public readonly id = 'performance-anti-patterns' as AspectId;
  public readonly name = 'Performance Anti-Patterns';

  public async run(context: AuditContext): Promise<AspectResult> {
    const allIssues: Array<AuditIssue> = [];

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPrMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        allIssues.push(...analyzeFile(content, file));
      } catch {
        // Ignore read errors
      }
    }

    // Density-based scoring: deductions relative to file count
    const fileCount = Math.max(1, sourceFiles.length);
    const rawDeduction = allIssues.reduce((sum, issue) => {
      if (issue.severity === 'medium') return sum + 5;
      return sum + 2;
    }, 0);
    const densityFactor = Math.min(rawDeduction, rawDeduction / (fileCount / 10));
    const score = Math.max(0, Math.round(100 - densityFactor));

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        allIssues.length > 0
          ? `Found ${allIssues.length.toString()} performance anti-pattern(s).`
          : 'No performance anti-patterns detected.',
      details: `Scanned ${sourceFiles.length.toString()} files for performance anti-patterns (RegExp in loops, JSON clone, string concatenation in loops).`,
      issues: allIssues,
    };
  }
}
