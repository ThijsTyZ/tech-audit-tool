import { type AiService } from '../services/AiService';
import {
  type AuditIssue,
  type AuditResult,
  type FixSuggestion,
  type FixSuggestionsResult,
  type Severity,
} from '../types';
import { parseAiResponse } from '../utils/aiResponseParser';
import { toRelativePosixPath } from '../utils/fileFilters';
import { getLanguageFromFilePath } from '../utils/languageDetection';
import { withUntrustedDataPolicy, wrapUntrustedData } from '../utils/promptContext';

const systemPrompt =
  withUntrustedDataPolicy(`You are a senior developer providing concrete code fixes for issues found in a code audit.
For each issue, provide the original problematic code and a corrected version with a clear explanation.
Output ONLY valid JSON with no trailing commas.`);

const maxCodeContextLines = 50;
const minLinesPerIssue = 3;
const severityOrder: ReadonlyArray<Severity> = ['critical', 'high', 'medium', 'low', 'info'];

interface IssueWithFile {
  readonly issue: AuditIssue;
  readonly filePath: string;
}

interface AiFixSuggestion {
  readonly issueIndex?: number;
  readonly filePath?: string;
  readonly originalCode?: string;
  readonly suggestedCode?: string;
  readonly explanation?: string;
}

interface AiBatchFixResponse {
  readonly suggestions?: ReadonlyArray<AiFixSuggestion>;
}

function isRateLimitError(error: unknown): boolean {
  if (error instanceof Error) {
    const message = error.message.toLowerCase();
    return (
      message.includes('rate limit') || message.includes('429') || message.includes('too many')
    );
  }
  return false;
}

function severityRank(severity: Severity): number {
  const index = severityOrder.indexOf(severity);
  return index === -1 ? severityOrder.length : index;
}

function normalizeIssueFilePath(filePath: string, projectRoot: string): string {
  const normalizedPath = toRelativePosixPath(filePath, projectRoot);

  if (normalizedPath.length > 0) {
    return normalizedPath;
  }

  return filePath.replaceAll('\\', '/');
}

function collectIssuesWithFiles(
  auditResult: AuditResult,
  projectRoot: string = process.cwd(),
): ReadonlyArray<IssueWithFile> {
  const issues: Array<IssueWithFile> = [];

  for (const aspect of auditResult.aspects) {
    for (const issue of aspect.issues) {
      if (issue.filePath) {
        const normalizedFilePath = normalizeIssueFilePath(issue.filePath, projectRoot);
        issues.push({ issue, filePath: normalizedFilePath });
      }
    }
  }

  return issues.toSorted((a, b) => severityRank(a.issue.severity) - severityRank(b.issue.severity));
}

function groupByFile(
  issues: ReadonlyArray<IssueWithFile>,
): ReadonlyMap<string, ReadonlyArray<IssueWithFile>> {
  const grouped = new Map<string, Array<IssueWithFile>>();

  for (const item of issues) {
    const existing = grouped.get(item.filePath);
    if (existing) {
      existing.push(item);
    } else {
      grouped.set(item.filePath, [item]);
    }
  }

  return grouped;
}

async function readFileContext(
  filePath: string,
  readFile: (path: string) => Promise<string>,
  issueLines?: ReadonlyArray<number>,
): Promise<string> {
  try {
    const content = await readFile(filePath);
    if (!content.trim()) {
      return '';
    }

    const lines = content.split('\n');
    const validLines = (issueLines ?? []).filter((line) => line > 0);

    if (validLines.length > 0) {
      const minLine = Math.min(...validLines);
      const maxLine = Math.max(...validLines);
      const issueSpan = maxLine - minLine + 1;

      if (issueSpan <= maxCodeContextLines) {
        const remainingPadding = maxCodeContextLines - issueSpan;
        const halfPadding = Math.floor(remainingPadding / 2);
        const start = Math.max(0, minLine - 1 - halfPadding);
        const end = Math.min(lines.length, maxLine + halfPadding);
        return lines
          .slice(start, end)
          .map((lineContent, index) => `${(start + index + 1).toString()}: ${lineContent}`)
          .join('\n');
      }

      const sortedLines = validLines.toSorted((a, b) => a - b);
      const linesPerIssue = Math.max(
        minLinesPerIssue,
        Math.floor(maxCodeContextLines / sortedLines.length),
      );
      const halfWindow = Math.floor(linesPerIssue / 2);
      const blocks: Array<string> = [];
      let totalLines = 0;

      for (const issueLine of sortedLines) {
        if (totalLines >= maxCodeContextLines) {
          break;
        }
        const blockStart = Math.max(0, issueLine - 1 - halfWindow);
        const blockEnd = Math.min(lines.length, issueLine + halfWindow);
        const remaining = maxCodeContextLines - totalLines;
        const blockLines = lines.slice(blockStart, Math.min(blockEnd, blockStart + remaining));
        const block = blockLines
          .map((lineContent, index) => `${(blockStart + index + 1).toString()}: ${lineContent}`)
          .join('\n');
        blocks.push(block);
        totalLines += blockLines.length;
      }

      return blocks.join('\n...\n');
    }

    return lines
      .slice(0, maxCodeContextLines)
      .map((lineContent, index) => `${(index + 1).toString()}: ${lineContent}`)
      .join('\n');
  } catch {
    return '';
  }
}

