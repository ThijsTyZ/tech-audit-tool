import path from 'node:path';
import {
  SyntaxKind,
  VariableDeclarationKind,
  type Node,
  type NumericLiteral,
  type StringLiteral,
} from 'ts-morph';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import {
  disposeSourceFile,
  getNodeLine,
  getNodeLineText,
  parseSourceFile,
} from '../../utils/astParser';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';
import { extractChangedLineRangesByFile, type LineRange } from '../../utils/unifiedDiff';

// Numbers that are commonly acceptable and don't need constants
const allowedNumbers = new Set([
  0, 1, -1, 2, 10, 100, 1000,
  // Common ports
  80, 443, 3000, 3001, 8080, 8443,
  // Common HTTP status codes
  200, 201, 204, 301, 302, 400, 401, 403, 404, 500,
  // Array/math constants
  24, 60, 1024,
]);

interface Finding {
  readonly issue: AuditIssue;
  readonly deduction: number;
}

function isWithinConstOrReadonlyDeclaration(node: Node): boolean {
  const variableDeclarationList = node.getFirstAncestorByKind(SyntaxKind.VariableDeclarationList);
  if (variableDeclarationList?.getDeclarationKind() === VariableDeclarationKind.Const) {
    return true;
  }

  const propertyDeclaration = node.getFirstAncestorByKind(SyntaxKind.PropertyDeclaration);
  if (propertyDeclaration?.getModifiers().some((modifier) => modifier.getText() === 'readonly')) {
    return true;
  }

  return false;
}

function isWithinEnumMember(node: Node): boolean {
  return node.getFirstAncestorByKind(SyntaxKind.EnumMember) !== undefined;
}

/** Expressions that compute a returned value from the literal, rather than embed it in a structure. */
const returnValueExpressionKinds: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.ParenthesizedExpression,
  SyntaxKind.BinaryExpression,
  SyntaxKind.ConditionalExpression,
  SyntaxKind.PrefixUnaryExpression,
  SyntaxKind.AsExpression,
]);

/**
 * Whether the literal is (part of) the value a return statement computes. A literal nested in
 * a returned object, array, call or JSX element (`width={320}`) is not: it is a property of
 * that structure, not an unexplained result.
 */
function isReturnedValue(node: Node): boolean {
  let current = node.getParent();
  while (current !== undefined) {
    if (current.getKind() === SyntaxKind.ReturnStatement) return true;
    if (!returnValueExpressionKinds.has(current.getKind())) return false;
    current = current.getParent();
  }
  return false;
}

/**
 * A numeric literal is treated as "magic" only when it appears in a
 * comparison or is a returned value — array literal elements, index access,
 * function-call arguments, JSX attributes and default parameter values are
 * common, legitimate uses that don't benefit from being named constants.
 */
function isInComparisonOrReturnContext(node: NumericLiteral): boolean {
  const binaryExpression = node.getFirstAncestorByKind(SyntaxKind.BinaryExpression);
  if (binaryExpression) {
    const operator = binaryExpression.getOperatorToken().getText();
    if (['===', '!==', '==', '!=', '<', '<=', '>', '>='].includes(operator)) {
      return true;
    }
  }

  return isReturnedValue(node);
}

function detectMagicNumbers(
  sourceFile: ReturnType<typeof parseSourceFile>,
): ReadonlyArray<Finding> {
  if (!sourceFile) return [];

  const findings: Array<Finding> = [];
  const numericLiterals = sourceFile.getDescendantsOfKind(SyntaxKind.NumericLiteral);

  for (const literal of numericLiterals) {
    if (isWithinConstOrReadonlyDeclaration(literal) || isWithinEnumMember(literal)) {
      continue;
    }
    if (!isInComparisonOrReturnContext(literal)) {
      continue;
    }

    const value = literal.getLiteralValue();
    if (allowedNumbers.has(value) || Number.isNaN(value)) {
      continue;
    }

    findings.push({
      issue: {
        severity: 'low',
        message: `Magic number ${literal.getText()} in condition or return`,
        line: getNodeLine(literal),
        snippet: getNodeLineText(literal).slice(0, 120),
        recommendation:
          'Extract magic numbers into named constants to improve readability and maintainability.',
      },
      deduction: 1,
    });
  }

  return findings;
}

