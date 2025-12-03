import { AuditAspect, AuditContext, AspectResult, AuditIssue } from '../types';
import ignore from 'ignore';
import fs from 'fs/promises';
import path from 'path';

export class ComplexityAspect implements AuditAspect {
  id = 'complexity';
  name = 'Code Complexity';

  async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;
    let summary = 'Code complexity is within limits.';
    let details = '';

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
    const sourceFiles = context.files.filter(file => 
        !ig.ignores(file) &&
        sourceExtensions.some(ext => file.endsWith(ext)) && 
        !file.endsWith('.d.ts') &&
        !file.includes('.test.') && 
        !file.includes('.spec.')
    );

    const largeFiles: Array<{ file: string; lines: number }> = [];
    const criticalFiles: Array<{ file: string; lines: number }> = [];

    for (const file of sourceFiles) {
        try {
            const content = await context.readFile(file);
            const lines = content.split('\n').length;

            if (lines > 600) {
                criticalFiles.push({ file, lines });
                score -= 5;
            } else if (lines > 300) {
                largeFiles.push({ file, lines });
                score -= 2;
            }
        } catch (_e) {
            // Ignore read errors
        }
    }

    score = Math.max(0, score);

    if (criticalFiles.length > 0 || largeFiles.length > 0) {
        summary = 'Found files with high line counts.';
        
        if (criticalFiles.length > 0) {
            issues.push({
                severity: 'high',
                message: `Found ${criticalFiles.length.toString()} files with > 600 lines`,
                details: criticalFiles.map(f => `- ${f.file} (${f.lines.toString()} lines)`).join('\n'),
                recommendation: 'Refactor these files into smaller components or modules.'
            });
        }

        if (largeFiles.length > 0) {
            issues.push({
                severity: 'medium',
                message: `Found ${largeFiles.length.toString()} files with > 300 lines`,
                details: largeFiles.map(f => `- ${f.file} (${f.lines.toString()} lines)`).join('\n'),
                recommendation: 'Consider refactoring these files to improve maintainability.'
            });
        }

        details = 'Analyzed source files for line count complexity.\n\n';
        const allLargeFiles = [...criticalFiles, ...largeFiles].sort((a, b) => b.lines - a.lines);
        details += '**Largest Files:**\n' + allLargeFiles.slice(0, 10).map(f => `- **${f.file}**: ${f.lines.toString()} lines`).join('\n');
        if (allLargeFiles.length > 10) {
            details += `\n...and ${(allLargeFiles.length - 10).toString()} more.`;
        }
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues
    };
  }
}
