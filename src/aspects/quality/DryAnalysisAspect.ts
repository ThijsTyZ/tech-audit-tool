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

interface CallOccurrence {
  readonly filePath: string;
  readonly line: number;
  readonly rawLine: string;
}

interface DuplicateCallGroup {
  readonly pattern: string;
  readonly occurrences: ReadonlyArray<CallOccurrence>;
}

function normalizeCallSignature(call: string): string {
  return call.replaceAll(/\s+/g, ' ').trim();
}

/**
 * Extracts function calls that are candidates for DRY analysis.
 * Focuses on patterns that are likely to indicate duplicated logic:
 * - glob/file-matching calls with the same patterns
 * - identical exec/command calls
 * - repeated identical multi-argument function calls
 */
function extractCallSignatures(
  content: string,
  filePath: string,
): ReadonlyArray<{ readonly signature: string; readonly occurrence: CallOccurrence }> {
  const results: Array<{ readonly signature: string; readonly occurrence: CallOccurrence }> = [];
  const lines = content.split('\n');

  // Match function calls with glob patterns or string arguments
  const callPatterns = [
    // fastGlob / glob calls with pattern arguments
    /(?:fastGlob|glob|globSync)\s*\(\s*(\[.*?\]|['"`].*?['"`])/,
    // exec/execSync calls with string arguments
    /(?:execSync|exec|execFile|execFileSync|spawnSync)\s*\(\s*(['"`].*?['"`])/,
    // Identical multi-line utility function calls
    /(?:ensureDockerImage|runDockerContainer)\s*\([^)]+\)/,
  ];

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

    for (const pattern of callPatterns) {
      const match = pattern.exec(line);
      if (match) {
        // Normalize the signature for comparison
        const signature = normalizeCallSignature(match[0]);
        results.push({
          signature,
          occurrence: {
            filePath,
            line: index + 1,
            rawLine: trimmed.slice(0, 120),
          },
        });
      }
    }
  }

  return results;
}

interface FunctionBody {
  readonly name: string;
  readonly filePath: string;
  readonly startLine: number;
  readonly normalizedTokens: ReadonlyArray<string>;
}

const jsKeywords = new Set([
  'if',
  'else',
  'for',
  'while',
  'do',
  'return',
  'const',
  'let',
  'var',
  'function',
  'class',
  'new',
  'typeof',
  'instanceof',
  'in',
  'of',
  'break',
  'continue',
  'switch',
  'case',
  'default',
  'try',
  'catch',
  'throw',
  'async',
  'await',
  'yield',
  'import',
  'export',
  'from',
  'null',
  'undefined',
  'true',
  'false',
  'this',
]);

// Matches strings, numbers, identifiers, and structural punctuation
const stringTokenPattern = /(['"`])(?:(?!\1).)*\1/g;
const codeTokenPattern = /\d+(?:\.\d+)?|[a-zA-Z_$]\w*|[{}()[\];,.:<>=+\-*/]/g;

function normalizeTokens(body: string): ReadonlyArray<string> {
  const tokens: Array<string> = [];

  // First replace string literals with placeholder
  const withoutStrings = body.replaceAll(stringTokenPattern, '$STR');

  codeTokenPattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = codeTokenPattern.exec(withoutStrings)) !== null) {
    const token = match[0];
    if (token === '$STR') {
      tokens.push('$STR');
    } else if (/^\d/.test(token)) {
      tokens.push('$NUM');
    } else if (jsKeywords.has(token)) {
      tokens.push(token);
    } else if (/^[a-zA-Z_$]/.test(token)) {
      tokens.push('$ID');
    } else {
      tokens.push(token);
    }
  }

  return tokens;
}

const namedFunctionPattern = /function\s+(\w+)\s*\(/;
const arrowAssignmentStartPattern = /(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?\(/;

function countBracesInLine(line: string): { readonly opens: number; readonly closes: number } {
  let opens = 0;
  let closes = 0;
  for (const character of line) {
    if (character === '{') opens++;
    if (character === '}') closes++;
  }
  return { opens, closes };
}

function tryMatchFunctionStart(line: string): string | undefined {
  const namedMatch = namedFunctionPattern.exec(line);
  const arrowMatch = arrowAssignmentStartPattern.exec(line);
  const match = namedMatch ?? arrowMatch;
  if (match?.[1] && line.includes('{')) {
    return match[1];
  }
  return undefined;
}

function tryFinalizeFunctionBody(
  bodyLines: ReadonlyArray<string>,
  currentFunction: { readonly name: string; readonly startLine: number },
  filePath: string,
): FunctionBody | undefined {
  const bodyLength = bodyLines.length;
  if (bodyLength >= 5 && bodyLength <= 25) {
    const normalized = normalizeTokens(bodyLines.join('\n'));
    if (normalized.length >= 5) {
      return {
        name: currentFunction.name,
        filePath,
        startLine: currentFunction.startLine,
        normalizedTokens: normalized,
      };
    }
  }
  return undefined;
}

function extractSmallFunctions(content: string, filePath: string): ReadonlyArray<FunctionBody> {
  const results: Array<FunctionBody> = [];
  const lines = content.split('\n');

  let currentFunction: { readonly name: string; readonly startLine: number } | undefined;
  let braceDepth = 0;
  let functionBraceStart = 0;
  const bodyLines: Array<string> = [];

  for (const [index, line] of lines.entries()) {
    if (!currentFunction) {
      const name = tryMatchFunctionStart(line);
      if (name) {
        currentFunction = { name, startLine: index + 1 };
        bodyLines.length = 0;
        const { opens, closes } = countBracesInLine(line);
        functionBraceStart = opens > 0 ? 1 : 0;
        braceDepth = opens - closes;
        continue;
      }
    }

    if (currentFunction) {
      bodyLines.push(line);
      const { opens, closes } = countBracesInLine(line);
      braceDepth += opens - closes;

      if (braceDepth < functionBraceStart) {
        const result = tryFinalizeFunctionBody(bodyLines, currentFunction, filePath);
        if (result) results.push(result);
        currentFunction = undefined;
        bodyLines.length = 0;
      }
    }
  }

  return results;
}

function tokenSimilarity(a: ReadonlyArray<string>, b: ReadonlyArray<string>): number {
  if (a.length === 0 && b.length === 0) return 1;
  if (a.length === 0 || b.length === 0) return 0;

  const maxLength = Math.max(a.length, b.length);
  const minLength = Math.min(a.length, b.length);

  // Quick length-ratio check: if lengths differ by more than 40%, skip
  if (minLength / maxLength < 0.6) return 0;

  let matchCount = 0;
  const usedIndices = new Set<number>();

  for (const tokenA of a) {
    for (const [bIndex, tokenB] of b.entries()) {
      if (!usedIndices.has(bIndex) && tokenB === tokenA) {
        matchCount++;
        usedIndices.add(bIndex);
        break;
      }
    }
  }

  return matchCount / maxLength;
}

export class DryAnalysisAspect implements AuditAspect {
  public readonly id = 'dry-analysis' as AspectId;
  public readonly name = 'DRY Analysis';

  public async run(context: AuditContext): Promise<AspectResult> {
    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    const signatureMap = await this.collectSignatures(context, sourceFiles);
    const { issues: duplicationIssues, deduction: dupDeduction } = this.findDuplicateGroups(
      signatureMap,
      context.projectRoot,
    );
    const { issues: similarityIssues, deduction: simDeduction } =
      await this.findStructuralSimilarities(context, sourceFiles);

    const issues = [...duplicationIssues, ...similarityIssues];
    const score = Math.max(0, 100 - dupDeduction - simDeduction);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} duplication issue(s).`
          : 'No significant call duplication or structural similarity found.',
      details: `Analyzed ${sourceFiles.length.toString()} source files for repeated function call patterns and structurally similar functions.`,
      issues,
    };
  }

  private async collectSignatures(
    context: AuditContext,
    sourceFiles: ReadonlyArray<string>,
  ): Promise<Map<string, Array<CallOccurrence>>> {
    const signatureMap = new Map<string, Array<CallOccurrence>>();

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const calls = extractCallSignatures(content, file);

        for (const { signature, occurrence } of calls) {
          const existing = signatureMap.get(signature);
          if (existing) {
            existing.push(occurrence);
          } else {
            signatureMap.set(signature, [occurrence]);
          }
        }
      } catch {
        // Ignore read errors
      }
    }

    return signatureMap;
  }

  private findDuplicateGroups(
    signatureMap: Map<string, Array<CallOccurrence>>,
    projectRoot: string,
  ): { readonly issues: ReadonlyArray<AuditIssue>; readonly deduction: number } {
    const issues: Array<AuditIssue> = [];
    let deduction = 0;

    for (const [signature, occurrences] of signatureMap) {
      const uniqueFiles = new Set(occurrences.map((occurrence) => occurrence.filePath));
      if (uniqueFiles.size < 2) continue;

      const group: DuplicateCallGroup = { pattern: signature, occurrences };
      deduction += Math.min(10, group.occurrences.length * 2);

      const locationList = group.occurrences
        .map(
          (occurrence) =>
            `  - ${toRelativePosixPath(occurrence.filePath, projectRoot)}:${occurrence.line.toString()}`,
        )
        .join('\n');

      const uniqueRelativeFiles = new Set(
        group.occurrences.map((occurrence) =>
          toRelativePosixPath(occurrence.filePath, projectRoot),
        ),
      );

      issues.push({
        severity: group.occurrences.length > 3 ? 'medium' : 'low',
        message: `Duplicated call pattern found in ${group.occurrences.length.toString()} locations across ${uniqueRelativeFiles.size.toString()} files: ${group.pattern.slice(0, 80)}`,
        details: `Identical call found in:\n${locationList}`,
        recommendation:
          'Extract this repeated call into a shared utility function to reduce duplication and ensure consistency when the pattern needs to change.',
      });
    }

    return { issues, deduction };
  }

  private async findStructuralSimilarities(
    context: AuditContext,
    sourceFiles: ReadonlyArray<string>,
  ): Promise<{ readonly issues: ReadonlyArray<AuditIssue>; readonly deduction: number }> {
    const issues: Array<AuditIssue> = [];
    let deduction = 0;

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const functions = extractSmallFunctions(content, file);

        for (const [outerIndex, functionA] of functions.entries()) {
          for (const functionB of functions.slice(outerIndex + 1)) {
            const similarity = tokenSimilarity(
              functionA.normalizedTokens,
              functionB.normalizedTokens,
            );
            if (similarity >= 0.8) {
              deduction += 3;
              issues.push({
                severity: 'low',
                // Line numbers stay out of the message: it feeds the issue fingerprint, which must
                // survive code moving above the functions (baseline, Code Scanning).
                message: `Structurally similar functions "${functionA.name}" and "${functionB.name}" in ${file}`,
                filePath: file,
                line: functionA.startLine,
                details: `"${functionA.name}" starts at line ${functionA.startLine.toString()}, "${functionB.name}" at line ${functionB.startLine.toString()}.`,
                recommendation:
                  'These functions have very similar structure. Consider extracting the common logic into a shared helper to reduce duplication.',
              });
            }
          }
        }
      } catch {
        // Ignore read errors
      }
    }

    return { issues, deduction };
  }
}
