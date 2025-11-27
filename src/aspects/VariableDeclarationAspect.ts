import { AuditAspect, AuditContext, AspectResult, AuditIssue } from '../types';
import ignore from 'ignore';
import fs from 'fs/promises';
import path from 'path';

export class VariableDeclarationAspect implements AuditAspect {
  id = 'variable-declaration';
  name = 'Variable Declaration';

  async run(context: AuditContext): Promise<AspectResult> {
    const issues: AuditIssue[] = [];
    let score = 100;

    // Load .gitignore if it exists
    const ig = ignore();
    try {
      const gitignorePath = path.join(context.projectRoot, '.gitignore');
      const gitignoreContent = await fs.readFile(gitignorePath, 'utf-8');
      ig.add(gitignoreContent);
    } catch (error) {
      // Ignore if .gitignore doesn't exist or can't be read
    }

    const sourceExtensions = ['.ts', '.js', '.tsx', '.jsx', '.vue', '.svelte'];
    const sourceFiles = context.files.filter(file =>
      !ig.ignores(file) &&
      sourceExtensions.some(ext => file.endsWith(ext)) &&
      !file.endsWith('.d.ts') &&
      !file.includes('.test.') &&
      !file.includes('.spec.') &&
      !file.includes('.mock.') &&
      !file.includes('.stories.')
    );

    const counts = {
      var: 0,
      let: 0
    };

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const lines = content.split('\n');

        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (!line) continue;
          
          const trimmed = line.trim();
          if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

          // Check for "var"
          // We look for "var" at the start of the line or after a semicolon/brace
          // Regex: (^|[\s;{}])var\s+
          if (/(^|[\s;{}])var\s+/.test(line) && !line.includes("'") && !line.includes('"') && !line.includes('`')) {
            counts.var++;
            score -= 5;
            issues.push({
              severity: 'high',
              message: 'Usage of "var" detected',
              filePath: file,
              line: i + 1,
              snippet: trimmed.substring(0, 100),
              recommendation: 'Avoid using "var". It has function scope and can lead to hoisting issues. Use "const" or "let" instead.'
            });
            continue;
          }

          // Check for "let"
          // Similar regex for let
          if (/(^|[\s;{}])let\s+/.test(line) && !line.includes("'") && !line.includes('"') && !line.includes('`')) {
            counts.let++;
            score -= 1;
            issues.push({
              severity: 'low',
              message: 'Usage of "let" detected',
              filePath: file,
              line: i + 1,
              snippet: trimmed.substring(0, 100),
              recommendation: 'Prefer "const" over "let" unless the variable needs to be reassigned. Immutability leads to fewer bugs.'
            });
          }
        }
      } catch (e) {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    let summary = 'No problematic variable declarations found.';
    const totalIssues = issues.length;
    if (totalIssues > 0) {
      const parts: string[] = [];
      if (counts.var > 0) parts.push(`${counts.var} "var" declarations`);
      if (counts.let > 0) parts.push(`${counts.let} "let" declarations`);
      summary = `Found ${totalIssues} variable declaration issue(s): ${parts.join(', ')}`;
    }

    const details = `Scanned ${sourceFiles.length} files for "var" and "let" usage.`;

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