function buildBatchPrompt(
  filePath: string,
  issues: ReadonlyArray<IssueWithFile>,
  codeContext: string,
): string {
  const issueDescriptions = issues.map((item, issueIndex) => ({
    issueIndex,
    severity: item.issue.severity,
    message: item.issue.message,
    line: item.issue.line,
    recommendation: item.issue.recommendation,
    snippet: item.issue.snippet,
  }));

  return `Analyze the following code and provide concrete fix suggestions for each issue.

File:
${wrapUntrustedData('file path', filePath)}

Code context:
${wrapUntrustedData('code context', codeContext)}

Issues found:
${wrapUntrustedData('issues', JSON.stringify(issueDescriptions, undefined, 2))}

For each issue, provide a JSON response with this format:
{
  "suggestions": [
    {
      "issueIndex": <the index from the issue>,
      "filePath": "<file path>",
      "originalCode": "<the problematic code snippet>",
      "suggestedCode": "<the corrected code snippet>",
      "explanation": "<brief explanation of what was changed and why>"
    }
  ]
}

Rules:
- Each suggestion MUST include the "issueIndex" matching the issue it addresses
- Provide ONLY the relevant code snippets, not the entire file
- Keep original and suggested code short and focused on the change
- If you cannot suggest a fix for an issue, omit it from the suggestions array
- Order suggestions by issue severity (critical first)`;
}

function mapAiSuggestionToFixSuggestion(
  aiSuggestion: AiFixSuggestion,
  fallbackFilePath: string,
  issues: ReadonlyArray<IssueWithFile>,
): FixSuggestion | undefined {
  if (!aiSuggestion.originalCode || !aiSuggestion.suggestedCode || !aiSuggestion.explanation) {
    return undefined;
  }

  if (aiSuggestion.issueIndex === undefined) {
    return undefined;
  }

  const matchingIssue = issues[aiSuggestion.issueIndex]?.issue;
  if (!matchingIssue) {
    return undefined;
  }

  return {
    filePath: fallbackFilePath,
    issue: { ...matchingIssue, filePath: fallbackFilePath },
    originalCode: aiSuggestion.originalCode,
    suggestedCode: aiSuggestion.suggestedCode,
    explanation: aiSuggestion.explanation,
  };
}

async function processFileBatch(
  filePath: string,
  issues: ReadonlyArray<IssueWithFile>,
  codeContext: string,
  aiService: AiService,
): Promise<ReadonlyArray<FixSuggestion>> {
  const prompt = buildBatchPrompt(filePath, issues, codeContext);

  try {
    const response = await aiService.generate(prompt, systemPrompt);
    const parsed = parseAiResponse<AiBatchFixResponse>(response);

    const suggestions: Array<FixSuggestion> = [];
    for (const aiSuggestion of parsed.suggestions ?? []) {
      const mapped = mapAiSuggestionToFixSuggestion(aiSuggestion, filePath, issues);
      if (mapped) {
        suggestions.push(mapped);
      }
    }

    return suggestions;
  } catch (error) {
    if (isRateLimitError(error)) {
      console.warn(`Rate limit handling for ${filePath} is delegated to AiService.generate().`);
    }

    console.error(`Fix suggestion generation failed for ${filePath}:`, error);
    return [];
  }
}

