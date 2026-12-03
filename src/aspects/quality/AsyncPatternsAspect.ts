import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';

/* ------------------------------------------------------------------ */
/*  Regex patterns                                                     */
/* ------------------------------------------------------------------ */

const asyncFunctionPattern = /\basync\s+(?:function\b|\(|\w+\s*(?:=>|\())/;
const awaitPattern = /\bawait\b/;
const loopStartPattern = /\b(?:for|while|do)\s*[({]/;
const callbackLoopPattern = /\.(?:forEach|map|filter|reduce|flatMap|some|every|find)\s*\(/;
const thenCatchPattern = /\.(?:then|catch)\s*\(/;
const promiseConstructorAsyncPattern = /new\s+Promise\s*\(\s*async\b/;
const promiseCombinatorPattern = /\bPromise\.(?:all|allSettled|race|any)\s*\(/;

/** Number of source files per unit used to normalise the raw deduction score. */
const scoreNormalisationFilesPerUnit = 10;

/* ------------------------------------------------------------------ */
/*  Helper utilities                                                   */
/* ------------------------------------------------------------------ */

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

/**
 * Replace the contents of string literals with spaces so that regex pattern
 * checks operate only on actual code.  Quotes themselves are preserved so that
 * brace-depth and general structure remain valid.
 */
function stripStringLiterals(line: string): string {
  const result: Array<string> = [];
  let index = 0;
  while (index < line.length) {
    const char = line[index] ?? '';
    if (isStringStart(char)) {
      const endIndex = skipStringLiteral(line, index, char);
      result.push(char);
      for (let cursor = index + 1; cursor < endIndex - 1 && cursor < line.length; cursor++) {
        result.push(' ');
      }
      if (endIndex - 1 > index && endIndex - 1 < line.length) {
        result.push(line[endIndex - 1] ?? '');
      }
      index = endIndex;
      continue;
    }
    result.push(char);
    index++;
  }
  return result.join('');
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

/* ------------------------------------------------------------------ */
/*  Loop-context tracking (for "await in loop" detection)              */
/* ------------------------------------------------------------------ */

interface LoopContext {
  readonly depth: number;
  readonly isCallbackStyle: boolean;
  /** One finding per loop: every further await in the same (outer) loop is the same problem. */
  hasReportedAwait: boolean;
}

function isInPromiseCombinatorContext(lines: ReadonlyArray<string>, currentIndex: number): boolean {
  const lookbackWindow = 3;
  const start = Math.max(0, currentIndex - lookbackWindow);
  for (let index = start; index <= currentIndex; index++) {
    const line = (lines[index] ?? '').trim();
    if (promiseCombinatorPattern.test(line)) return true;
  }
  return false;
}

function updateLoopStack(
  trimmed: string,
  loopStack: Array<LoopContext>,
  currentDepth: number,
  hasCallbackLoop: boolean,
  isCallbackLoopExempt: boolean,
): { readonly loopStack: Array<LoopContext>; readonly depth: number } {
  let depth = currentDepth;
  const braces = countBraces(trimmed);

  if (loopStartPattern.test(trimmed) || (hasCallbackLoop && !isCallbackLoopExempt)) {
    loopStack.push({ depth, isCallbackStyle: hasCallbackLoop, hasReportedAwait: false });
  }

  depth += braces.open;
  depth -= braces.close;

  const shouldDeferPop: boolean = hasCallbackLoop && braces.open === 0 && braces.close === 0;

  if (!shouldDeferPop) {
    while (loopStack.length > 0) {
      const top = loopStack.at(-1);
      if (top && depth <= top.depth) {
        loopStack.pop();
      } else {
        break;
      }
    }
  }

  return { loopStack, depth };
}

/* ------------------------------------------------------------------ */
/*  Function-scope tracking (for async/await/then analysis)            */
/* ------------------------------------------------------------------ */

interface FunctionScope {
  readonly startLine: number;
  readonly braceDepth: number;
  readonly isAsync: boolean;
  hasAwait: boolean;
  hasThenCatch: boolean;
}

/* ------------------------------------------------------------------ */
/*  Individual checks                                                  */
/* ------------------------------------------------------------------ */

function checkAwaitInLoop(
  codeOnly: string,
  trimmed: string,
  lineIndex: number,
  isInsideLoop: boolean,
  filePath: string,
): AuditIssue | undefined {
  if (isInsideLoop && awaitPattern.test(codeOnly) && !isCommentLine(trimmed)) {
    return {
      severity: 'medium',
      message:
        'await used inside an iteration — ensure async work is handled safely and efficiently.',
      filePath,
      line: lineIndex + 1,
      snippet: trimmed.slice(0, 120),
      recommendation:
        'For standard loops, consider collecting promises and using Promise.all() or Promise.allSettled() ' +
        'to run them concurrently where appropriate. For callback-style iterations (forEach, map, etc.), ' +
        'ensure that async callbacks correctly return or await promises so that work is not left un-awaited ' +
        'and errors are properly handled.',
    };
  }
  return undefined;
}

function checkPromiseConstructorAntiPattern(
  codeOnly: string,
  trimmed: string,
  lineIndex: number,
  filePath: string,
): AuditIssue | undefined {
  if (promiseConstructorAsyncPattern.test(codeOnly) && !isCommentLine(trimmed)) {
    return {
      severity: 'high',
      message: 'Promise constructor with async executor — errors may be silently swallowed.',
      filePath,
      line: lineIndex + 1,
      snippet: trimmed.slice(0, 120),
      recommendation:
        'Remove the Promise wrapper; async functions already return a Promise. Errors inside an async executor are not caught by the Promise constructor.',
    };
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/*  Score computation                                                  */
/* ------------------------------------------------------------------ */

function severityWeight(severity: Severity): number {
  switch (severity) {
    case 'high': {
      return 10;
    }
    case 'medium': {
      return 5;
    }
    case 'low': {
      return 2;
    }
    default: {
      return 1;
    }
  }
}

function computeScore(issues: ReadonlyArray<AuditIssue>, fileCount: number): number {
  if (fileCount === 0) return 100;
  const rawDeduction = issues.reduce((sum, issue) => sum + severityWeight(issue.severity), 0);
  const densityFactor = Math.min(
    rawDeduction,
    rawDeduction / (fileCount / scoreNormalisationFilesPerUnit),
  );
  return Math.max(0, Math.round(100 - densityFactor));
}

/* ------------------------------------------------------------------ */
/*  Per-file analysis helpers                                          */
/* ------------------------------------------------------------------ */

interface AnalysisState {
  readonly loopStack: Array<LoopContext>;
  readonly functionStack: Array<FunctionScope>;
  braceDepth: number;
  isInBlockComment: boolean;
}

function shouldSkipLine(trimmed: string, state: AnalysisState): boolean {
  if (state.isInBlockComment) {
    if (trimmed.includes('*/')) {
      state.isInBlockComment = false;
    }
    return true;
  }
  const hasBlockStart = trimmed.includes('/*');
  const hasBlockEnd = trimmed.includes('*/');
  if (trimmed.startsWith('/*') && !hasBlockEnd) {
    state.isInBlockComment = true;
    return true;
  }
  if (hasBlockStart && !hasBlockEnd) {
    state.isInBlockComment = true;
  }
  return isCommentLine(trimmed);
}

function trackFunctionScopes(trimmed: string, index: number, state: AnalysisState): void {
  if (asyncFunctionPattern.test(trimmed)) {
    state.functionStack.push({
      startLine: index,
      braceDepth: state.braceDepth,
      isAsync: true,
      hasAwait: false,
      hasThenCatch: false,
    });
  }

  const currentFunction = state.functionStack.at(-1);
  if (currentFunction) {
    if (awaitPattern.test(trimmed)) {
      currentFunction.hasAwait = true;
    }
    if (thenCatchPattern.test(trimmed)) {
      currentFunction.hasThenCatch = true;
    }
  }
}

function emitClosedFunctionIssues(
  top: FunctionScope,
  lines: ReadonlyArray<string>,
  filePath: string,
  issues: Array<AuditIssue>,
): void {
  if (top.isAsync && !top.hasAwait) {
    issues.push({
      severity: 'low',
      message: 'async function does not use await — the async keyword is unnecessary.',
      filePath,
      line: top.startLine + 1,
      snippet: (lines[top.startLine] ?? '').trim().slice(0, 120),
      recommendation: 'Remove the async keyword or add the necessary await expressions.',
    });
  }

  if (top.isAsync && top.hasAwait && top.hasThenCatch) {
    issues.push({
      severity: 'medium',
      message: 'Mixing .then()/.catch() with async/await in the same function reduces readability.',
      filePath,
      line: top.startLine + 1,
      snippet: (lines[top.startLine] ?? '').trim().slice(0, 120),
      recommendation:
        'Refactor to use only async/await with try/catch for consistent error handling.',
    });
  }
}

function popClosedFunctions(
  index: number,
  state: AnalysisState,
  lines: ReadonlyArray<string>,
  filePath: string,
  issues: Array<AuditIssue>,
): void {
  while (state.functionStack.length > 0) {
    const top = state.functionStack.at(-1);
    if (top && state.braceDepth <= top.braceDepth && index > top.startLine) {
      state.functionStack.pop();
      emitClosedFunctionIssues(top, lines, filePath, issues);
    } else {
      break;
    }
  }
}

function analyzeFile(content: string, filePath: string): Array<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  const lines = content.split('\n');

  const state: AnalysisState = {
    loopStack: [],
    functionStack: [],
    braceDepth: 0,
    isInBlockComment: false,
  };

  for (let index = 0; index < lines.length; index++) {
    const rawLine = lines[index] ?? '';
    const trimmed = rawLine.trim();

    if (shouldSkipLine(trimmed, state)) continue;

    /* Strip string literal contents so patterns inside strings are ignored */
    const codeOnly = stripStringLiterals(trimmed);

    trackFunctionScopes(codeOnly, index, state);

    const hasCallbackLoop = callbackLoopPattern.test(codeOnly);
    const isCallbackLoopExempt = hasCallbackLoop && isInPromiseCombinatorContext(lines, index);
    const loopResult = updateLoopStack(
      codeOnly,
      state.loopStack,
      state.braceDepth,
      hasCallbackLoop,
      isCallbackLoopExempt,
    );
    state.braceDepth = loopResult.depth;

    const isAwaitAlreadyReported = state.loopStack.some((loop) => loop.hasReportedAwait);
    const awaitInLoopIssue = checkAwaitInLoop(
      codeOnly,
      trimmed,
      index,
      state.loopStack.length > 0 && !isAwaitAlreadyReported,
      filePath,
    );
    if (awaitInLoopIssue) {
      issues.push(awaitInLoopIssue);
      for (const loop of state.loopStack) loop.hasReportedAwait = true;
    }

    const promiseAntiIssue = checkPromiseConstructorAntiPattern(codeOnly, trimmed, index, filePath);
    if (promiseAntiIssue) issues.push(promiseAntiIssue);

    popClosedFunctions(index, state, lines, filePath, issues);
  }

  return issues;
}

/* ------------------------------------------------------------------ */
/*  Aspect implementation                                              */
/* ------------------------------------------------------------------ */

export class AsyncPatternsAspect implements AuditAspect {
  public readonly id = 'async-patterns' as AspectId;
  public readonly name = 'Async/Await Anti-Patterns';
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);

    for (const file of sourceFiles) {
      const relativePath = toRelativePosixPath(file, context.projectRoot);
      const content = context.isPullRequestMode
        ? await context.getDiff(file)
        : await context.readFile(file);

      if (!content) {
        continue;
      }
      const fileIssues = analyzeFile(content, relativePath);
      issues.push(...fileIssues);
    }

    const score = sourceFiles.length > 0 ? computeScore(issues, sourceFiles.length) : 100;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} async/await anti-pattern(s).`
          : 'No async/await anti-patterns found.',
      details: `Analyzed ${sourceFiles.length.toString()} source files for async/await anti-patterns.`,
      issues,
    };
  }
}
