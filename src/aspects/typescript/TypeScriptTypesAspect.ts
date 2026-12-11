import ignore from 'ignore';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
  type Severity,
} from '../../types';
import { fileFilters } from '../../utils/fileFilters';

type TypeCountKey = 'anyType' | 'objectType' | 'functionType';

interface UnsafeTypePattern {
  readonly regex: RegExp;
  readonly typeName: string;
  readonly countKey: TypeCountKey;
  readonly severity: Severity;
  readonly deduction: number;
  readonly recommendation: string;
}

const unsafeTypePatterns: ReadonlyArray<UnsafeTypePattern> = [
  {
    regex: /:\s*any\b/,
    typeName: 'any',
    countKey: 'anyType',
    severity: 'high',
    deduction: 5,
    recommendation:
      'Avoid using "any". It disables type checking. Use "unknown" or a specific type instead.',
  },
  {
    regex: /:\s*object\b/,
    typeName: 'object',
    countKey: 'objectType',
    severity: 'medium',
    deduction: 2,
    recommendation:
      'The "object" type is too generic. Use "Record<string, unknown>" or define an interface/type for better type safety.',
  },
  {
    regex: /:\s*Function\b/,
    typeName: 'Function',
    countKey: 'functionType',
    severity: 'medium',
    deduction: 2,
    recommendation:
      'The "Function" type is unsafe as it accepts any arguments and returns any. Use a specific function signature like "() => void".',
  },
];

/** Blanks out string literal contents so `': any'` inside a string is not taken for a type. */
function stripStringLiterals(line: string): string {
  return line.replaceAll(/(['"`])(?:\\.|(?!\1).)*\1/g, '$1$1');
}

function checkLineForUnsafeTypes(
  line: string,
  trimmed: string,
  index: number,
  filePath: string,
): ReadonlyArray<{
  readonly issue: AuditIssue;
  readonly deduction: number;
  readonly countKey: TypeCountKey;
}> {
  const code = stripStringLiterals(line);
  const results: Array<{
    readonly issue: AuditIssue;
    readonly deduction: number;
    readonly countKey: TypeCountKey;
  }> = [];

  for (const pattern of unsafeTypePatterns) {
    if (pattern.regex.test(code)) {
      results.push({
        issue: {
          severity: pattern.severity,
          message: `Usage of "${pattern.typeName}" type detected`,
          filePath,
          line: index + 1,
          snippet: trimmed.slice(0, 100),
          recommendation: pattern.recommendation,
        },
        deduction: pattern.deduction,
        countKey: pattern.countKey,
      });
      break;
    }
  }

  return results;
}

function buildTypeSummary(counts: Record<TypeCountKey, number>, totalIssues: number): string {
  if (totalIssues === 0) return 'No unsafe type usage found.';

  const parts: Array<string> = [];
  if (counts.anyType > 0) parts.push(`${counts.anyType.toString()} "any" types`);
  if (counts.objectType > 0) parts.push(`${counts.objectType.toString()} "object" types`);
  if (counts.functionType > 0) parts.push(`${counts.functionType.toString()} "Function" types`);
  return `Found ${totalIssues.toString()} unsafe type usage(s): ${parts.join(', ')}`;
}

export class TypeScriptTypesAspect implements AuditAspect {
  public readonly id = 'typescript-types' as AspectId;
  public readonly name = 'TypeScript Types';
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = ignore();
    try {
      const gitignorePath = path.join(context.projectRoot, '.gitignore');
      const gitignoreContent = await fs.readFile(gitignorePath, 'utf8');
      ig.add(gitignoreContent);
    } catch {
      // Ignore if .gitignore doesn't exist or can't be read
    }

    const sourceExtensions = ['.ts', '.tsx', '.vue', '.svelte'];
    const sourceFiles = context.files.filter(
      (file) =>
        !ig.ignores(file) &&
        sourceExtensions.some((extension) => file.endsWith(extension)) &&
        fileFilters.isSourceFile(file),
    );

    const counts: Record<TypeCountKey, number> = {
      anyType: 0,
      objectType: 0,
      functionType: 0,
    };

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const lines = content.split('\n');

        for (const [index, line] of lines.entries()) {
          if (!line) continue;
          const trimmed = line.trim();
          if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

          const findings = checkLineForUnsafeTypes(line, trimmed, index, file);
          for (const { issue, deduction, countKey } of findings) {
            counts[countKey]++;
            score -= deduction;
            issues.push(issue);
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
      summary: buildTypeSummary(counts, issues.length),
      details: `Scanned ${sourceFiles.length.toString()} files for generic types (any, object, Function).`,
      issues,
      metrics: {
        anyTypes: counts.anyType,
        objectTypes: counts.objectType,
        functionTypes: counts.functionType,
      },
    };
  }
}
