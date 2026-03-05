import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';
import { createGitignoreFilter, toRelativePosixPath } from '../../utils/fileFilters';

export class SecretsAspect implements AuditAspect {
  public readonly id = 'secrets' as AspectId;
  public readonly name = 'Secrets & Security';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // 1. Check for .env files that might be committed
    // Ideally we check if they are ignored by git, but for now we check if they exist
    // and if we can find a .gitignore that mentions them.
    const environmentFiles = [
      '.env',
      '.env.local',
      '.env.development',
      '.env.test',
      '.env.production',
    ];
    const gitIgnorePath = '.gitignore';
    let gitIgnoreContent = '';

    try {
      if (await context.fileExists(gitIgnorePath)) {
        gitIgnoreContent = await context.readFile(gitIgnorePath);
      }
    } catch {
      // Ignore error reading .gitignore
    }

    for (const environmentFile of environmentFiles) {
      if (await context.fileExists(environmentFile)) {
        // Check if mentioned in .gitignore
        // This is a naive check. A proper check would use `git check-ignore` or a glob parser.
        // But since we don't have git command access guaranteed or a glob parser library handy for this specific logic yet,
        // we'll do a simple string inclusion check.
        const isIgnored =
          gitIgnoreContent.includes(environmentFile) || gitIgnoreContent.includes('.env*');

        if (!isIgnored) {
          score -= 20;
          issues.push({
            severity: 'high',
            message: `Found ${environmentFile} which might not be ignored by git.`,
            filePath: environmentFile,
            recommendation: `Add ${environmentFile} to .gitignore to prevent committing secrets.`,
          });
        }
      }
    }

    // 2. Scan for hardcoded secrets
    // We'll scan a subset of files to avoid performance issues on large repos
    const ig = await createGitignoreFilter(context);
    const baseFiles = context.isPrMode ? await context.getChangedFiles() : context.files;
    const sourceFiles = baseFiles.filter((f) => {
      const relativePosixPath = toRelativePosixPath(f, context.projectRoot);
      return (
        !ig.ignores(relativePosixPath) &&
        !f.includes('node_modules') &&
        !f.includes('dist') &&
        !f.includes('.git') &&
        !f.endsWith('.lock') &&
        !f.endsWith('.png') &&
        !f.endsWith('.jpg') &&
        !f.endsWith('.svg') &&
        !f.includes('__tests__') &&
        !f.includes('.test.') &&
        !f.includes('.spec.')
      );
    });

    const secretPatterns = [
      {
        name: 'AWS Access Key',
        regex: /(A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}/,
      },
      {
        name: 'AWS Secret Key',
        regex: /(aws_?secret_?access_?key|aws_?session_?token)[\s=:"']+[a-zA-Z0-9/+]{40}/i, // eslint-disable-line sonarjs/duplicates-in-character-class
      },
      { name: 'GitHub Token', regex: /ghp_[a-zA-Z0-9]{36}/ },
      { name: 'Slack Token', regex: /xox[baprs]-[a-zA-Z0-9-]{10,}/ },
      {
        name: 'Generic API Key',
        regex: /(api_?key|auth_?token|secret_?key|access_?token)[\s=:"']+[a-zA-Z0-9_-]{20,}['"]/i, // eslint-disable-line sonarjs/duplicates-in-character-class
      },
    ];

    for (const file of sourceFiles) {
      try {
        const content = context.isPrMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        const lines = content.split('\n');

        let lineNumber = 0;
        for (const line of lines) {
          lineNumber++;
          if (line.length > 500) continue; // Skip very long lines (minified code)

          for (const pattern of secretPatterns) {
            if (pattern.regex.test(line)) {
              score -= 15;
              issues.push({
                severity: 'critical',
                message: `Potential ${pattern.name} found.`,
                filePath: file,
                line: lineNumber,
                snippet: line.trim().slice(0, 100), // Truncate for safety
                recommendation: 'Remove hardcoded secrets. Use environment variables instead.',
              });
            }
          }
        }
      } catch {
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
          ? `Found ${issues.length.toString()} potential security issues.`
          : 'No obvious secrets found.',
      details: `Scanned ${sourceFiles.length.toString()} files for secrets and checked .env configuration.`,
      issues,
    };
  }
}
