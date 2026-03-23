import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { createGitignoreFilter, toRelativePosixPath } from '../../utils/fileFilters';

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

    // Pattern 1: Spread into array followed immediately by a mutating method
    // e.g., [...items].sort(), [...items].reverse(), [...items].splice()
    const spreadMutatePattern = /\[\.\.\.(\w+)\]\s*\.\s*(sort|reverse|splice|fill|copyWithin)\s*\(/;
    const spreadMutateMatch = spreadMutatePattern.exec(line);
    if (spreadMutateMatch) {
      occurrences.push({
        filePath,
        line: index + 1,
        snippet: trimmed.slice(0, 120),
        pattern: `Spread-then-mutate: [...${spreadMutateMatch[1] ?? ''}].${spreadMutateMatch[2] ?? ''}()`,
      });
      continue;
    }

    // Standalone spread that looks like a ReadonlyArray-to-Array type conversion
    // Only flag if the variable name suggests it's for mutability
    const standaloneSpreadPattern =
      /(?:const|let|var)\s+(\w+)\s*(?::\s*Array<[^>]+>\s*)?=\s*\[\.\.\.(\w+)\]\s*;/;
    const standaloneMatch = standaloneSpreadPattern.exec(line);
    if (standaloneMatch) {
      const variableName = standaloneMatch[1] ?? '';
      const sourceName = standaloneMatch[2] ?? '';
      // Skip if the names are very different (likely a legitimate copy)
      // Flag if names are similar or suggest type conversion
      if (
        variableName.toLowerCase().includes(sourceName.toLowerCase()) ||
        sourceName.toLowerCase().includes(variableName.toLowerCase()) ||
        variableName.startsWith('mutable') ||
        variableName.startsWith('writable')
      ) {
        occurrences.push({
          filePath,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          pattern: `Likely ReadonlyArray spread conversion: ${sourceName} → ${variableName}`,
        });
      }
    }

    // Pattern 3: Array.from() used on what looks like an array (not Set/Map/NodeList)
    // e.g., Array.from(readonlyItems) where readonlyItems is likely already an array
    const arrayFromPattern = /Array\.from\s*\(\s*(\w+)\s*\)/;
    const arrayFromMatch = arrayFromPattern.exec(line);
    if (arrayFromMatch) {
      const argument = arrayFromMatch[1] ?? '';
      // Heuristic: if the argument name ends with s, Items, List, Array, etc.
      // it's likely already an array
      if (/(?:s|Items|List|Array|Elements|Entries|Results|Files|Names)$/i.test(argument)) {
        // Only flag if there's no mapping function (second argument)
        const fullCallPattern = /Array\.from\s*\(\s*\w+\s*,/;
        if (!fullCallPattern.test(line)) {
          occurrences.push({
            filePath,
            line: index + 1,
            snippet: trimmed.slice(0, 120),
            pattern: `Array.from() on likely-array: ${argument}`,
          });
        }
      }
    }
  }

  return occurrences;
}

export class ReadonlyArraySpreadAspect implements AuditAspect {
  public readonly id = 'readonly-array-spread' as AspectId;
  public readonly name = 'ReadonlyArray Spread Detection';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const baseFiles = context.isPrMode ? await context.getChangedFiles() : context.files;
    const sourceExtensions = ['.ts', '.tsx'];

    const sourceFiles = baseFiles.filter((file) => {
      const relativePosixPath = toRelativePosixPath(file, context.projectRoot);
      return (
        !ig.ignores(relativePosixPath) &&
        !file.includes('node_modules') &&
        !file.includes('dist') &&
        !file.includes('.test.') &&
        !file.includes('.spec.') &&
        !file.includes('__tests__') &&
        sourceExtensions.some((extension) => file.endsWith(extension))
      );
    });

    for (const file of sourceFiles) {
      try {
        const content = context.isPrMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        const occurrences = detectReadonlySpreadPatterns(content, file);

        for (const occurrence of occurrences) {
          score -= 2;
          issues.push({
            severity: 'low',
            message: `ReadonlyArray spread pattern: ${occurrence.pattern}`,
            filePath: occurrence.filePath,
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
