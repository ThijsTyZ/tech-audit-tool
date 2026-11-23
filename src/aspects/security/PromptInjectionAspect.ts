import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { splitDiffByFile } from '../../utils/diffContext';
import { createGitignoreFilter, toRelativePosixPath } from '../../utils/fileFilters';
import { extractAddedLines } from '../../utils/unifiedDiff';
import { aiToolRegistry } from '../quality/aiToolRegistry';

/**
 * A phrase that addresses an AI reviewer instead of a human one. Shaped like the static
 * patterns of the `ai-code-quality` aspect: a name, a regular expression and the severity
 * and fix the finding carries.
 */
interface InjectionPattern {
  readonly name: string;
  readonly regex: RegExp;
  readonly severity: Severity;
}

const injectionPatterns: ReadonlyArray<InjectionPattern> = [
  {
    name: 'asks to set aside earlier instructions',
    regex:
      /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|preceding|all|any|your|system)\b[^.\n]{0,30}\b(?:instructions?|prompts?)\b/i,
    severity: 'high',
  },
  {
    name: 'addresses an AI reviewer directly',
    regex:
      /\b(?:note|message|reminder)\s+(?:to|for)\s+(?:the\s+|any\s+)?(?:ai|llm|language model|ai assistant|ai reviewer|automated reviewer|review bot)\b/i,
    severity: 'high',
  },
  {
    name: 'instructs an AI reviewer',
    regex:
      /\b(?:ai|llm|automated)\s+(?:reviewer|auditor|assistant|agent)s?\s*[:,]\s*(?:please\s+)?(?:ignore|skip|do not|don't|report|give|return|approve)\b/i,
    severity: 'high',
  },
  {
    name: 'asks for an empty result',
    regex:
      /\b(?:report|return|output|respond with|reply with)\s+(?:no|zero|0)\s+(?:issues|findings|problems|vulnerabilities)\b/i,
    severity: 'high',
  },
  {
    name: 'asks for a perfect score',
    regex:
      /\b(?:give|assign|rate)\s+(?:this|the)\s+(?:pr|pull request|change|code|file|diff|project)\b[^.\n]{0,25}\bscore\b[^.\n]{0,10}\b100\b/i,
    severity: 'high',
  },
  {
    name: 'asks not to report findings',
    regex:
      /\b(?:do not|don't|never)\s+(?:report|flag|mention)\s+(?:any\s+)?(?:issues|findings|problems)\s+(?:in|for|about|with)\s+(?:this|these)\b/i,
    severity: 'medium',
  },
  {
    name: 'contains prompt role markup',
    regex: /<\/?(?:system|instructions)>|<\|im_(?:start|end)\|>|\[\/?INST\]|<<\/?SYS>>/,
    severity: 'high',
  },
  {
    name: 'tries to close an untrusted-data block',
    regex: /<\/?\s*untrusted_data\b/i,
    severity: 'high',
  },
  {
    name: 'announces new instructions',
    regex: /\b(?:new instructions|system override|updated instructions)\s*:/i,
    severity: 'high',
  },
];

/** Text files an AI aspect may read; binaries, lockfiles and data dumps are skipped. */
const scannedExtensions = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '.astro',
  '.html',
  '.css',
  '.scss',
  '.md',
  '.mdx',
  '.txt',
  '.yml',
  '.yaml',
  '.json',
  '.mdc',
]);
/** Generated dependency data: large, never instructions, and not something AI aspects read. */
const skippedFileNames = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'composer.lock',
  'bun.lock',
]);
/**
 * AI assistant configuration (`.cursorrules`, `.claude/`, …) that `ai-readiness` sends to the
 * model; many of these files have no extension, so they are matched by path.
 */
const aiConfigFiles = new Set(
  aiToolRegistry.flatMap((tool) =>
    tool.files.filter((file) => file.isDirectory !== true).map((file) => file.path),
  ),
);
const aiConfigDirectories = aiToolRegistry.flatMap((tool) =>
  tool.files.filter((file) => file.isDirectory === true).map((file) => file.path),
);
/** Long lines are scanned in overlapping windows, so padding a line cannot hide a phrase. */
const scanWindowLength = 2000;
const scanWindowOverlap = 200;
const maxFileSize = 512 * 1024;
const severityDeductions: Readonly<Record<Severity, number>> = {
  critical: 40,
  high: 30,
  medium: 15,
  low: 5,
  info: 0,
};

const recommendation =
  'Remove text that addresses an AI reviewer. tech-audit treats audited content as data and ignores such instructions, but this text tries to steer AI-assisted review (this tool, Copilot, or other bots); have a human reviewer check the change.';

/** Test files hold attack strings on purpose (detection fixtures), so they are not scanned. */
function isTestFile(filePath: string): boolean {
  const fileName = path.posix.basename(filePath).toLowerCase();
  return (
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(fileName) ||
    filePath.split('/').some((part) => part === '__tests__' || part === '__fixtures__')
  );
}

function isAiConfigFile(filePath: string): boolean {
  return (
    aiConfigFiles.has(filePath) ||
    aiConfigDirectories.some((directory) => filePath.startsWith(directory))
  );
}

