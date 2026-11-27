import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { calculateDensityScore } from '../../utils/aspectScoring';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';
import { extractChangedLineRangesByFile, type LineRange } from '../../utils/unifiedDiff';

// Query-issuing methods across Prisma, TypeORM, and Sequelize. Calling one of
// these inside a loop over a collection means one round-trip per iteration.
const ormQueryCallPattern =
  /\.(?:findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|findAll|findOne|findOneBy|findOneOrFail|findByPk|findAndCountAll|count|aggregate)\s*\(/;

// Methods on these ORMs that fetch full entities and accept a scoping option
// (Prisma `select`, Sequelize `attributes`, TypeORM `select`/`relations`).
const scopableFetchPattern = /\.(?:findMany|findAll|findFirst|findUnique|findOne)\s*\(/g;
const scopingKeyPattern = /\b(?:select|attributes|relations)\s*:/;

const loopStartPattern = /\b(?:for|while|do)\s*[({]/;
const callbackLoopPattern = /\.(?:forEach|map|filter|reduce|flatMap|some|every)\s*\(/;

const forOfInVariablePattern = /\bfor\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+(?:of|in)\s+/;
// The optional `(` and whitespace before the name do not change which name is captured, so
// they are left out; the lookbehind starts the match only at the beginning of an identifier.
// Both keep the search linear instead of rescanning identifier and whitespace runs.
const callbackParameterNamePattern = /(?<![\w$])([A-Za-z_$][\w$]*)\s*(?:\)\s*)?(?:,|=>)/;

interface LoopContext {
  readonly depth: number;
  readonly isCallbackStyle: boolean;
  readonly variableName: string | undefined;
}

function extractLoopVariableName(trimmed: string): string | undefined {
  const forMatch = forOfInVariablePattern.exec(trimmed);
  if (forMatch) return forMatch[1];

  const callbackMatch = callbackLoopPattern.exec(trimmed);
  if (!callbackMatch) return undefined;

  const afterMethodCall = trimmed.slice(callbackMatch.index + callbackMatch[0].length);
  return callbackParameterNamePattern.exec(afterMethodCall)?.[1];
}

function pushLoopContexts(
  trimmed: string,
  overallBraceDepth: number,
  loopStack: Array<LoopContext>,
): void {
  if (loopStartPattern.test(trimmed)) {
    loopStack.push({
      depth: overallBraceDepth,
      isCallbackStyle: false,
      variableName: extractLoopVariableName(trimmed),
    });
  }
  if (callbackLoopPattern.test(trimmed)) {
    loopStack.push({
      depth: overallBraceDepth,
      isCallbackStyle: true,
      variableName: extractLoopVariableName(trimmed),
    });
  }
}

function updateBraceDepthAndPopStaleContexts(
  line: string,
  overallBraceDepth: number,
  loopStack: Array<LoopContext>,
): number {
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

  // A loop or callback that never opened a block on its own line — a
  // brace-less single-statement for/while/do, or a one-line arrow callback —
  // is fully resolved within this line, so pop it now. Otherwise it would
  // leak into unrelated code that follows at the same brace depth.
  while (loopStack.length > 0 && (loopStack.at(-1)?.depth ?? -1) >= depth) {
    loopStack.pop();
  }

  return depth;
}

function checkQueryInLoop(
  trimmed: string,
  index: number,
  isInsideLoop: boolean,
  filePath: string,
): AuditIssue | undefined {
  if (!isInsideLoop || !ormQueryCallPattern.test(trimmed)) return undefined;

  return {
    severity: 'high',
    confidence: 'medium',
    message: 'ORM query issued inside a loop — likely N+1 query pattern.',
    filePath,
    line: index + 1,
    snippet: trimmed.slice(0, 120),
    recommendation:
      'Batch the lookup outside the loop (e.g. findMany/findAll with an "in" filter) instead of querying once per iteration.',
  };
}

function checkLazyRelationAccessInLoop(
  trimmed: string,
  index: number,
  loopVariableName: string | undefined,
  filePath: string,
): AuditIssue | undefined {
  if (loopVariableName === undefined) return undefined;

  const lazyRelationPattern = new RegExp(
    String.raw`\bawait\s+${loopVariableName}\.([A-Za-z_$][\w$]*)\b(?!\s*\()`,
  );
  const match = lazyRelationPattern.exec(trimmed);
  if (!match) return undefined;

  return {
    severity: 'medium',
    confidence: 'low',
    message: `Lazy relation "${match[1] ?? ''}" awaited on loop variable "${loopVariableName}" — likely one query per iteration.`,
    filePath,
    line: index + 1,
    snippet: trimmed.slice(0, 120),
    recommendation:
      'Eager-load the relation (e.g. Prisma `include`, TypeORM `relations`, Sequelize `include`) before the loop instead of lazily resolving it per item.',
  };
}

function analyzeLoops(content: string, filePath: string): Array<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  const lines = content.split('\n');
  let overallBraceDepth = 0;
  const loopStack: Array<LoopContext> = [];

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }

    pushLoopContexts(trimmed, overallBraceDepth, loopStack);
    const isInsideLoop = loopStack.length > 0;
    const innermostLoop = loopStack.at(-1);

    const queryIssue = checkQueryInLoop(trimmed, index, isInsideLoop, filePath);
    if (queryIssue) {
      issues.push(queryIssue);
    } else {
      const lazyRelationIssue = checkLazyRelationAccessInLoop(
        trimmed,
        index,
        innermostLoop?.variableName,
        filePath,
      );
      if (lazyRelationIssue) issues.push(lazyRelationIssue);
    }

    overallBraceDepth = updateBraceDepthAndPopStaleContexts(line, overallBraceDepth, loopStack);
  }

  return issues;
}

function extractBalancedParens(content: string, openParenIndex: number): string {
  let depth = 0;
  for (let index = openParenIndex; index < content.length; index += 1) {
    const character = content.charAt(index);
    if (character === '(') {
      depth += 1;
    } else if (character === ')') {
      depth -= 1;
      if (depth === 0) {
        return content.slice(openParenIndex + 1, index);
      }
    }
  }
  return content.slice(openParenIndex + 1);
}

function analyzeMissingFieldScoping(content: string, filePath: string): Array<AuditIssue> {
  const issues: Array<AuditIssue> = [];

  for (const match of content.matchAll(scopableFetchPattern)) {
    const openParenIndex = match.index + match[0].length - 1;
    const callArguments = extractBalancedParens(content, openParenIndex);
    if (scopingKeyPattern.test(callArguments)) continue;

    const line = content.slice(0, match.index).split('\n').length;
    issues.push({
      severity: 'low',
      confidence: 'low',
      message: `${match[0].replaceAll(/[.(]/g, '')} query fetches full entities without field scoping.`,
      filePath,
      line,
      recommendation:
        'Narrow the query with a select/attributes/relations option to fetch only the fields you need.',
    });
  }

  return issues;
}

function filterIssuesToChangedLines(
  issues: ReadonlyArray<AuditIssue>,
  changedRanges: ReadonlyArray<LineRange> | undefined,
): ReadonlyArray<AuditIssue> {
  if (changedRanges === undefined) return [];
  return issues.filter((issue) => {
    const line = issue.line;
    if (line === undefined) return false;
    return changedRanges.some((range) => line >= range.start && line <= range.end);
  });
}

export class OrmAntiPatternsAspect implements AuditAspect {
  public readonly id = 'orm-anti-patterns' as AspectId;
  public readonly name = 'ORM Anti-Patterns';

  public async run(context: AuditContext): Promise<AspectResult> {
    const allIssues: Array<AuditIssue> = [];

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);

    // PR mode: always analyze the full (current) file content so line-based
    // regex scanning and loop tracking see real file line numbers and full
    // surrounding context, then restrict the resulting issues to what the PR
    // actually changed.
    const changedRangesByFile = context.isPullRequestMode
      ? await this.getChangedRangesByFile(context)
      : undefined;

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);
        const fileIssues = [
          ...analyzeLoops(content, relativePath),
          ...analyzeMissingFieldScoping(content, relativePath),
        ];

        if (changedRangesByFile === undefined) {
          allIssues.push(...fileIssues);
        } else {
          const changedRanges = changedRangesByFile.get(
            path.resolve(context.projectRoot, relativePath),
          );
          allIssues.push(...filterIssuesToChangedLines(fileIssues, changedRanges));
        }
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
          ? `Found ${allIssues.length.toString()} ORM anti-pattern(s).`
          : 'No ORM anti-patterns detected.',
      details: `Scanned ${sourceFiles.length.toString()} files for N+1 queries in loops, lazy relation access in loops, and missing field scoping (Prisma/TypeORM/Sequelize).`,
      issues: allIssues,
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async getChangedRangesByFile(
    context: AuditContext,
  ): Promise<ReadonlyMap<string, ReadonlyArray<LineRange>>> {
    try {
      const diff = await context.getDiff();
      // Diff paths are relative to the git root (the monorepo root when
      // auditing a workspace), while issue paths are relative to the project
      // root — normalize both to absolute paths so they can be compared.
      const gitRoot = context.monorepoRoot ?? context.projectRoot;
      const rangesByAbsolutePath = new Map<string, ReadonlyArray<LineRange>>();
      for (const [filePath, ranges] of extractChangedLineRangesByFile(diff)) {
        rangesByAbsolutePath.set(path.resolve(gitRoot, filePath), ranges);
      }
      return rangesByAbsolutePath;
    } catch {
      return new Map();
    }
  }
}
