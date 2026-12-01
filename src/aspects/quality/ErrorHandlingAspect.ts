import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';

const catchAnyPattern = /\bcatch\s*\(\s*\w+\s*:\s*any\s*\)/;
const catchOpenPattern = /\bcatch\s*[({]/;
/** A catch clause whose body opens and closes on the same line, such as an empty one-liner. */
const inlineCatchPattern = /\bcatch\s*(?:\([^)]*\)\s*)?\{([^{}]*)\}/;
const consolePattern = /\bconsole\.\w+\s*\(/;
const rethrowOrRecoverPattern = /\b(?:throw|return|reject|resolve|next)\b/;
const promiseThenPattern = /\.then\s*\(/;
const promiseCatchPattern = /\.catch\s*\(|\.finally\s*\(/;
const awaitPattern = /\bawait\b/;
/**
 * An async callback handed to an API that ignores the returned promise (event emitters, timers,
 * `forEach`, React effects, subscriptions): a rejection inside it is never handled. A named async
 * function that lets errors propagate is fine, its caller awaits it.
 */
const fireAndForgetAsyncCallbackPattern =
  /\b(?:addEventListener|on|once|setTimeout|setInterval|setImmediate|queueMicrotask|forEach|useEffect|subscribe)\s*\((?:[^()]*,)?\s*async\b/;
const tryPattern = /\btry\s*\{/;

/** Number of source files per unit used to normalise the raw deduction score. */
const scoreNormalisationFilesPerUnit = 10;

interface CatchBlockInfo {
  readonly startLine: number;
  readonly braceDepth: number;
  lines: Array<string>;
}

interface AsyncFunctionState {
  readonly startLine: number;
  readonly braceDepth: number;
  readonly hasTryCatch: boolean;
  readonly hasAwait: boolean;
}

function isCommentLine(trimmed: string): boolean {
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*/')
  );
}

function isStringStart(char: string): boolean {
  return char === '"' || char === "'" || char === '`';
}

function skipStringLiteral(line: string, startIndex: number, quoteChar: string): number {
  let index = startIndex + 1;
  while (index < line.length) {
    const char = line[index] ?? '';
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === quoteChar) return index + 1;
    index++;
  }
  return index;
}

function countBraces(line: string): { readonly open: number; readonly close: number } {
  let open = 0;
  let close = 0;

  let index = 0;
  while (index < line.length) {
    const char = line[index] ?? '';
    const nextChar = line[index + 1] ?? '';

    if (isStringStart(char)) {
      index = skipStringLiteral(line, index, char);
      continue;
    }

    if (char === '/' && nextChar === '/') break;

    if (char === '{') open++;
    else if (char === '}') close++;
    index++;
  }

  return { open, close };
}

function isTrivialCatchContent(bodyLines: ReadonlyArray<string>): boolean {
  for (const line of bodyLines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || isCommentLine(trimmed)) continue;
    return false;
  }
  return true;
}

function isLogOnlyCatchContent(bodyLines: ReadonlyArray<string>): boolean {
  let hasConsole = false;

  for (const line of bodyLines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || isCommentLine(trimmed)) continue;

    if (rethrowOrRecoverPattern.test(trimmed)) return false;

    if (consolePattern.test(trimmed)) {
      hasConsole = true;
    } else {
      return false;
    }
  }

  return hasConsole;
}

function finalizeCatchBlock(
  bodyLines: ReadonlyArray<string>,
  startLine: number,
  filePath: string,
): AuditIssue | undefined {
  if (isTrivialCatchContent(bodyLines)) {
    return {
      severity: 'high',
      message: 'Empty catch block silently swallows errors.',
      filePath,
      line: startLine,
      recommendation:
        'Handle the error explicitly: log it, re-throw it, or take corrective action.',
    };
  }
  if (isLogOnlyCatchContent(bodyLines)) {
    return {
      severity: 'medium',
      message: 'Catch block only logs the error without re-throwing or recovering.',
      filePath,
      line: startLine,
      recommendation:
        'Consider re-throwing the error or returning a meaningful fallback so callers can handle failures.',
    };
  }
  return undefined;
}

function checkUntypedCatch(
  trimmed: string,
  index: number,
  filePath: string,
): AuditIssue | undefined {
  if (!catchAnyPattern.test(trimmed)) return undefined;
  return {
    severity: 'medium',
    message: 'Untyped catch parameter: catch (e: any) bypasses TypeScript error typing.',
    filePath,
    line: index + 1,
    snippet: trimmed.slice(0, 120),
    recommendation:
      'Use `catch (error: unknown)` and narrow the type with a type guard, or omit the type annotation.',
  };
}

/**
 * Whether the line starts a catch clause whose body spans more lines. A clause written on one
 * line is judged here right away, and its issue added to `issues`.
 */
function opensMultiLineCatch(
  trimmed: string,
  index: number,
  filePath: string,
  issues: Array<AuditIssue>,
): boolean {
  const inlineCatch = inlineCatchPattern.exec(trimmed);
  if (inlineCatch) {
    const issue = finalizeCatchBlock([inlineCatch[1] ?? ''], index + 1, filePath);
    if (issue) issues.push(issue);
    return false;
  }
  return catchOpenPattern.test(trimmed);
}

function analyzeCatchBlocks(
  lines: ReadonlyArray<string>,
  filePath: string,
): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  let braceDepth = 0;
  let activeCatch: CatchBlockInfo | null = null;
  let pendingCatch = false;
  let pendingCatchLine = -1;

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    const isComment = isCommentLine(trimmed);

    if (!isComment) {
      const untypedCatchIssue = checkUntypedCatch(trimmed, index, filePath);
      if (untypedCatchIssue) issues.push(untypedCatchIssue);

      if (!activeCatch && opensMultiLineCatch(trimmed, index, filePath, issues)) {
        pendingCatch = true;
        pendingCatchLine = index + 1;
      }
    }

    const { open, close } = countBraces(line);
    const opensCatch = pendingCatch && open > 0;

    // Apply depth changes BEFORE setting activeCatch so that activeCatch.braceDepth
    // reflects the actual post-update depth of the catch block opening `{`.
    braceDepth += open - close;

    if (opensCatch) {
      activeCatch = { startLine: pendingCatchLine, braceDepth, lines: [] };
      pendingCatch = false;
    } else if (activeCatch !== null && braceDepth < activeCatch.braceDepth) {
      const issue = finalizeCatchBlock(activeCatch.lines, activeCatch.startLine, filePath);
      if (issue) issues.push(issue);
      activeCatch = null;
    } else if (activeCatch !== null && !isComment) {
      activeCatch.lines.push(trimmed);
    }
  }

  return issues;
}

/**
 * Whether the first `.then(` call in `text` passes a second argument, the rejection handler.
 * Scans its argument list with bracket depth, skipping string literals.
 */
function hasThenRejectionHandler(text: string): boolean {
  const thenMatch = promiseThenPattern.exec(text);
  if (!thenMatch) return false;
  let depth = 0;
  let index = thenMatch.index + thenMatch[0].length - 1;
  while (index < text.length) {
    const char = text[index] ?? '';
    if (isStringStart(char)) {
      index = skipStringLiteral(text, index, char);
      continue;
    }
    if (char === '(' || char === '[' || char === '{') depth++;
    else if (char === ')' || char === ']' || char === '}') {
      depth--;
      if (depth === 0) return false;
    } else if (char === ',' && depth === 1) {
      return true;
    }
    index++;
  }
  return false;
}

function analyzePromiseChains(
  lines: ReadonlyArray<string>,
  filePath: string,
): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (isCommentLine(trimmed)) continue;

    if (promiseThenPattern.test(trimmed) && !promiseCatchPattern.test(trimmed)) {
      const windowStart = Math.max(0, index - 1);
      const windowEnd = Math.min(lines.length - 1, index + 5);
      const window = lines.slice(windowStart, windowEnd + 1).join('\n');

      if (!promiseCatchPattern.test(window) && !hasThenRejectionHandler(window)) {
        issues.push({
          severity: 'medium',
          message: '.then() used without a .catch() handler — unhandled promise rejection.',
          filePath,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          recommendation:
            'Add a .catch() handler or use async/await with try/catch to handle promise rejections.',
        });
      }
    }
  }

  return issues;
}