const commonStrings = new Set([
  // HTTP methods
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  // Encodings and content types
  'utf8',
  'ascii',
  'base64',
  'hex',
  'application/json',
  'text/html',
  'text/plain',
  'multipart/form-data',
  // DOM events
  'click',
  'submit',
  'change',
  'input',
  'focus',
  'blur',
  'keydown',
  'keyup',
  'mousedown',
  'mouseup',
  'mouseover',
  'scroll',
  'resize',
  'load',
  'error',
  // Common framework strings
  'development',
  'production',
  'test',
  'staging',
  'true',
  'false',
  'null',
  'undefined',
  'asc',
  'desc',
  'ASC',
  'DESC',
  'div',
  'span',
  'button',
  'input',
]);

function isRelevantStringLiteral(literal: StringLiteral): boolean {
  if (isWithinConstOrReadonlyDeclaration(literal)) {
    return false;
  }

  // Import specifiers ("./foo", "react") are never magic values.
  if (literal.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) !== undefined) {
    return false;
  }

  const value = literal.getLiteralValue();
  return (
    value.length >= 3 &&
    !value.startsWith('/') &&
    !value.startsWith('http') &&
    !value.includes(' ') &&
    !commonStrings.has(value)
  );
}

function detectMagicStrings(
  sourceFile: ReturnType<typeof parseSourceFile>,
): ReadonlyArray<Finding> {
  if (!sourceFile) return [];

  const findings: Array<Finding> = [];
  const stringOccurrences = new Map<string, Array<number>>();

  const stringLiterals = sourceFile.getDescendantsOfKind(SyntaxKind.StringLiteral);
  for (const literal of stringLiterals) {
    if (!isRelevantStringLiteral(literal)) continue;

    const value = literal.getLiteralValue();
    const occurrences = stringOccurrences.get(value) ?? [];
    occurrences.push(getNodeLine(literal));
    stringOccurrences.set(value, occurrences);
  }

  for (const [value, occurrences] of stringOccurrences) {
    if (occurrences.length >= 3) {
      const firstLine = occurrences[0] ?? 1;
      findings.push({
        issue: {
          severity: 'low',
          message: `Magic string "${value}" repeated ${occurrences.length.toString()} times`,
          line: firstLine,
          recommendation:
            'Extract repeated string literals into named constants to prevent typos and improve maintainability.',
        },
        deduction: 2,
      });
    }
  }

  return findings;
}

/**
 * Restricts findings to lines within the PR's changed line ranges, since in
 * PR mode we parse the full (current) file content for accurate AST analysis
 * but only want to report on what the PR actually touched.
 */
function filterFindingsToChangedLines(
  findings: ReadonlyArray<Finding>,
  changedRanges: ReadonlyArray<LineRange> | undefined,
): ReadonlyArray<Finding> {
  if (changedRanges === undefined) return [];
  return findings.filter((finding) => {
    const line = finding.issue.line;
    if (line === undefined) return false;
    return changedRanges.some((range) => line >= range.start && line <= range.end);
  });
}

export class MagicValuesAspect implements AuditAspect {
  public readonly id = 'magic-values' as AspectId;
  public readonly name = 'Magic Values Detection';
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    const changedRangesByFile = context.isPullRequestMode
      ? await this.getChangedRangesByFile(context)
      : undefined;

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);

        const sourceFile = parseSourceFile(relativePath, content);
        if (!sourceFile) continue;

        try {
          let numberFindings = detectMagicNumbers(sourceFile);
          let stringFindings = detectMagicStrings(sourceFile);

          if (changedRangesByFile !== undefined) {
            const absolutePath = path.resolve(context.projectRoot, relativePath);
            const changedRanges = changedRangesByFile.get(absolutePath);
            numberFindings = filterFindingsToChangedLines(numberFindings, changedRanges);
            stringFindings = filterFindingsToChangedLines(stringFindings, changedRanges);
          }

          for (const { issue } of [...numberFindings, ...stringFindings]) {
            issues.push({ ...issue, filePath: relativePath });
          }
        } finally {
          disposeSourceFile(sourceFile);
        }
      } catch {
        // Ignore read/parse errors
      }
    }

    // Density-based scoring: many findings in a few files are penalized more
    // gently (proportionally) than a codebase-wide spread of issues.
    const fileCount = Math.max(1, sourceFiles.length);
    const densityPenalty = Math.min(issues.length * 1.5, (issues.length / fileCount) * 30);
    const score = Math.max(0, Math.round(100 - densityPenalty));

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} magic value(s).`
          : 'No magic values detected.',
      details: `Scanned ${sourceFiles.length.toString()} files for magic numbers and repeated string literals.`,
      issues,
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
      // root — normalize both to absolute paths so they can be compared
      // (mirrors the same normalization in DiffAwareness.ts).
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
