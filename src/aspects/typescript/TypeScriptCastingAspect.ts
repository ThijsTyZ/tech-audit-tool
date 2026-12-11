import ignore from 'ignore';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';
import { fileFilters } from '../../utils/fileFilters';
import { countNonNullAssertions } from '../../utils/typeSafetyCounts';

export class TypeScriptCastingAspect implements AuditAspect {
  public readonly id = 'typescript-casting' as AspectId;
  public readonly name = 'TypeScript Casting';
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    const ig = await this.loadGitignore(context.projectRoot);

    const sourceExtensions = ['.ts', '.tsx', '.vue', '.svelte'];
    const sourceFiles = context.files.filter(
      (file) =>
        !ig.ignores(file) &&
        sourceExtensions.some((extension) => file.endsWith(extension)) &&
        !file.endsWith('TypeScriptCastingAspect.ts') &&
        fileFilters.isSourceFile(file),
    );

    const counts = { forceCast: 0, anyCast: 0, regularCast: 0 };
    // Counted for the type-safety trend only; non-null assertions do not affect the score.
    let nonNullAssertions = 0;

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const lines = content.split('\n');
        for (const [index, line] of lines.entries()) {
          if (!line) continue;
          this.processLine(file, line, index, counts, issues);
          nonNullAssertions += countNonNullAssertions(line);
        }
      } catch {
        // Ignore read errors
      }
    }

    const weightedPoints = counts.forceCast * 5 + counts.anyCast * 5 + counts.regularCast;
    const fileCount = Math.max(1, sourceFiles.length);
    const density = weightedPoints / fileCount;
    const deduction = Math.min(100, density * 5);
    const score = Math.max(0, 100 - deduction);

    const summary = this.buildSummary(counts, issues.length, fileCount, density);
    const details = `Scanned ${sourceFiles.length.toString()} files for type assertions.\n- Force Casts (weight 5): ${counts.forceCast}\n- Any Casts (weight 5): ${counts.anyCast}\n- Regular Casts (weight 1): ${counts.regularCast}\n- JSON.parse(...) casts are ignored.\n- Non-null assertions (not scored): ${nonNullAssertions}`;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.round(score),
      summary,
      details,
      issues,
      metrics: {
        forceCasts: counts.forceCast,
        anyCasts: counts.anyCast,
        regularCasts: counts.regularCast,
        nonNullAssertions,
      },
    };
  }

  private processLine(
    file: string,
    line: string,
    index: number,
    counts: { forceCast: number; anyCast: number; regularCast: number },
    issues: Array<AuditIssue>,
  ): void {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;

    // Check for "as unknown as" (Force Cast)
    if (line.includes('as unknown as')) {
      counts.forceCast++;
      issues.push({
        severity: 'high',
        message: 'Force casting detected (as unknown as)',
        filePath: file,
        line: index + 1,
        snippet: trimmed.slice(0, 100),
        recommendation:
          'Avoid force casting. This bypasses type safety completely. Refactor to use proper types or type guards.',
      });
      return;
    }

    // Check for "as any"
    if (/\bas\s+any\b/.test(line)) {
      counts.anyCast++;
      issues.push({
        severity: 'high',
        message: 'Casting to any detected',
        filePath: file,
        line: index + 1,
        snippet: trimmed.slice(0, 100),
        recommendation:
          'Avoid casting to any. It disables type checking for the value. Use unknown or a more specific type.',
      });
      return;
    }

    // Check for regular "as" cast
    const asMatch = /\bas\s+([\w<>]+)/.exec(line);
    if (asMatch) {
      const castType = asMatch[1];
      if (
        castType !== 'const' &&
        !line.includes('import') &&
        !line.includes('export') &&
        !line.includes('JSON.parse')
      ) {
        counts.regularCast++;
        issues.push({
          severity: 'low',
          message: `Type assertion detected (as ${castType || 'unknown'})`,
          filePath: file,
          line: index + 1,
          snippet: trimmed.slice(0, 100),
          recommendation:
            'Prefer type annotations over type assertions where possible. Assertions can hide bugs if types change.',
        });
      }
    }
  }

  private async loadGitignore(projectRoot: string): Promise<ReturnType<typeof ignore>> {
    const ig = ignore();
    try {
      const gitignorePath = path.join(projectRoot, '.gitignore');
      const gitignoreContent = await fs.readFile(gitignorePath, 'utf8');
      ig.add(gitignoreContent);
    } catch {
      // Ignore if .gitignore doesn't exist or can't be read
    }
    return ig;
  }

  private buildSummary(
    counts: { readonly forceCast: number; readonly anyCast: number; readonly regularCast: number },
    totalIssues: number,
    fileCount: number,
    density: number,
  ): string {
    if (totalIssues === 0) return 'No problematic type assertions found.';

    const parts: Array<string> = [];
    if (counts.forceCast > 0) parts.push(`${counts.forceCast.toString()} force casts`);
    if (counts.anyCast > 0) parts.push(`${counts.anyCast.toString()} any casts`);
    if (counts.regularCast > 0) parts.push(`${counts.regularCast.toString()} regular casts`);
    return `Found ${totalIssues.toString()} type assertion(s) across ${fileCount.toString()} files (Weighted Density: ${density.toFixed(2)}): ${parts.join(', ')}`;
  }
}