function updateStackTop(
  stack: Array<AsyncFunctionState>,
  updates: Partial<AsyncFunctionState>,
): void {
  const index = stack.length - 1;
  const current = stack[index];
  if (current !== undefined) {
    stack[index] = { ...current, ...updates };
  }
}

function updateFunctionState(stack: Array<AsyncFunctionState>, trimmed: string): void {
  if (tryPattern.test(trimmed)) {
    updateStackTop(stack, { hasTryCatch: true });
  }
  if (awaitPattern.test(trimmed) && !tryPattern.test(trimmed)) {
    updateStackTop(stack, { hasAwait: true });
  }
}

function popClosedFunctions(
  stack: Array<AsyncFunctionState>,
  braceDepth: number,
  filePath: string,
  issues: Array<AuditIssue>,
): Array<AsyncFunctionState> {
  let current = stack;

  while (current.length > 0) {
    const top = current.at(-1);
    if (top === undefined || braceDepth >= top.braceDepth) break;
    current = current.slice(0, -1);
    if (top.hasAwait && !top.hasTryCatch) {
      issues.push({
        severity: 'low',
        message:
          'Async callback uses await without a try/catch block; the caller ignores the returned promise, so a rejection goes unhandled.',
        filePath,
        line: top.startLine,
        recommendation:
          'Wrap the awaited work in try/catch (or attach a .catch()), because nothing awaits this callback.',
      });
    }
  }

  return current;
}

