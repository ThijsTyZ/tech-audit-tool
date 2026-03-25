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

function extractSmallFunctions(content: string, filePath: string): ReadonlyArray<FunctionBody> {
  const results: Array<FunctionBody> = [];
  const lines = content.split('\n');

  let currentFunction: { readonly name: string; readonly startLine: number } | undefined;
  let braceDepth = 0;
  let functionBraceStart = 0;
  const bodyLines: Array<string> = [];

  for (const [index, line] of lines.entries()) {
    if (!currentFunction) {
      const namedMatch = namedFunctionPattern.exec(line);
      const arrowMatch = arrowAssignmentStartPattern.exec(line);
      const match = namedMatch ?? arrowMatch;
      if (match) {
        const name = match[1];
        if (name && line.includes('{')) {
          currentFunction = { name, startLine: index + 1 };
          braceDepth = 0;
          functionBraceStart = 0;
          bodyLines.length = 0;

          for (const character of line) {
            if (character === '{') {
              braceDepth++;
              if (functionBraceStart === 0) functionBraceStart = braceDepth;
            }
            if (character === '}') braceDepth--;
          }
          continue;
        }
      }
    }

    if (currentFunction) {
      bodyLines.push(line);

      for (const character of line) {
        if (character === '{') braceDepth++;
        if (character === '}') braceDepth--;
      }

      if (braceDepth < functionBraceStart) {
        const bodyLength = bodyLines.length;
        if (bodyLength >= 5 && bodyLength <= 25) {
          const normalized = normalizeTokens(bodyLines.join('\n'));
          if (normalized.length >= 5) {
            results.push({
              name: currentFunction.name,
              filePath,
              startLine: currentFunction.startLine,
              normalizedTokens: normalized,
            });
          }
        }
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
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    // Collect all call signatures across files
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

    // Find duplicates (same call in 2+ different files)
    const duplicateGroups: Array<DuplicateCallGroup> = [];
    for (const [signature, occurrences] of signatureMap) {
      // Only flag when the same pattern appears in multiple different files
      const uniqueFiles = new Set(occurrences.map((occurrence) => occurrence.filePath));
      if (uniqueFiles.size >= 2) {
        duplicateGroups.push({ pattern: signature, occurrences });
      }
    }

    for (const group of duplicateGroups) {
      const deduction = Math.min(10, group.occurrences.length * 2);
      score -= deduction;

      const locationList = group.occurrences
        .map(
          (occurrence) =>
            `  - ${toRelativePosixPath(occurrence.filePath, context.projectRoot)}:${occurrence.line.toString()}`,
        )
        .join('\n');

      const uniqueRelativeFiles = new Set(
        group.occurrences.map((occurrence) =>
          toRelativePosixPath(occurrence.filePath, context.projectRoot),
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

    // Second pass: intra-file structural similarity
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
              score -= 3;
              issues.push({
                severity: 'low',
                message: `Structurally similar functions "${functionA.name}" (line ${functionA.startLine.toString()}) and "${functionB.name}" (line ${functionB.startLine.toString()}) in ${file}`,
                filePath: file,
                line: functionA.startLine,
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

    score = Math.max(0, score);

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
}
