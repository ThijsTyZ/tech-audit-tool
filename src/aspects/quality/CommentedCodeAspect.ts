import fs from 'fs/promises';
import ignore from 'ignore';
import path from 'path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';

export class CommentedCodeAspect implements AuditAspect {
  public readonly id = 'commented-code';
  public readonly name = 'Commented Code';

  // Patterns that indicate code rather than documentation
  private readonly codePatterns = [
    /\b(const|let|var)\s+\w+\s*=/,
    /\bfunction\s+\w+\s*\(/,
    /\b(class|interface|type)\s+\w+/,
    /\b(import|export)\s+/,
    /\breturn\s+/,
    /\b(if|else|for|while|switch)\s*\(/,
    /[=]>\s*{/,
    /\w+\s*\([^)]*\)\s*{/,
    /;\s*$/,
    /{\s*$/,
    /}\s*$/,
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
        !file.endsWith('CommentedCodeAspect.ts') &&
        !file.endsWith('HardcodedUrlAspect.ts'),
    );

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const lines = content.split('\n');

        let inBlockComment = false;
        let blockCommentStart = 0;
        let blockCommentLines: Array<string> = [];

        for (let index = 0; index < lines.length; index++) {
          const line = lines[index];
          if (!line) continue;

          const trimmed = line.trim();

          // Handle block comments
          if (trimmed.includes('/*')) {
            // Skip JSDoc comments
            if (trimmed.includes('/**')) {
              // Find the end of JSDoc
              if (!trimmed.includes('*/')) {
                let lineIndex = index + 1;
                while (lineIndex < lines.length) {
                  const nextLine = lines[lineIndex];
                  if (!nextLine || nextLine.includes('*/')) break;
                  lineIndex++;
                }
                index = lineIndex; // Skip to end of JSDoc
              }
              continue;
            }

            inBlockComment = true;
            blockCommentStart = index + 1;
            blockCommentLines = [line];

            if (trimmed.includes('*/')) {
              // Single-line block comment
              inBlockComment = false;
              if (this.looksLikeCode(trimmed.replace(/\/\*|\*\//g, ''))) {
                score -= 2;
                issues.push({
                  severity: 'low',
                  message: 'Commented-out code detected',
                  filePath: file,
                  line: index + 1,
                  snippet: trimmed.substring(0, 80),
                  recommendation:
                    'Remove commented-out code. Use version control to track old code.',
                });
              }
            }
            continue;
          }

          if (inBlockComment) {
            blockCommentLines.push(line);
            if (trimmed.includes('*/')) {
              inBlockComment = false;
              // Check if block comment contains code
              const commentContent = blockCommentLines.join('\n').replace(/\/\*|\*\/|\*/g, '');
              if (this.looksLikeCode(commentContent)) {
                score -= 3;
                const firstLine = blockCommentLines[0];
                issues.push({
                  severity: 'medium',
                  message: 'Block of commented-out code detected',
                  filePath: file,
                  line: blockCommentStart,
                  snippet: firstLine ? firstLine.trim().substring(0, 80) : '',
                  recommendation:
                    'Remove commented-out code. Use version control to track old code.',
                });
              }
              blockCommentLines = [];
            }
            continue;
          }

          // Handle single-line comments
          if (trimmed.startsWith('//')) {
            const commentContent = trimmed.substring(2).trim();

            // Skip common documentation patterns
            if (this.isDocumentation(commentContent)) {
              continue;
            }

            if (this.looksLikeCode(commentContent)) {
              score -= 1;
              issues.push({
                severity: 'low',
                message: 'Commented-out code detected',
                filePath: file,
                line: index + 1,
                snippet: trimmed.substring(0, 80),
                recommendation: 'Remove commented-out code. Use version control to track old code.',
              });
            }
          }
        }
      } catch (_error) {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length === 0
          ? 'No commented-out code detected.'
          : `Found ${issues.length.toString()} instance(s) of commented-out code.`,
      details: `Scanned ${sourceFiles.length.toString()} source files for commented-out code.`,
      issues,
    };
  }

  private looksLikeCode(text: string): boolean {
    // Must have some minimum length
    if (text.trim().length < 10) return false;

    // Check against code patterns
    let matches = 0;
    for (const pattern of this.codePatterns) {
      if (pattern.test(text)) {
        matches++;
      }
    }

    // If multiple patterns match, it's likely code
    return matches >= 2;
  }

  private isDocumentation(text: string): boolean {
    const documentPatterns = [
      /^TODO:/i,
      /^FIXME:/i,
      /^NOTE:/i,
      /^HACK:/i,
      /^XXX:/i,
      /^@\w+/, // JSDoc tags
      /^(Description|Example|Returns|Params?|See|Author):/i,
      /^\w+:$/, // Simple labels
      /^-{3,}$/, // Separators
      /^={3,}$/,
    ];

    return documentPatterns.some((pattern) => pattern.test(text.trim()));
  }
}