function analyzeAsyncWithoutTryCatch(
  lines: ReadonlyArray<string>,
  filePath: string,
): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  let braceDepth = 0;
  let functionStack: Array<AsyncFunctionState> = [];

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    const isComment = isCommentLine(trimmed);

    if (!isComment) {
      if (functionStack.length > 0) updateFunctionState(functionStack, trimmed);

      if (fireAndForgetAsyncCallbackPattern.test(trimmed)) {
        functionStack.push({
          startLine: index + 1,
          braceDepth: braceDepth + 1,
          hasTryCatch: false,
          hasAwait: false,
        });
      }
    }

    const { open, close } = countBraces(line);
    braceDepth += open - close;
    functionStack = popClosedFunctions(functionStack, braceDepth, filePath, issues);
  }

  return issues;
}

function analyzeFile(content: string, filePath: string): ReadonlyArray<AuditIssue> {
  const lines = content.split('\n');
  return [
    ...analyzeCatchBlocks(lines, filePath),
    ...analyzePromiseChains(lines, filePath),
    ...analyzeAsyncWithoutTryCatch(lines, filePath),
  ];
}

function computeScore(issues: ReadonlyArray<AuditIssue>, fileCount: number): number {
  const rawDeduction = issues.reduce((sum, issue) => {
    switch (issue.severity) {
      case 'high': {
        return sum + 10;
      }
      case 'medium': {
        return sum + 5;
      }
      case 'low': {
        return sum + 2;
      }
      default: {
        return sum + 1;
      }
    }
  }, 0);
  const densityFactor = Math.min(
    rawDeduction,
    rawDeduction / (fileCount / scoreNormalisationFilesPerUnit),
  );
  return Math.max(0, Math.round(100 - densityFactor));
}

export class ErrorHandlingAspect implements AuditAspect {
  public readonly id = 'error-handling' as AspectId;
  public readonly name = 'Error Handling Patterns';
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const allIssues: Array<AuditIssue> = [];

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        allIssues.push(...analyzeFile(content, file));
      } catch {
        // Ignore read errors
      }
    }

    const fileCount = Math.max(1, sourceFiles.length);
    const score = computeScore(allIssues, fileCount);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        allIssues.length > 0
          ? `Found ${allIssues.length.toString()} error handling issue(s).`
          : 'No error handling issues detected.',
      details: `Scanned ${sourceFiles.length.toString()} files for error handling anti-patterns (empty catch blocks, log-only catches, untyped errors, missing .catch() handlers, fire-and-forget async callbacks without try/catch).`,
      issues: allIssues,
    };
  }
}
