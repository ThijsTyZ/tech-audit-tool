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

/** How many recent commits to scan for history secrets; bounded to keep `git log -p` fast and its output small. */
const maxHistoryCommitsToScan = 200;
const maxHistoryLineLength = 500;

interface GitHistorySecretMatch {
  readonly commitHash: string;
  readonly filePath: string;
  readonly pattern: SecretPattern;
  readonly redactedSnippet: string;
}

function redactSecretMatch(content: string, regex: RegExp): string {
  const trimmed = content.trim().slice(0, 100);
  const match = regex.exec(content);
  if (!match) return trimmed;

  const value = match[0];
  const redactedValue =
    value.length <= 8
      ? '*'.repeat(value.length)
      : `${value.slice(0, 4)}${'*'.repeat(value.length - 8)}${value.slice(-4)}`;

  return trimmed.replace(value, redactedValue);
}

function parseGitHistoryForSecrets(log: string): ReadonlyArray<GitHistorySecretMatch> {
  const matches: Array<GitHistorySecretMatch> = [];
  const seenKeys = new Set<string>();
  let currentCommitHash = '';
  let currentFilePath = '';

  for (const line of log.split('\n')) {
    const commitMatch = /^commit ([0-9a-f]{7,40})/.exec(line);
    if (commitMatch) {
      currentCommitHash = (commitMatch[1] ?? '').slice(0, 12);
      continue;
    }

    const fileMatch = /^\+\+\+ b\/(.+)$/.exec(line);
    if (fileMatch) {
      currentFilePath = fileMatch[1] ?? '';
      continue;
    }

    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    const content = line.slice(1);
    if (content.length === 0 || content.length > maxHistoryLineLength) continue;

    for (const pattern of secretPatterns) {
      if (!pattern.regex.test(content)) continue;

      const dedupeKey = `${currentCommitHash}:${currentFilePath}:${pattern.name}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      matches.push({
        commitHash: currentCommitHash,
        filePath: currentFilePath,
        pattern,
        redactedSnippet: redactSecretMatch(content, pattern.regex),
      });
    }
  }

  return matches;
}

async function checkGitHistoryForSecrets(
  context: AuditContext,
): Promise<ReadonlyArray<AuditIssue>> {
  let log: string;
  try {
    log = await context.execCommandWithArgs('git', [
      'log',
      '-n',
      maxHistoryCommitsToScan.toString(),
      '-p',
      '--no-color',
    ]);
  } catch {
    return [];
  }

  const matches = parseGitHistoryForSecrets(log);

  return matches.map((match) => ({
    severity: 'critical',
    confidence: match.pattern.confidence,
    message: `Potential ${match.pattern.name} found in git history (commit ${match.commitHash}), even though it may no longer be present in the working tree.`,
    filePath: match.filePath,
    snippet: match.redactedSnippet,
    recommendation:
      'This secret is exposed in git history even if removed from HEAD. Rotate the credential immediately and rewrite history (e.g. git filter-repo or BFG Repo-Cleaner) to purge it.',
  }));
}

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

    const historyIssues = await checkGitHistoryForSecrets(context);
    for (const issue of historyIssues) {
      score -= 15;
      issues.push(issue);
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
      details: `Scanned ${sourceFiles.length.toString()} files and up to ${maxHistoryCommitsToScan.toString()} recent commits for secrets, and checked .env configuration.`,
      issues,
    };
  }
}
