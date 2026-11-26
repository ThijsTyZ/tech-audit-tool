import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { calculateDensityScore } from '../../utils/aspectScoring';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';

const jsonClonePattern = /JSON\.parse\s*\(\s*JSON\.stringify\s*\(/;
const newRegExpPattern = /new\s+RegExp\s*\(/;
const loopStartPattern = /\b(?:for|while|do)\s*[({]/;
const callbackLoopPattern = /\.(?:forEach|map|filter|reduce|flatMap|some|every|find)\s*\(/;
const emptyFindPattern = /\.find\s*\(\s*\{\s*\}\s*\)/;
const findAllPattern = /\.findAll\s*\(\s*\)/;
// eslint-disable-next-line sonarjs/super-linear-regex -- matched against one source line, so the input stays short
const selectAllPattern = /SELECT\s+\*\s+FROM\s+(?!.*\bLIMIT\b)/i;
// Also matches a named import called directly, not only a call through the fs module.
const syncFsPattern = /\b(?:readFileSync|writeFileSync|appendFileSync|mkdirSync|readdirSync)\s*\(/;
/** The rest of a declaration after the variable name, when it initialises or types a string. */
const stringDeclarationRestPattern = /^\s*(?:=\s*['"`]|:\s*string\b)/;
const stringLiteralStartPattern = /^['"`]/;
const chattyApiPattern = /(?:fetch|axios\.(?:get|post|put|patch|delete))\s*\(/;

interface LoopContext {
  readonly depth: number;
  readonly isCallbackStyle: boolean;
}

function checkRegExpInLoop(
  trimmed: string,
  index: number,
  isInsideLoop: boolean,
  filePath: string,
): AuditIssue | undefined {
  if (isInsideLoop && newRegExpPattern.test(trimmed)) {
    return {
      severity: 'medium',
      message: 'new RegExp() inside a loop — consider compiling the regex outside the loop.',
      filePath,
      line: index + 1,
      snippet: trimmed.slice(0, 120),
      recommendation:
        'Move the RegExp construction outside the loop to avoid recompiling on every iteration.',
    };
  }
  return undefined;
}

function checkJsonClone(trimmed: string, index: number, filePath: string): AuditIssue | undefined {
  if (jsonClonePattern.test(trimmed)) {
    return {
      severity: 'low',
      message: 'JSON.parse(JSON.stringify()) used for deep cloning.',
      filePath,
      line: index + 1,
      snippet: trimmed.slice(0, 120),
      recommendation:
        'Use structuredClone() (ES2022) for deep cloning. It handles circular references and is more performant.',
    };
  }
  return undefined;
}

/**
 * Whether the declaration of `name` closest above `index` declares a string. The closest
 * declaration approximates the variable's scope, so a same-named string in another function
 * does not turn a numeric accumulator into a string.
 */
function isDeclaredAsString(lines: ReadonlyArray<string>, index: number, name: string): boolean {
  const declarationPattern = new RegExp(String.raw`\b(?:let|var)\s+${name}\b`);
  for (let lineIndex = index; lineIndex >= 0; lineIndex--) {
    const line = lines[lineIndex] ?? '';
    const match = declarationPattern.exec(line);
    if (match !== null) {
      return stringDeclarationRestPattern.test(line.slice(match.index + match[0].length));
    }
  }
  return false;
}

/**
 * Flags `x += ...` in a loop only when it builds a string: `x` was declared as a string, or the
 * appended value is a string literal. Numeric accumulation (`count += items.length`) is fine.
 */
function checkStringConcatInLoop(
  trimmed: string,
  index: number,
  isInsideLoop: boolean,
  lines: ReadonlyArray<string>,
  filePath: string,
): AuditIssue | undefined {
  if (!isInsideLoop || !trimmed.includes('+=')) return undefined;

  const concatMatch = /\b(\w+)\s*\+=/.exec(trimmed);
  if (!concatMatch) return undefined;

  const afterOperator = trimmed.slice(trimmed.indexOf('+=') + 2).trim();
  const isStringConcatenation =
    stringLiteralStartPattern.test(afterOperator) ||
    isDeclaredAsString(lines, index, concatMatch[1] ?? '');
  if (!isStringConcatenation) return undefined;

  return {
    severity: 'low',
    message: 'String concatenation with += inside a loop.',
    filePath,
    line: index + 1,
    snippet: trimmed.slice(0, 120),
    recommendation:
      'Collect values in an array and use .join() instead of += in loops for better performance.',
  };
}

function updateBraceDepthAndLoopStack(
  line: string,
  trimmed: string,
  overallBraceDepth: number,
  loopStack: Array<LoopContext>,
): number {
  if (loopStartPattern.test(trimmed)) {
    loopStack.push({ depth: overallBraceDepth, isCallbackStyle: false });
  }
  if (callbackLoopPattern.test(trimmed)) {
    loopStack.push({ depth: overallBraceDepth, isCallbackStyle: true });
  }

  let depth = overallBraceDepth;
  for (const character of line) {
    if (character === '{') depth++;
    if (character === '}') {
      depth--;
      while (loopStack.length > 0 && (loopStack.at(-1)?.depth ?? -1) >= depth) {
        loopStack.pop();
      }
    }
  }

  // Clean up brace-less callback contexts
  while (
    loopStack.length > 0 &&
    loopStack.at(-1)?.isCallbackStyle === true &&
    (loopStack.at(-1)?.depth ?? -1) >= depth
  ) {
    loopStack.pop();
  }

  return depth;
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

    overallBraceDepth = updateBraceDepthAndLoopStack(line, trimmed, overallBraceDepth, loopStack);
    const isInsideLoop = loopStack.length > 0;

    const regexpIssue = checkRegExpInLoop(trimmed, index, isInsideLoop, filePath);
    if (regexpIssue) issues.push(regexpIssue);

    const jsonIssue = checkJsonClone(trimmed, index, filePath);
    if (jsonIssue) issues.push(jsonIssue);

    const concatIssue = checkStringConcatInLoop(trimmed, index, isInsideLoop, lines, filePath);
    if (concatIssue) issues.push(concatIssue);

    // Fetch-all without pagination
    if (
      emptyFindPattern.test(trimmed) ||
      findAllPattern.test(trimmed) ||
      selectAllPattern.test(trimmed)
    ) {
      issues.push({
        severity: 'medium',
        message: 'Database query without filtering or pagination',
        filePath,
        line: index + 1,
        snippet: trimmed.slice(0, 120),
        recommendation:
          'Add filtering, pagination (LIMIT/OFFSET), or cursor-based pagination to prevent loading entire tables into memory.',
      });
    }

    // Synchronous file operations
    if (syncFsPattern.test(trimmed)) {
      issues.push({
        severity: 'medium',
        message: 'Synchronous file system operation',
        filePath,
        line: index + 1,
        snippet: trimmed.slice(0, 120),
        recommendation:
          'Use async file system operations (fs.promises) to avoid blocking the event loop, especially in request handlers.',
      });
    }
  }

  // Detect chatty API patterns (multiple fetch/axios calls in same function)
  let apiCallCount = 0;
  for (const line of lines) {
    if (chattyApiPattern.test(line.trim())) {
      apiCallCount++;
    }
  }
  if (apiCallCount >= 4) {
    issues.push({
      severity: 'low',
      message: `${apiCallCount.toString()} separate API calls in a single file — consider batching`,
      filePath,
      recommendation:
        'Multiple sequential API calls can be slow. Consider batching requests, using GraphQL, or creating a backend aggregation endpoint.',
    });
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
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        allIssues.push(...analyzeFile(content, file));
      } catch {
        // Ignore read errors
      }
    }

    const score = calculateDensityScore(allIssues, sourceFiles.length);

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
