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

export class CommentedCodeAspect implements AuditAspect {
  public readonly id = 'commented-code' as AspectId;
  public readonly name = 'Commented Code';
  public readonly canBeSampled = true;

  private readonly codePatterns = [
    /\b(const|let|var)\s+\w+\s*=/,
    /\bfunction\s+\w+\s*\(/,
    /\b(class|interface|type)\s+\w+/,
    /\b(import|export)\s+/,
    /\breturn\s+/,
    /\b(if|else|for|while|switch)\s*\(/,
    /\)\s*=>\s*{/,
    /\b\w+\s*\([^)]*\)\s*{/,
    /;\s*$/,
    /{\s*$/,
    /}\s*$/,
  ];

  public async run(context: AuditContext): Promise<AspectResult> {
    const ig = await this.getIgnoreInstance(context);
    const sourceFiles = context.files.filter(
      (file) =>
        !ig.ignores(file) &&
        ['.ts', '.js', '.tsx', '.jsx', '.vue', '.svelte'].some((extension) =>
          file.endsWith(extension),
        ) &&
        fileFilters.isSourceFile(file) &&
        !file.endsWith('CommentedCodeAspect.ts'),
    );

    const issues: Array<AuditIssue> = [];
    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const fileIssues = this.analyzeFile(file, content);
        issues.push(...fileIssues);
      } catch {
        /* ignore */
      }
    }

    const score = Math.max(0, 100 - issues.length * 2);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length === 0
          ? 'No commented-out code detected.'
          : `Found ${issues.length} instance(s).`,
      details: `Scanned ${sourceFiles.length} files.`,
      issues,
    };
  }

  private async getIgnoreInstance(context: AuditContext): Promise<ReturnType<typeof ignore>> {
    const ig = ignore();
    try {
      const gitignorePath = path.join(context.projectRoot, '.gitignore');
      const content = await fs.readFile(gitignorePath, 'utf8');
      ig.add(content);
    } catch {
      /* ignore */
    }
    return ig;
  }

  private handleBlockCommentLine(
    line: string,
    state: { isInBlock: boolean; start: number; lines: Array<string> },
    filePath: string,
    issues: Array<AuditIssue>,
  ): void {
    state.lines.push(line);
    if (line.includes('*/')) {
      this.processBlock(filePath, state, issues);
      state.isInBlock = false;
    }
  }

  private analyzeFile(filePath: string, content: string): Array<AuditIssue> {
    const lines = content.split('\n');
    const issues: Array<AuditIssue> = [];
    let state = { isInBlock: false, start: 0, lines: [] as Array<string> };
    // Consecutive `//` lines form one comment: report a commented-out block once, not per line.
    let isInFlaggedLineComment = false;

    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      const isLineComment = line?.trim().startsWith('//') === true;
      if (!isLineComment) isInFlaggedLineComment = false;
      if (!line?.trim()) {
        index++;
        continue;
      }

      if (this.isJsDoc(line)) {
        index = this.skipJsDoc(lines, index) + 1;
        continue;
      }

      if (line.includes('/*')) {
        state = { isInBlock: true, start: index + 1, lines: [line] };
        if (line.includes('*/')) {
          this.processBlock(filePath, state, issues);
          state.isInBlock = false;
        }
        index++;
        continue;
      }

      if (state.isInBlock) {
        this.handleBlockCommentLine(line, state, filePath, issues);
        index++;
        continue;
      }

      if (isLineComment && !isInFlaggedLineComment) {
        isInFlaggedLineComment = this.processLine(filePath, line, index + 1, issues);
      }
      index++;
    }
    return issues;
  }

  private isJsDoc(line: string): boolean {
    return line.trim().startsWith('/**') && !line.includes('*/');
  }

  private skipJsDoc(lines: Array<string>, index: number): number {
    let newIndex = index + 1;
    while (newIndex < lines.length) {
      const line = lines[newIndex];
      if (line === undefined || line.includes('*/')) break;
      newIndex++;
    }
    return newIndex;
  }

  private processBlock(
    file: string,
    state: { start: number; lines: Array<string> },
    issues: Array<AuditIssue>,
  ): void {
    const content = state.lines.join('\n').replaceAll(/\/\*|\*\/|\*/g, '');
    if (this.looksLikeCode(content)) {
      issues.push({
        severity: 'medium',
        message: 'Block of commented-out code detected',
        filePath: file,
        line: state.start,
        recommendation: 'Remove commented-out code.',
      });
    }
  }

  private processLine(
    file: string,
    line: string,
    lineNumber: number,
    issues: Array<AuditIssue>,
  ): boolean {
    const comment = line.trim().slice(2).trim();
    const isCode = !this.isDocumentation(comment) && this.looksLikeCode(comment);
    if (isCode) {
      issues.push({
        severity: 'low',
        message: 'Commented-out code detected',
        filePath: file,
        line: lineNumber,
        snippet: line.trim().slice(0, 80),
        recommendation: 'Remove commented-out code.',
      });
    }
    return isCode;
  }

  private looksLikeCode(text: string): boolean {
    if (text.trim().length < 10) return false;
    return this.codePatterns.filter((p) => p.test(text)).length >= 2;
  }

  private isDocumentation(text: string): boolean {
    const documentationPatterns = [/^[A-Z/]+:/i, /^@\w+/, /^-{3,}$/, /^={3,}$/];
    return documentationPatterns.some((p) => p.test(text.trim()));
  }
}
