import fs from 'fs/promises';
import ignore from 'ignore';
import path from 'path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';

export class VariableDeclarationAspect implements AuditAspect {
  public readonly id = 'variable-declaration';
  public readonly name = 'Variable Declaration';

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
        !file.includes('.stories.'),
    );

    const counts = {
      var: 0,
      let: 0,
      negative: 0,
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

          // Check for "var"
          // We look for "var" at the start of the line or after a semicolon/brace
          // Regex: (^|[\s;{}])var\s+
          if (
            /(^|[\s;{}])var\s+/.test(line) &&
            !line.includes("'") &&
            !line.includes('"') &&
            !line.includes('`')
          ) {
            counts.var++;
            score -= 5;
            issues.push({
              severity: 'high',
              message: 'Usage of "var" detected',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation:
                'Avoid using "var". It has function scope and can lead to hoisting issues. Use "const" or "let" instead.',
            });
            continue;
          }

          // Check for "let"
          // Similar regex for let
          if (
            /(^|[\s;{}])let\s+/.test(line) &&
            !line.includes("'") &&
            !line.includes('"') &&
            !line.includes('`')
          ) {
            counts.let++;
            score -= 1;
            issues.push({
              severity: 'low',
              message: 'Usage of "let" detected',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation:
                'Prefer "const" over "let" unless the variable needs to be reassigned. Immutability leads to fewer bugs.',
            });
          }

          // Check for negative variable/function names
          // Regex to find words starting with no, not, isNot followed by a capital letter
          // We look for declarations: const noX, let noX, var noX, function noX, (noX) =>, { noX }
          // This is a simple regex-based check and might have false positives/negatives compared to AST
          const negativeRegex = /\b(no|not|isNot)[A-Z][a-zA-Z0-9]*\b/g;
          let match;
          while ((match = negativeRegex.exec(line)) !== null) {
            // Filter out some common false positives if needed, or context checks
            // Ensure it's likely a declaration or usage
            const name = match[0];

            // Simple heuristic: check if it's part of a declaration pattern
            const isDeclaration =
              new RegExp(`(const|let|var|function|class|interface|type|enum)\\s+${name}`).test(
                line,
              ) ||
              new RegExp(`${name}\\s*[:=]`).test(line) || // property or assignment
              new RegExp(`${name}\\s*\\(`).test(line); // function call or def

            if (isDeclaration) {
              counts.negative++;
              score -= 1;
              issues.push({
                severity: 'low',
                message: `Negative naming detected: "${name}"`,
                filePath: file,
                line: index + 1,
                snippet: trimmed.substring(0, 100),
                recommendation: `Avoid negative names like "${name}". Use positive naming (e.g., "isEnabled" instead of "isNotEnabled", "hasImage" instead of "noImage") to improve readability and avoid double negatives.`,
              });
            }
          }
        }
      } catch (_error) {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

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
