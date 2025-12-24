import ignore from 'ignore';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';

export class HardcodedUrlAspect implements AuditAspect {
  public readonly id = 'hardcoded-urls' as AspectId;
  public readonly name = 'Hardcoded URLs';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Load .gitignore if it exists
    const ig = ignore();
    try {
      if (await context.fileExists('.gitignore')) {
        const gitignoreContent = await context.readFile('.gitignore');
        ig.add(gitignoreContent);
      }
    } catch (_error) {
      // Ignore if .gitignore doesn't exist or can't be read
    }

    const sourceFiles = context.files.filter(
      (f) =>
        !ig.ignores(f) &&
        !f.includes('node_modules') &&
        !f.includes('dist') &&
        !f.includes('.git') &&
        !f.includes('__mocks__') && // Skip __mocks__ folders
        !f.includes('.example') && // Skip example files (e.g., .env.example)
        !f.endsWith('.lock') &&
        !f.endsWith('.png') &&
        !f.endsWith('.jpg') &&
        !f.endsWith('.svg') &&
        !f.endsWith('.json') && // Skip JSON files (package.json, etc often have valid URLs)
        !f.endsWith('.md') && // Skip markdown files
        !f.includes('.test.') && // Skip test files
        !f.includes('.spec.') && // Skip spec files
        !f.includes('.mock.') && // Skip mock files
        !f.includes('.stories.'), // Skip storybook files
    );

    const urlRegex = /https?:\/\/[^\s"']+/g;
    const ignoredPatterns = [
      'http://www.w3.org',
      'http://localhost',
      'https://localhost',
      'http://127.0.0.1',
      'http://schema.org',
      'https://schema.org',
    ];

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const lines = content.split('\n');

        let lineNumber = 0;
        let inBlockComment = false;

        for (const line of lines) {
          lineNumber++;
          if (line.length > 500) continue;

          const trimmed = line.trim();

          // Track block comments (/* ... */)
          if (trimmed.includes('/*')) inBlockComment = true;
          if (trimmed.includes('*/')) {
            inBlockComment = false;
            continue;
          }

          // Skip if we're inside a block comment
          if (inBlockComment) continue;

          // Skip lines that start with comment markers
          if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'))
            continue;

          // Remove inline comments before checking for URLs
          let codeOnly = line;
          let inlineCommentIndex = line.indexOf('//');

          // Check if // is part of a URL protocol (http:// or https://)
          while (inlineCommentIndex !== -1) {
            if (inlineCommentIndex > 0 && line[inlineCommentIndex - 1] === ':') {
              // It's likely a URL protocol, search for next //
              inlineCommentIndex = line.indexOf('//', inlineCommentIndex + 2);
            } else {
              // It's a comment
              break;
            }
          }

          if (inlineCommentIndex !== -1) {
            codeOnly = line.substring(0, inlineCommentIndex);
          }

          const matches = codeOnly.match(urlRegex);
          if (matches) {
            for (const match of matches) {
              // Check if ignored
              if (ignoredPatterns.some((p) => match.startsWith(p))) continue;

              // Skip URLs with template variables (e.g., ${variable})
              if (match.includes('${')) continue;

              score -= 5;
              issues.push({
                severity: 'low',
                message: `Hardcoded URL found: ${match}`,
                filePath: file,
                line: lineNumber,
                snippet: line.trim().substring(0, 100),
                recommendation: 'Move URLs to environment variables or configuration files.',
              });
            }
          }
        }
      } catch (_error) {
        // Ignore read errors
      }
    }

    if (score < 0) score = 0;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} hardcoded URLs.`
          : 'No hardcoded URLs found.',
      details: `Scanned ${sourceFiles.length.toString()} files for hardcoded URLs.`,
      issues,
    };
  }
}
