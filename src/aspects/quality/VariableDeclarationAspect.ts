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

export class VariableDeclarationAspect implements AuditAspect {
  public readonly id = 'variable-declaration' as AspectId;
  public readonly name = 'Variable Declaration';
  public readonly canBeSampled = true;

  private static async processFile(
    context: AuditContext,
    file: string,
    counts: { var: number; let: number; negative: number },
    issues: Array<AuditIssue>,
  ): Promise<void> {
    try {
      const content = await context.readFile(file);
      const lines = content.split('\n');

      for (const [index, line] of lines.entries()) {
        if (!line) continue;
        const trimmed = line.trim();
        if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

        VariableDeclarationAspect.checkVarUsage(file, line, index, trimmed, counts, issues);
        VariableDeclarationAspect.checkLetUsage(file, line, index, trimmed, counts, issues);
        VariableDeclarationAspect.checkNegativeNaming(file, line, index, trimmed, counts, issues);
      }
    } catch {
      // Ignore read errors
    }
  }

  private static checkVarUsage(
    file: string,
    line: string,
    index: number,
    trimmed: string,
    counts: { var: number },
    issues: Array<AuditIssue>,
  ): void {
    if (
      /(^|[\s;{}])var\s+/.test(line) &&
      !line.includes("'") &&
      !line.includes('"') &&
      !line.includes('`')
    ) {
      counts.var++;
      issues.push({
        severity: 'high',
        message: 'Usage of "var" detected',
        filePath: file,
        line: index + 1,
        snippet: trimmed.slice(0, 100),
        recommendation:
          'Avoid using "var". It has function scope and can lead to hoisting issues. Use "const" or "let" instead.',
      });
    }
  }

  private static checkLetUsage(
    file: string,
    line: string,
    index: number,
    trimmed: string,
    counts: { let: number },
    issues: Array<AuditIssue>,
  ): void {
    if (
      /(^|[\s;{}])let\s+/.test(line) &&
      !line.includes("'") &&
      !line.includes('"') &&
      !line.includes('`')
    ) {
      counts.let++;
      issues.push({
        severity: 'low',
        message: 'Usage of "let" detected',
        filePath: file,
        line: index + 1,
        snippet: trimmed.slice(0, 100),
        recommendation:
          'Prefer "const" over "let" unless the variable needs to be reassigned. Immutability leads to fewer bugs.',
      });
    }
  }

  private static checkNegativeNaming(
    file: string,
    line: string,
    index: number,
    trimmed: string,
    counts: { negative: number },
    issues: Array<AuditIssue>,
  ): void {
    const negativeRegex = /\b(no|not|isNot)[A-Z][a-zA-Z0-9]*\b/g;
    let match;
    while ((match = negativeRegex.exec(line)) !== null) {
      const name = match[0];

      // Simple heuristic: check if it's part of a declaration pattern
      const isDeclaration =
        new RegExp(String.raw`(const|let|var|function|class|interface|type|enum)\s+${name}`).test(
          line,
        ) ||
        new RegExp(String.raw`${name}\s*[:=]`).test(line) || // property or assignment
        new RegExp(String.raw`${name}\s*\(`).test(line); // function call or def

      if (isDeclaration) {
        counts.negative++;
        issues.push({
          severity: 'low',
          message: `Negative naming detected: "${name}"`,
          filePath: file,
          line: index + 1,
          snippet: trimmed.slice(0, 100),
          recommendation: `Avoid negative names like "${name}". Use positive naming (e.g., "isEnabled" instead of "isNotEnabled", "hasImage" instead of "noImage") to improve readability and avoid double negatives.`,
        });
      }
    }
  }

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

    const counts = {
      var: 0,
      let: 0,
      negative: 0,
    };

    for (const file of sourceFiles) {
      await VariableDeclarationAspect.processFile(context, file, counts, issues);
    }

    // Apply deductions based on counts
    score -= counts.var * 5;
    score -= counts.let * 0.2;
    score -= counts.negative;
    score = Math.round(Math.max(0, score) * 10) / 10;

    let summary = 'No problematic variable declarations found.';
    const totalIssues = issues.length;
    if (totalIssues > 0) {
      const parts: Array<string> = [];
      if (counts.var > 0) parts.push(`${counts.var.toString()} "var" declarations`);
      if (counts.let > 0) parts.push(`${counts.let.toString()} "let" declarations`);
      if (counts.negative > 0) parts.push(`${counts.negative.toString()} negative names`);
      summary = `Found ${totalIssues.toString()} variable declaration issue(s): ${parts.join(', ')}`;
    }

    const details = `Scanned ${sourceFiles.length.toString()} files for "var" and "let" usage.`;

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
