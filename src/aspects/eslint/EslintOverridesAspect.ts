import fs from 'fs/promises';
import ignore from 'ignore';
import path from 'path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';

export class EslintOverridesAspect implements AuditAspect {
  public readonly id = 'eslint-overrides' as AspectId;
  public readonly name = 'ESLint Overrides';

  private readonly overridePatterns = [
    {
      pattern: /\/\*\s*eslint-disable\s*\*\//g,
      type: 'eslint-disable (all)',
      severity: 'critical' as const,
      penalty: 10,
    },
    {
      pattern: /\/\*\s*eslint-disable\s+(.+?)\s*\*\//g,
      type: 'eslint-disable',
      severity: 'high' as const,
      penalty: 5,
    },
    {
      pattern: /\/\/\s*eslint-disable-line/g,
      type: 'eslint-disable-line',
      severity: 'high' as const,
      penalty: 5,
    },
    {
      pattern: /\/\/\s*eslint-disable-next-line/g,
      type: 'eslint-disable-next-line',
      severity: 'medium' as const,
      penalty: 2,
    },
  ];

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

    const sourceExtensions = ['.ts', '.js', '.tsx', '.jsx', '.vue', '.svelte'];
    const sourceFiles = context.files.filter(
      (file) =>
        !ig.ignores(file) &&
        sourceExtensions.some((extension) => file.endsWith(extension)) &&
        !file.endsWith('.d.ts') &&
        !file.includes('.test.') &&
        !file.includes('.spec.') &&
        !file.includes('.mock.') &&
        !file.includes('.stories.') &&
        !file.includes('node_modules') &&
        !file.includes('dist'),
    );

    const counts: Record<string, number> = {};

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const lines = content.split('\n');

        for (let index = 0; index < lines.length; index++) {
          const line = lines[index];
          if (!line) continue;

          for (const { pattern, type, severity, penalty } of this.overridePatterns) {
            // Reset regex state
            pattern.lastIndex = 0;

            const match = pattern.exec(line);
            if (match) {
              const specificRule = match[1] ? ` (${match[1].trim()})` : '';
              const issueType = type + specificRule;

              counts[type] = (counts[type] || 0) + 1;
              score -= penalty;

              issues.push({
                severity,
                message: `ESLint override detected: ${issueType}`,
                filePath: file,
                line: index + 1,
                snippet: line.trim().substring(0, 100),
                recommendation: type.includes('(all)')
                  ? 'Do not disable all ESLint rules for a file. Disable specific rules if necessary.'
                  : 'Avoid disabling ESLint rules. Fix the underlying issue or configure the rule in .eslintrc.',
              });

              // Only match one pattern per line to avoid duplicates (e.g. disable-line matches disable)
              break;
            }
          }
        }
      } catch (_error) {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    let summary = 'No ESLint overrides found.';
    if (issues.length > 0) {
      const parts: Array<string> = [];
      Object.entries(counts).forEach(([type, count]) => {
        parts.push(`${count.toString()} ${type}`);
      });
      summary = `Found ${issues.length.toString()} ESLint override(s): ${parts.join(', ')}`;
    }

    const details = `Scanned ${sourceFiles.length.toString()} source files for ESLint disable comments.`;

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
