import {
  type AspectCacheInput,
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

/**
 * How many recent commits to scan for history secrets, bounded for performance. Each commit's
 * patch is fetched with a separate `git show` call rather than one `git log -p` for the whole
 * range: this keeps each child-process buffer small and bounds the work, so if one huge commit
 * does overflow `execCommandWithArgs`'s `maxBuffer`, only that commit's tail is degraded rather
 * than the whole scan.
 */
const maxHistoryCommitsToScan = 200;
const maxHistoryLineLength = 500;

/** Lockfile names excluded from history secret scanning: they carry long base64 integrity hashes that read as high entropy but aren't secrets. */
const historyExcludedFileNamePattern =
  /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|composer\.lock|Gemfile\.lock)$/i;
/** Binary/asset extensions excluded from history secret scanning. */
const historyExcludedExtensionPattern = /\.(lock|png|jpe?g|gif|svg|ico|woff2?|ttf|eot)$/i;

function isExcludedFromHistoryScan(filePath: string): boolean {
  return (
    historyExcludedFileNamePattern.test(filePath) || historyExcludedExtensionPattern.test(filePath)
  );
}

const highEntropyAssignmentPattern = /[:=]\s*['"]([A-Za-z0-9+/_.-]{20,100})['"]/;
const minHighEntropyValueLength = 20;
/** Bits/char cutoff for flagging a token as high-entropy; tuned so typical identifiers/URLs/prose score below it while random base64/hex-like secrets score above. */
const highEntropyThreshold = 4;
const pureHexPattern = /^[0-9a-f]+$/i;

interface GitHistorySecretMatch {
  readonly commitHash: string;
  readonly filePath: string;
  readonly patternName: string;
  readonly confidence: Confidence;
  readonly redactedSnippet: string;
}

function redactValueInContent(content: string, value: string): string {
  const trimmedContent = content.trim();
  const redactedValue =
    value.length <= 8
      ? '*'.repeat(value.length)
      : `${value.slice(0, 4)}${'*'.repeat(value.length - 8)}${value.slice(-4)}`;

  return trimmedContent.replace(value, redactedValue).slice(0, 100);
}

function shannonEntropy(value: string): number {
  const frequencyByCharacter = new Map<string, number>();
  for (const character of value) {
    frequencyByCharacter.set(character, (frequencyByCharacter.get(character) ?? 0) + 1);
  }

  let entropy = 0;
  for (const count of frequencyByCharacter.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }

  return entropy;
}

function findHighEntropyToken(content: string): string | undefined {
  if (content.includes('://')) return undefined;

  const match = highEntropyAssignmentPattern.exec(content);
  const value = match?.[1];
  if (value === undefined || value.length < minHighEntropyValueLength) return undefined;
  if (pureHexPattern.test(value)) return undefined;

  return shannonEntropy(value) >= highEntropyThreshold ? value : undefined;
}

function parseCommitPatchForSecrets(
  commitHash: string,
  patch: string,
  seenKeys: Set<string>,
): ReadonlyArray<GitHistorySecretMatch> {
  const matches: Array<GitHistorySecretMatch> = [];
  let currentFilePath = '';

  for (const line of patch.split('\n')) {
    const fileMatch = /^\+\+\+ b\/(.+)$/.exec(line);
    if (fileMatch) {
      currentFilePath = fileMatch[1] ?? '';
      continue;
    }

    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    if (isExcludedFromHistoryScan(currentFilePath)) continue;

    const content = line.slice(1);
    if (content.length === 0 || content.length > maxHistoryLineLength) continue;

    for (const pattern of secretPatterns) {
      const match = pattern.regex.exec(content);
      if (!match) continue;

      const dedupeKey = `${commitHash}:${currentFilePath}:${pattern.name}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      matches.push({
        commitHash,
        filePath: currentFilePath,
        patternName: pattern.name,
        confidence: pattern.confidence,
        redactedSnippet: redactValueInContent(content, match[0]),
      });
    }

    const entropyValue = findHighEntropyToken(content);
    if (entropyValue !== undefined) {
      const dedupeKey = `${commitHash}:${currentFilePath}:high-entropy`;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        matches.push({
          commitHash,
          filePath: currentFilePath,
          patternName: 'High-Entropy Token',
          confidence: 'medium',
          redactedSnippet: redactValueInContent(content, entropyValue),
        });
      }
    }
  }

  return matches;
}

async function listRecentCommitHashes(context: AuditContext): Promise<ReadonlyArray<string>> {
  try {
    const output = await context.execCommandWithArgs('git', [
      'log',
      '-n',
      maxHistoryCommitsToScan.toString(),
      '--format=%H',
    ]);
    return output
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    return [];
  }
}

async function getCommitPatch(context: AuditContext, commitHash: string): Promise<string> {
  try {
    return await context.execCommandWithArgs('git', ['show', commitHash, '--no-color', '-p']);
  } catch {
    return '';
  }
}

async function checkGitHistoryForSecrets(
  context: AuditContext,
): Promise<ReadonlyArray<AuditIssue>> {
  const commitHashes = await listRecentCommitHashes(context);
  const seenKeys = new Set<string>();
  const allMatches: Array<GitHistorySecretMatch> = [];

  for (const commitHash of commitHashes) {
    const patch = await getCommitPatch(context, commitHash);
    if (patch.length === 0) continue;
    allMatches.push(...parseCommitPatchForSecrets(commitHash.slice(0, 12), patch, seenKeys));
  }

  return allMatches.map((match) => ({
    severity: 'critical',
    confidence: match.confidence,
    message: `Potential ${match.patternName} found in git history (commit ${match.commitHash}), even though it may no longer be present in the working tree.`,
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
  public readonly cacheInputs: ReadonlyArray<AspectCacheInput> = ['git-head'];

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

    // The history scan walks up to `maxHistoryCommitsToScan` commits on the
    // whole branch, so in PR mode it reports pre-existing findings that are
    // outside the PR's diff — noise that would swamp the score. The per-file
    // diff scan above already covers whatever secrets the PR itself introduces.
    if (!context.isPullRequestMode) {
      const historyIssues = await checkGitHistoryForSecrets(context);
      for (const issue of historyIssues) {
        score -= 15;
        issues.push(issue);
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
      details: context.isPullRequestMode
        ? `Scanned ${sourceFiles.length.toString()} changed files for secrets and checked .env configuration. Git-history scan skipped in PR mode.`
        : `Scanned ${sourceFiles.length.toString()} files and up to ${maxHistoryCommitsToScan.toString()} recent commits for secrets, and checked .env configuration.`,
      issues,
    };
  }
}
