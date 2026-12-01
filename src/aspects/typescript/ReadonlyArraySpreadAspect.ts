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

/**
 * Detects ReadonlyArray-to-Array spread anti-patterns in TypeScript code.
 *
 * Common patterns detected:
 * 1. `[...readonlyArray]` used solely to convert ReadonlyArray to Array
 * 2. `Array.from(readonlyArray)` used as a type conversion
 * 3. Spread into new array just to call mutating methods (.sort, .reverse, .splice)
 */

interface SpreadOccurrence {
  readonly filePath: string;
  readonly line: number;
  readonly snippet: string;
  readonly pattern: string;
}

const spreadMutatePattern = /\[\.\.\.(\w+)\]\s*\.\s*(sort|reverse|splice|fill|copyWithin)\s*\(/;
const standaloneSpreadPattern =
  /(?:const|let|var)\s+(\w+)\s*(?::\s*Array<[^>]+>\s*)?=\s*\[\.\.\.(\w+)\]\s*;/;
const arrayFromPattern = /Array\.from\s*\(\s*(\w+)\s*\)/;
const fullCallPattern = /Array\.from\s*\(\s*\w+\s*,/;
const arrayLikeNamePattern = /(?:s|Items|List|Array|Elements|Entries|Results|Files|Names)$/i;

function checkSpreadMutate(
  line: string,
  trimmed: string,
  index: number,
  filePath: string,
): SpreadOccurrence | undefined {
  const match = spreadMutatePattern.exec(line);
  if (!match) return undefined;
  return {
    filePath,
    line: index + 1,
    snippet: trimmed.slice(0, 120),
    pattern: `Spread-then-mutate: [...${match[1] ?? ''}].${match[2] ?? ''}()`,
  };
}

function checkStandaloneSpread(
  line: string,
  trimmed: string,
  index: number,
  filePath: string,
): SpreadOccurrence | undefined {
  const match = standaloneSpreadPattern.exec(line);
  if (!match) return undefined;

  const variableName = match[1] ?? '';
  const sourceName = match[2] ?? '';

  if (
    variableName.toLowerCase().includes(sourceName.toLowerCase()) ||
    sourceName.toLowerCase().includes(variableName.toLowerCase()) ||
    variableName.startsWith('mutable') ||
    variableName.startsWith('writable')
  ) {
    return {
      filePath,
      line: index + 1,
      snippet: trimmed.slice(0, 120),
      pattern: `Likely ReadonlyArray spread conversion: ${sourceName} → ${variableName}`,
    };
  }
  return undefined;
}

function checkArrayFrom(
  line: string,
  trimmed: string,
  index: number,
  filePath: string,
): SpreadOccurrence | undefined {
  const match = arrayFromPattern.exec(line);
  if (!match) return undefined;

  const argument = match[1] ?? '';
  if (arrayLikeNamePattern.test(argument) && !fullCallPattern.test(line)) {
    return {
      filePath,
      line: index + 1,
      snippet: trimmed.slice(0, 120),
      pattern: `Array.from() on likely-array: ${argument}`,
    };
  }
  return undefined;
}

function detectReadonlySpreadPatterns(
  content: string,
  filePath: string,
): ReadonlyArray<SpreadOccurrence> {
  const occurrences: Array<SpreadOccurrence> = [];
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }

    const spreadMutate = checkSpreadMutate(line, trimmed, index, filePath);
    if (spreadMutate) {
      occurrences.push(spreadMutate);
      continue;
    }

    const standalone = checkStandaloneSpread(line, trimmed, index, filePath);
    if (standalone) occurrences.push(standalone);

    const arrayFrom = checkArrayFrom(line, trimmed, index, filePath);
    if (arrayFrom) occurrences.push(arrayFrom);
  }

  return occurrences;
}

export class ReadonlyArraySpreadAspect implements AuditAspect {
  public readonly id = 'readonly-array-spread' as AspectId;
  public readonly name = 'ReadonlyArray Spread Detection';
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const occurrences = detectReadonlySpreadPatterns(content, file);

        for (const occurrence of occurrences) {
          score -= 2;
          issues.push({
            severity: 'low',
            message: `ReadonlyArray spread pattern: ${occurrence.pattern}`,
            filePath: toRelativePosixPath(occurrence.filePath, context.projectRoot),
            line: occurrence.line,
            snippet: occurrence.snippet,
            recommendation:
              'Consider adjusting the parameter type to accept a mutable Array, or use toSorted()/toReversed() (ES2023) instead of spreading into a new array for sorting/reversing.',
          });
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
          ? `Found ${issues.length.toString()} ReadonlyArray spread pattern(s).`
          : 'No ReadonlyArray spread anti-patterns found.',
      details: `Scanned ${sourceFiles.length.toString()} TypeScript files for ReadonlyArray-to-Array conversion patterns.`,
      issues,
    };
  }
}
