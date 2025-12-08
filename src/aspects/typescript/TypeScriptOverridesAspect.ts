import fs from 'fs/promises';
import ignore from 'ignore';
import path from 'path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';

export class TypeScriptOverridesAspect implements AuditAspect {
  public readonly id = 'typescript-overrides';
  public readonly name = 'TypeScript Overrides';

  private readonly overridePatterns = [
    { pattern: /@ts-ignore/g, type: '@ts-ignore', severity: 'high' as const, penalty: 5 },
    { pattern: /@ts-nocheck/g, type: '@ts-nocheck', severity: 'critical' as const, penalty: 10 },
    {
      pattern: /@ts-expect-error/g,
      type: '@ts-expect-error',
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

    const sourceExtensions = ['.ts', '.tsx', '.vue', '.svelte']; // Only relevant for TS files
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

    const counts: Record<string, number> = {};

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const lines = content.split('\n');

        for (let index = 0; index < lines.length; index++) {
          const line = lines[index];
          if (!line) continue;

          for (const { pattern, type, severity, penalty } of this.overridePatterns) {
            if (line.match(pattern)) {
              counts[type] = (counts[type] || 0) + 1;
              score -= penalty;

              const currentLineContent = line.trim();
              const nextLine = lines[index + 1];
              const nextLineContent = nextLine ? nextLine.trim() : '(End of file)';

              const contextSnippet = `Line ${(index + 1).toString()}: ${currentLineContent}\nLine ${(index + 2).toString()}: ${nextLineContent}`;

              issues.push({
                severity,
                message: `TypeScript override detected: ${type}`,
                filePath: file,
                line: index + 1,
                snippet: currentLineContent.substring(0, 100),
                details: `Context:\n\`\`\`typescript\n${contextSnippet}\n\`\`\``,
                recommendation:
                  type === '@ts-expect-error'
                    ? 'Ensure there is a valid reason for expecting an error.'
                    : `Avoid using ${type}. Fix the underlying type error instead.`,
              });
            }
          }
        }
      } catch (_error) {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    let summary = 'No TypeScript overrides found.';
    if (issues.length > 0) {
      const parts: Array<string> = [];
      Object.entries(counts).forEach(([type, count]) => {
        parts.push(`${count.toString()} ${type}`);
      });
      summary = `Found ${issues.length.toString()} TypeScript override(s): ${parts.join(', ')}`;
    }

    const details = `Scanned ${sourceFiles.length.toString()} TypeScript files for @ts-ignore, @ts-nocheck, and @ts-expect-error.`;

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
