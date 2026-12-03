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

export class TypeScriptOverridesAspect implements AuditAspect {
  public readonly id = 'typescript-overrides' as AspectId;
  public readonly name = 'TypeScript Overrides';
  public readonly canBeSampled = true;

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
      const gitignoreContent = await fs.readFile(gitignorePath, 'utf8');
      ig.add(gitignoreContent);
    } catch {
      // Ignore if .gitignore doesn't exist or can't be read
    }

    const sourceExtensions = ['.ts', '.tsx', '.vue', '.svelte']; // Only relevant for TS files
    const sourceFiles = context.files.filter(
      (file) =>
        !ig.ignores(file) &&
        sourceExtensions.some((extension) => file.endsWith(extension)) &&
        !file.endsWith('TypeScriptOverridesAspect.ts') &&
        fileFilters.isSourceFile(file),
    );

    const counts: Record<string, number> = {};

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const fileFindings = this.processFileForOverrides(content, file);
        for (const finding of fileFindings) {
          counts[finding.type] = (counts[finding.type] || 0) + 1;
          score -= finding.penalty;
          issues.push(finding.issue);
        }
      } catch {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    let summary = 'No TypeScript overrides found.';
    if (issues.length > 0) {
      const parts: Array<string> = [];
      for (const [type, count] of Object.entries(counts)) {
        parts.push(`${count.toString()} ${type}`);
      }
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

  private createOverrideIssue(
    type: string,
    severity: 'critical' | 'high' | 'medium',
    file: string,
    index: number,
    currentLineContent: string,
    nextLineContent: string,
  ): AuditIssue {
    const contextSnippet = `Line ${(index + 1).toString()}: ${currentLineContent}\nLine ${(index + 2).toString()}: ${nextLineContent}`;
    return {
      severity,
      message: `TypeScript override detected: ${type}`,
      filePath: file,
      line: index + 1,
      snippet: currentLineContent.slice(0, 100),
      details: `Context:\n\`\`\`typescript\n${contextSnippet}\n\`\`\``,
      recommendation:
        type === '@ts-expect-error'
          ? 'Ensure there is a valid reason for expecting an error.'
          : `Avoid using ${type}. Fix the underlying type error instead.`,
    };
  }

  private processFileForOverrides(
    content: string,
    file: string,
  ): ReadonlyArray<{
    readonly type: string;
    readonly penalty: number;
    readonly issue: AuditIssue;
  }> {
    const findings: Array<{
      readonly type: string;
      readonly penalty: number;
      readonly issue: AuditIssue;
    }> = [];
    const lines = content.split('\n');

    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (!line) continue;

      for (const { pattern, type, severity, penalty } of this.overridePatterns) {
        pattern.lastIndex = 0;
        if (pattern.test(line)) {
          const currentLineContent = line.trim();
          const nextLine = lines[index + 1];
          const nextLineContent = nextLine ? nextLine.trim() : '(End of file)';
          const issue = this.createOverrideIssue(
            type,
            severity,
            file,
            index,
            currentLineContent,
            nextLineContent,
          );
          findings.push({ type, penalty, issue });
          break;
        }
      }
    }

    return findings;
  }
}