export async function generateFixSuggestionsForIssues(
  issues: ReadonlyArray<AuditIssue>,
  aiService: AiService,
  readFile: (path: string) => Promise<string>,
  projectRoot: string,
  projectName: string,
): Promise<FixSuggestionsResult> {
  const issuesWithFiles: Array<IssueWithFile> = [];
  for (const issue of issues) {
    if (issue.filePath) {
      issuesWithFiles.push({
        issue,
        filePath: normalizeIssueFilePath(issue.filePath, projectRoot),
      });
    }
  }
  const sortedIssues = issuesWithFiles.toSorted(
    (a, b) => severityRank(a.issue.severity) - severityRank(b.issue.severity),
  );

  const groupedIssues = groupByFile(sortedIssues);
  const allSuggestions: Array<FixSuggestion> = [];

  for (const [filePath, fileIssues] of groupedIssues) {
    const issueLines = fileIssues
      .map((item) => item.issue.line)
      .filter((line): line is number => line !== undefined);
    const codeContext = await readFileContext(filePath, readFile, issueLines);

    if (!codeContext) {
      continue;
    }

    const suggestions = await processFileBatch(filePath, fileIssues, codeContext, aiService);
    allSuggestions.push(...suggestions);
  }

  return {
    projectName,
    timestamp: new Date().toISOString(),
    suggestions: allSuggestions,
    totalIssuesProcessed: sortedIssues.length,
    totalSuggestionsGenerated: allSuggestions.length,
  };
}

export async function generateFixSuggestions(
  auditResult: AuditResult,
  aiService: AiService,
  readFile: (path: string) => Promise<string>,
  projectRoot: string,
): Promise<FixSuggestionsResult> {
  const allIssues = auditResult.aspects.flatMap((aspect) => [...aspect.issues]);
  return generateFixSuggestionsForIssues(
    allIssues,
    aiService,
    readFile,
    projectRoot,
    auditResult.projectName,
  );
}

export function formatFixSuggestionsAsMarkdown(
  result: FixSuggestionsResult,
  projectRoot?: string,
): string {
  const lines: Array<string> = [
    `# Fix Suggestions for ${result.projectName}`,
    '',
    `> Generated: ${result.timestamp}`,
    `> Issues processed: ${result.totalIssuesProcessed.toString()} | Suggestions generated: ${result.totalSuggestionsGenerated.toString()}`,
    '',
  ];

  if (result.suggestions.length === 0) {
    lines.push('No fix suggestions could be generated for the found issues.');
    return lines.join('\n');
  }

  const normalizePath = (filePath: string): string =>
    projectRoot ? toRelativePosixPath(filePath, projectRoot) : filePath;

  const sortedSuggestions = result.suggestions.toSorted((a, b) => {
    const fileCompare = normalizePath(a.filePath).localeCompare(normalizePath(b.filePath));
    if (fileCompare !== 0) {
      return fileCompare;
    }
    const severityCompare = severityRank(a.issue.severity) - severityRank(b.issue.severity);
    if (severityCompare !== 0) {
      return severityCompare;
    }
    return (a.issue.line ?? 0) - (b.issue.line ?? 0);
  });

  let currentFile = '';

  for (const suggestion of sortedSuggestions) {
    const normalizedPath = normalizePath(suggestion.filePath);
    if (normalizedPath !== currentFile) {
      currentFile = normalizedPath;
      lines.push(`## ${currentFile}`, '');
    }

    const language = getLanguageFromFilePath(suggestion.filePath);

    lines.push(
      `### ${suggestion.issue.severity.toUpperCase()}: ${suggestion.issue.message}`,
      '',
      suggestion.explanation,
      '',
      '**Before:**',
      `\`\`\`${language}`,
      suggestion.originalCode,
      '```',
      '',
      '**After:**',
      `\`\`\`${language}`,
      suggestion.suggestedCode,
      '```',
      '',
      '---',
      '',
    );
  }

  return lines.join('\n');
}

export const fixSuggester = {
  generateFixSuggestions,
  generateFixSuggestionsForIssues,
  formatFixSuggestionsAsMarkdown,
  /** Visible for testing */
  buildBatchPrompt,
  collectIssuesWithFiles,
  groupByFile,
  readFileContext,
};
