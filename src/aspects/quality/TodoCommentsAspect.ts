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

export class TodoCommentsAspect implements AuditAspect {
  public readonly id = 'todo-comments' as AspectId;
  public readonly name = 'TODO Comments';

  // Action item patterns to detect
  private readonly actionPatterns = [
    { pattern: /\/\/\s*TODO:?\s*(.+)/i, type: 'TODO', severity: 'low' as const },
    { pattern: /\/\/\s*FIXME:?\s*(.+)/i, type: 'FIXME', severity: 'medium' as const },
    { pattern: /\/\/\s*HACK:?\s*(.+)/i, type: 'HACK', severity: 'medium' as const },
    { pattern: /\/\/\s*XXX:?\s*(.+)/i, type: 'XXX', severity: 'medium' as const },
    { pattern: /\/\/\s*BUG:?\s*(.+)/i, type: 'BUG', severity: 'high' as const },
    { pattern: /\/\/\s*NOTE:?\s*(.+)/i, type: 'NOTE', severity: 'info' as const },
  ];

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Load .gitignore if it exists
    const ig = ignore();
    try {
      const gitignorePath = path.join(context.projectRoot, '.gitignore');
      const gitignoreContent = await fs.readFile(gitignorePath, 'utf8');
      ig.add(gitignoreContent);
    } catch {
      // Ignore if .gitignore doesn't exist or can't be read
    }

    const sourceExtensions = ['.ts', '.js', '.tsx', '.jsx', '.vue', '.svelte'];
    const sourceFiles = context.files.filter(
      (file) =>
        !ig.ignores(file) &&
        sourceExtensions.some((extension) => file.endsWith(extension)) &&
        fileFilters.isSourceFile(file),
    );

    const todosByType: Record<string, number> = {};

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const lines = content.split('\n');

        for (const [index, line] of lines.entries()) {
          if (!line) continue;

          // Check each action pattern
          for (const { pattern, type, severity } of this.actionPatterns) {
            const match = line.match(pattern);
            if (match) {
              const comment = match[1]?.trim() || '';

              // Track counts by type
              todosByType[type] = (todosByType[type] || 0) + 1;

              // Calculate score penalty based on severity
              let penalty = 0;

              switch (severity) {
                case 'high': {
                  penalty = 3;

                  break;
                }
                case 'medium': {
                  penalty = 2;

                  break;
                }
                case 'low': {
                  penalty = 1;

                  break;
                }
                // No default
              }
              score -= penalty;

              issues.push({
                severity,
                message: `${type} comment found`,
                filePath: file,
                line: index + 1,
                snippet: line.trim().slice(0, 100),
                details: comment,
                recommendation: `Address the ${type} comment or remove it if no longer relevant.`,
              });

              break; // Only match one pattern per line
            }
          }
        }
      } catch {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    // Build summary
    let summary = 'No action item comments found.';
    if (issues.length > 0) {
      const parts: Array<string> = [];
      for (const [type, count] of Object.entries(todosByType)) {
        parts.push(`${count.toString()} ${type}`);
      }
      summary = `Found ${issues.length.toString()} action item comment(s): ${parts.join(', ')}`;
    }

    // Build details
    const details = `Scanned ${sourceFiles.length.toString()} source files for TODO, FIXME, HACK, XXX, BUG, and NOTE comments.`;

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
