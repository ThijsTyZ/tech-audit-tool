import fs from 'fs/promises';
import ignore from 'ignore';
import path from 'path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';

export class TypeScriptCastingAspect implements AuditAspect {
  public readonly id = 'typescript-casting';
  public readonly name = 'TypeScript Casting';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Load .gitignore if it exists
    const ig = ignore();
    try {
      const gitignorePath = path.join(context.projectRoot, '.gitignore');
      const gitignoreContent = await fs.readFile(gitignorePath, 'utf-8');
      ig.add(gitignoreContent);
    } catch (_error) {
      // Ignore if .gitignore doesn't exist or can't be read
    }

    const sourceExtensions = ['.ts', '.tsx', '.vue', '.svelte'];
    const sourceFiles = context.files.filter(
      (file) =>
        !ig.ignores(file) &&
        sourceExtensions.some((extension) => file.endsWith(extension)) &&
        !file.endsWith('.d.ts') &&
        !file.includes('.test.') &&
        !file.includes('.spec.') &&
        !file.includes('.mock.') &&
        !file.includes('.stories.'),
    );

    const counts = {
      forceCast: 0, // as unknown as ...
      anyCast: 0, // as any
      regularCast: 0, // as ...
    };

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const lines = content.split('\n');

        for (let index = 0; index < lines.length; index++) {
          const line = lines[index];
          if (!line) continue;

          const trimmed = line.trim();
          if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

          // Check for "as unknown as" (Force Cast)
          if (line.includes('as unknown as')) {
            counts.forceCast++;
            score -= 5;
            issues.push({
              severity: 'high',
              message: 'Force casting detected (as unknown as)',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation:
                'Avoid force casting. This bypasses type safety completely. Refactor to use proper types or type guards.',
            });
            continue; // Skip other checks for this line
          }

          // Check for "as any"
          if (/\bas\s+any\b/.test(line)) {
            counts.anyCast++;
            score -= 5;
            issues.push({
              severity: 'high',
              message: 'Casting to any detected',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation:
                'Avoid casting to any. It disables type checking for the value. Use unknown or a more specific type.',
            });
            continue;
          }

          // Check for regular "as" cast
          // We exclude "as const" as it is a good practice
          // We look for "as [Word]" but try to avoid false positives like "import * as ..."
          const asMatch = /\bas\s+([a-zA-Z0-9_<>]+)/.exec(line);
          if (asMatch) {
            const castType = asMatch[1];
            if (castType !== 'const' && !line.includes('import') && !line.includes('export')) {
              counts.regularCast++;
              score -= 1;
              issues.push({
                severity: 'low',
                message: `Type assertion detected (as ${castType || 'unknown'})`,
                filePath: file,
                line: index + 1,
                snippet: trimmed.substring(0, 100),
                recommendation:
                  'Prefer type annotations over type assertions where possible. Assertions can hide bugs if types change.',
              });
            }
          }

          // Check for angle bracket assertions <Type>
          // This is harder to regex reliably without parsing, but we can look for common patterns
          // e.g. <Type>variable
          const angleMatch = /<([a-zA-Z0-9_]+)>\s*[a-zA-Z0-9_]+/.exec(line);
          if (
            angleMatch &&
            !line.includes('React') &&
            !line.includes('div') &&
            !line.includes('span')
          ) {
            // Very basic heuristic to avoid JSX, but it's risky.
            // Given the project likely uses TSX, angle bracket assertions are discouraged anyway.
            // Let's stick to 'as' syntax detection primarily to avoid JSX false positives unless we are sure.
            // If we see <Type> and it's not a tag...
            // For now, let's skip angle bracket detection to be safe against JSX false positives,
            // as 'as' syntax is the standard in TSX projects.
          }
        }
      } catch (_error) {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    let summary = 'No problematic type assertions found.';
    const totalIssues = issues.length;
    if (totalIssues > 0) {
      const parts: Array<string> = [];
      if (counts.forceCast > 0) parts.push(`${counts.forceCast.toString()} force casts`);
      if (counts.anyCast > 0) parts.push(`${counts.anyCast.toString()} any casts`);
      if (counts.regularCast > 0) parts.push(`${counts.regularCast.toString()} regular casts`);
      summary = `Found ${totalIssues.toString()} type assertion(s): ${parts.join(', ')}`;
    }

    const details = `Scanned ${sourceFiles.length.toString()} files for type assertions. High severity for 'as unknown as' and 'as any'.`;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues,
    };
  }
}
