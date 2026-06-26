import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';
import {
  createGitignoreFilter,
  toRelativePosixPath,
  type GitignoreFilter,
} from '../../utils/fileFilters';

export class HardcodedUrlAspect implements AuditAspect {
  public readonly id = 'hardcoded-urls' as AspectId;
  public readonly name = 'Hardcoded URLs';

  /* eslint-disable sonarjs/no-clear-text-protocols -- These are detection patterns, not actual URLs */
  private readonly ignoredPatterns = [
    'http://www.w3.org',
    'http://localhost',
    'https://localhost',
    'http://127.0.0.1',
    'http://schema.org',
    'https://schema.org',
  ];
  /* eslint-enable sonarjs/no-clear-text-protocols */

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const sourceFiles = context.files.filter(
      (f) => !this.isIgnoredFile(f, ig, context.projectRoot),
    );

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const fileIssues = this.processFile(file, content);
        issues.push(...fileIssues);
        score -= fileIssues.length * 5;
      } catch {
        // Ignore read errors
      }
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, score),
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} hardcoded URLs.`
          : 'No hardcoded URLs found.',
      details: `Scanned ${sourceFiles.length.toString()} files for hardcoded URLs.`,
      issues,
    };
  }

  private isIgnoredFile(f: string, ig: GitignoreFilter, projectRoot: string): boolean {
    if (ig.ignores(toRelativePosixPath(f, projectRoot))) return true;
    const ignoredSubstrings = [
      'node_modules',
      'dist',
      '.git',
      '__mocks__',
      '.example',
      '.test.',
      '.spec.',
      '.mock.',
      '.stories.',
    ];
    if (ignoredSubstrings.some((s) => f.includes(s))) return true;

    const ignoredExtensions = ['.lock', '.png', '.jpg', '.svg', '.json', '.md'];
    return ignoredExtensions.some((extension) => f.endsWith(extension));
  }

  private processFile(file: string, content: string): Array<AuditIssue> {
    const issues: Array<AuditIssue> = [];
    const lines = content.split('\n');
    let inBlockComment = false;

    for (const [index, line] of lines.entries()) {
      if (line.length > 500) continue;

      const trimmed = line.trim();
      if (trimmed.includes('/*')) inBlockComment = true;

      const wasInBlock = inBlockComment;
      if (trimmed.includes('*/')) inBlockComment = false;

      if (wasInBlock) continue;
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

      this.checkLineForUrls(file, line, index + 1, issues);
    }
    return issues;
  }

  private checkLineForUrls(
    file: string,
    line: string,
    lineNumber: number,
    issues: Array<AuditIssue>,
  ): void {
    const codeOnly = this.stripComments(line);
    const urlRegex = /https?:\/\/[^\s"']+/g;
    const matches = codeOnly.match(urlRegex);

    if (matches) {
      for (const match of matches) {
        if (this.isIgnoredUrl(match)) continue;

        issues.push({
          severity: 'low',
          // A bare URL regex match is a real URL, but whether it is a problem
          // (vs. a legitimate constant) is heuristic — hence medium confidence.
          confidence: 'medium',
          message: `Hardcoded URL found: ${match}`,
          filePath: file,
          line: lineNumber,
          snippet: line.trim().slice(0, 100),
          recommendation: 'Move URLs to environment variables or configuration files.',
        });
      }
    }
  }

  private stripComments(line: string): string {
    let inlineCommentIndex = line.indexOf('//');
    while (inlineCommentIndex !== -1) {
      if (inlineCommentIndex > 0 && line[inlineCommentIndex - 1] === ':') {
        // Provide offset to skip protocol slashes
        inlineCommentIndex = line.indexOf('//', inlineCommentIndex + 2);
      } else {
        return line.slice(0, inlineCommentIndex);
      }
    }
    return line;
  }

  private isIgnoredUrl(url: string): boolean {
    if (url.includes('${')) return true;
    return this.ignoredPatterns.some((p) => url.startsWith(p));
  }
}