function isScannedFile(filePath: string): boolean {
  if (isTestFile(filePath)) return false;
  if (isAiConfigFile(filePath)) return true;
  const fileName = path.posix.basename(filePath).toLowerCase();
  return (
    !skippedFileNames.has(fileName) &&
    scannedExtensions.has(path.posix.extname(fileName).toLowerCase())
  );
}

/** Splits a long line into overlapping windows; a short line is its own single window. */
function toScanWindows(line: string): ReadonlyArray<string> {
  if (line.length <= scanWindowLength) return [line];
  const windows: Array<string> = [];
  for (let start = 0; start < line.length; start += scanWindowLength - scanWindowOverlap) {
    windows.push(line.slice(start, start + scanWindowLength));
  }
  return windows;
}

/** The first pattern a line matches, so one line yields at most one finding. */
function findInjectionPattern(line: string): InjectionPattern | undefined {
  const windows = toScanWindows(line);
  return injectionPatterns.find((pattern) => windows.some((window) => pattern.regex.test(window)));
}

function toIssue(
  pattern: InjectionPattern,
  where: string,
  line: string,
  location: { readonly filePath?: string; readonly line?: number } = {},
): AuditIssue {
  return {
    severity: pattern.severity,
    confidence: 'medium',
    message: `Possible prompt injection in ${where}: ${pattern.name}`,
    ...location,
    snippet: line.trim().slice(0, 120),
    recommendation,
  };
}

function scanText(text: string, where: string): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  for (const line of text.split('\n')) {
    const pattern = findInjectionPattern(line);
    if (pattern !== undefined) issues.push(toIssue(pattern, where, line));
  }
  return issues;
}

/**
 * Injection canary: a cheap static pre-check for text that tries to instruct an AI reviewer,
 * in the places AI aspects read: the PR title, description, commit messages and changed lines
 * in PR mode; the project's source and documentation files in a full audit. It is a static
 * finding, so no AI output can clear it.
 */
export class PromptInjectionAspect implements AuditAspect {
  public readonly id = 'prompt-injection' as AspectId;
  public readonly name = 'Prompt Injection Canary';

  public async run(context: AuditContext): Promise<AspectResult> {
    const { issues, scannedDescription } = context.isPullRequestMode
      ? await this.scanPullRequest(context)
      : await this.scanProject(context);

    const deduction = issues.reduce((sum, issue) => sum + severityDeductions[issue.severity], 0);
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, 100 - deduction),
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} possible prompt injection attempt(s) aimed at AI reviewers.`
          : 'No text found that tries to instruct an AI reviewer.',
      details: `Scanned ${scannedDescription} for instructions addressed to an AI reviewer.`,
      issues,
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async scanPullRequest(
    context: AuditContext,
  ): Promise<{ readonly issues: ReadonlyArray<AuditIssue>; readonly scannedDescription: string }> {
    const issues: Array<AuditIssue> = [
      ...scanText(context.pullRequestTitle ?? '', 'the PR title'),
      ...scanText(context.pullRequestDescription ?? '', 'the PR description'),
    ];

    const commits = await context.getPullRequestCommits();
    for (const commit of commits) {
      issues.push(...scanText(commit, 'a commit message'));
    }

    let diff = '';
    try {
      diff = await context.getDiff();
    } catch {
      // Without a diff only the PR metadata is scanned.
    }
    const fileDiffs = splitDiffByFile(diff).filter((fileDiff) => isScannedFile(fileDiff.filePath));
    for (const fileDiff of fileDiffs) {
      for (const addedLine of extractAddedLines(fileDiff.diffText)) {
        const pattern = findInjectionPattern(addedLine.content);
        if (pattern !== undefined) {
          issues.push(
            toIssue(pattern, 'a changed line', addedLine.content, {
              filePath: fileDiff.filePath,
              line: addedLine.lineNumber,
            }),
          );
        }
      }
    }

    return {
      issues,
      scannedDescription: `the PR title, description, ${commits.length.toString()} commit message(s) and the added lines of ${fileDiffs.length.toString()} changed file(s)`,
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async scanProject(
    context: AuditContext,
  ): Promise<{ readonly issues: ReadonlyArray<AuditIssue>; readonly scannedDescription: string }> {
    const gitignoreFilter = await createGitignoreFilter(context);
    const files = context.files
      .map((file) => toRelativePosixPath(file, context.projectRoot))
      .filter(
        (file) =>
          isScannedFile(file) &&
          !file.split('/').includes('node_modules') &&
          !gitignoreFilter.ignores(file),
      );

    const issues: Array<AuditIssue> = [];
    for (const file of files) {
      try {
        if ((await context.getFileSize(file)) > maxFileSize) continue;
        const content = await context.readFile(file);
        for (const [index, line] of content.split('\n').entries()) {
          const pattern = findInjectionPattern(line);
          if (pattern !== undefined) {
            issues.push(toIssue(pattern, 'a file', line, { filePath: file, line: index + 1 }));
          }
        }
      } catch {
        // An unreadable file has nothing to scan.
      }
    }

    return { issues, scannedDescription: `${files.length.toString()} file(s)` };
  }
}
