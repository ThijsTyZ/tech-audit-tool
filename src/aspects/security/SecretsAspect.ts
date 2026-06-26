import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
  type Confidence,
} from '../../types';
import { createGitignoreFilter, toRelativePosixPath } from '../../utils/fileFilters';

interface SecretPattern {
  readonly name: string;
  readonly regex: RegExp;
  /**
   * `high` for structural tokens with fixed prefixes and lengths (a match is
   * almost certainly a real secret); `medium` for keyword-driven matches that
   * can also hit placeholders, examples, or variable names.
   */
  readonly confidence: Confidence;
}

const environmentFileNames = [
  '.env',
  '.env.local',
  '.env.development',
  '.env.test',
  '.env.production',
];

const secretPatterns: ReadonlyArray<SecretPattern> = [
  {
    name: 'AWS Access Key',
    regex: /(A3T[A-Z0-9]|AKIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA|ASIA)[A-Z0-9]{16}/,
    confidence: 'high',
  },
  {
    name: 'AWS Secret Key',
    regex: /(aws_?secret_?access_?key|aws_?session_?token)[ \t=:"']+[a-zA-Z0-9/+]{40}/i,
    confidence: 'medium',
  },
  { name: 'GitHub Token', regex: /ghp_[a-zA-Z0-9]{36}/, confidence: 'high' },
  { name: 'Slack Token', regex: /xox[baprs]-[a-zA-Z0-9-]{10,}/, confidence: 'high' },
  {
    name: 'Generic API Key',
    regex: /(api_?key|auth_?token|secret_?key|access_?token)[ \t=:"']+[a-zA-Z0-9_-]{20,200}['"]/i,
    confidence: 'medium',
  },
];

async function checkEnvironmentFiles(context: AuditContext): Promise<ReadonlyArray<AuditIssue>> {
  const issues: Array<AuditIssue> = [];
  let gitIgnoreContent = '';

  try {
    if (await context.fileExists('.gitignore')) {
      gitIgnoreContent = await context.readFile('.gitignore');
    }
  } catch {
    // Ignore error reading .gitignore
  }

  for (const environmentFile of environmentFileNames) {
    if (await context.fileExists(environmentFile)) {
      const isIgnored =
        gitIgnoreContent.includes(environmentFile) || gitIgnoreContent.includes('.env*');

      if (!isIgnored) {
        issues.push({
          severity: 'high',
          // Heuristic: a substring match in .gitignore can miss negations and
          // nested patterns, so this is not a certain finding.
          confidence: 'medium',
          message: `Found ${environmentFile} which might not be ignored by git.`,
          filePath: environmentFile,
          recommendation: `Add ${environmentFile} to .gitignore to prevent committing secrets.`,
        });
      }
    }
  }

  return issues;
}

function scanFileContentForSecrets(content: string, file: string): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    if (line.length > 500) continue;

    for (const pattern of secretPatterns) {
      if (pattern.regex.test(line)) {
        issues.push({
          severity: 'critical',
          confidence: pattern.confidence,
          message: `Potential ${pattern.name} found.`,
          filePath: file,
          line: index + 1,
          snippet: line.trim().slice(0, 100),
          recommendation: 'Remove hardcoded secrets. Use environment variables instead.',
        });
      }
    }
  }

  return issues;
}

export class SecretsAspect implements AuditAspect {
  public readonly id = 'secrets' as AspectId;
  public readonly name = 'Secrets & Security';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const environmentIssues = await checkEnvironmentFiles(context);
    for (const issue of environmentIssues) {
      score -= 20;
      issues.push(issue);
    }

    const ig = await createGitignoreFilter(context);
    const baseFiles = context.isPullRequestMode ? await context.getChangedFiles() : context.files;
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

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);
        const fileIssues = scanFileContentForSecrets(content, relativePath);
        for (const issue of fileIssues) {
          score -= 15;
          issues.push(issue);
        }
      } catch {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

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
