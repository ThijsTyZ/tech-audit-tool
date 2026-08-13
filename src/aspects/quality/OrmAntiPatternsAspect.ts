import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { calculateDensityScore } from '../../utils/aspectScoring';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';

// Query-issuing methods across Prisma, TypeORM, and Sequelize. Calling one of
// these inside a loop over a collection means one round-trip per iteration.
const ormQueryCallPattern =
  /\.(?:findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findMany|findOne|findOneBy|findOneOrFail|findByPk|findAndCountAll|count|aggregate)\s*\(/;

// Methods on these ORMs that fetch full entities and accept a scoping option
// (Prisma `select`, Sequelize `attributes`, TypeORM `select`/`relations`).
const scopableFetchPattern = /\.(?:findMany|findAll|findFirst|findUnique|findOne)\s*\(/g;
const scopingKeyPattern = /\b(?:select|attributes|relations)\s*:/;

const loopStartPattern = /\b(?:for|while|do)\s*[({]/;
const callbackLoopPattern = /\.(?:forEach|map|filter|reduce|flatMap|some|every)\s*\(/;

const forOfInVariablePattern = /\bfor\s*\(\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s+(?:of|in)\s+/;
const callbackParameterNamePattern = /\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*(?:,|=>)/;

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

function updateBraceDepthAndLoopStack(
  line: string,
  trimmed: string,
  overallBraceDepth: number,
  loopStack: Array<LoopContext>,
): number {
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
    String.raw`\bawait\s+${loopVariableName}\.([A-Za-z_$][\w$]*)(?!\s*\()`,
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

    overallBraceDepth = updateBraceDepthAndLoopStack(line, trimmed, overallBraceDepth, loopStack);
    const isInsideLoop = loopStack.length > 0;
    const innermostLoop = loopStack.at(-1);

    const queryIssue = checkQueryInLoop(trimmed, index, isInsideLoop, filePath);
    if (queryIssue) {
      issues.push(queryIssue);
      continue;
    }

    const lazyRelationIssue = checkLazyRelationAccessInLoop(
      trimmed,
      index,
      innermostLoop?.variableName,
      filePath,
    );
    if (lazyRelationIssue) issues.push(lazyRelationIssue);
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

export class OrmAntiPatternsAspect implements AuditAspect {
  public readonly id = 'orm-anti-patterns' as AspectId;
  public readonly name = 'ORM Anti-Patterns';

  public async run(context: AuditContext): Promise<AspectResult> {
    const allIssues: Array<AuditIssue> = [];

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        allIssues.push(
          ...analyzeLoops(content, file),
          ...analyzeMissingFieldScoping(content, file),
        );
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
}
