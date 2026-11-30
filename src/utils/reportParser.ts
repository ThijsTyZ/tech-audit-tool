import {
  type AspectId,
  type AspectResult,
  type AuditIssue,
  type AuditResult,
  type Severity,
} from '../types';

const severityLevels = new Set<string>(['info', 'low', 'medium', 'high', 'critical']);

function isSeverity(value: string): value is Severity {
  return severityLevels.has(value);
}

function isSectionBoundary(line: string): boolean {
  return line.startsWith('### ') || line.startsWith('## ') || line === '---';
}

function isDetailBoundary(line: string): boolean {
  // prettier-ignore
  return line.startsWith('#### ') || line.startsWith('### ') || line.startsWith('## ') || line === '---';
}

function parseFileSubItem(
  trimmed: string,
): { filePath: string; line: number | undefined } | undefined {
  const fileMatch = /^- File: `(.+?)`(?::(\d+))?$/.exec(trimmed);
  if (!fileMatch) return undefined;
  return {
    filePath: fileMatch[1] ?? '',
    line: fileMatch[2] ? Number.parseInt(fileMatch[2], 10) : undefined,
  };
}

function parseSnippetSubItem(trimmed: string): string | undefined {
  const snippetMatch = /^- Snippet: `(.+)`$/.exec(trimmed);
  return snippetMatch?.[1];
}

function parseRecommendationSubItem(trimmed: string): string | undefined {
  const recommendationMatch = /^- Recommendation: (.+)$/.exec(trimmed);
  return recommendationMatch?.[1];
}

function parseDetailsBlock(
  lines: ReadonlyArray<string>,
  trimmed: string,
  startIndex: number,
): { details: string; endIndex: number } {
  const detailLines: Array<string> = [];
  const inlineDetail = trimmed.slice('- Details:'.length).trim();
  if (inlineDetail.length > 0) {
    detailLines.push(inlineDetail);
  }

  let index = startIndex;
  while (index < lines.length) {
    const detailLine = lines[index];
    if (!detailLine?.startsWith(' '.repeat(4))) {
      break;
    }
    detailLines.push(detailLine.slice(4));
    index += 1;
  }

  return { details: detailLines.join('\n'), endIndex: index };
}

interface IssueSubItems {
  filePath?: string;
  line?: number | undefined;
  snippet?: string;
  details?: string;
  recommendation?: string;
}

function parseIssueSubItems(
  lines: ReadonlyArray<string>,
  startIndex: number,
): { subItems: IssueSubItems; endIndex: number } {
  const subItems: IssueSubItems = {};
  let subIndex = startIndex;

  while (subIndex < lines.length) {
    const subLine = lines[subIndex];
    if (subLine === undefined || (!subLine.startsWith('  ') && subLine.trim().length > 0)) {
      break;
    }

    const trimmed = subLine.trim();

    const fileInfo = parseFileSubItem(trimmed);
    if (fileInfo) {
      subItems.filePath = fileInfo.filePath;
      subItems.line = fileInfo.line;
      subIndex += 1;
      continue;
    }

    const snippet = parseSnippetSubItem(trimmed);
    if (snippet !== undefined) {
      subItems.snippet = snippet;
      subIndex += 1;
      continue;
    }

    if (trimmed.startsWith('- Details:')) {
      const result = parseDetailsBlock(lines, trimmed, subIndex + 1);
      subItems.details = result.details;
      subIndex = result.endIndex;
      continue;
    }

    const recommendation = parseRecommendationSubItem(trimmed);
    if (recommendation !== undefined) {
      subItems.recommendation = recommendation;
      subIndex += 1;
      continue;
    }

    subIndex += 1;
  }

  return { subItems, endIndex: subIndex };
}

function buildIssue(severity: Severity, message: string, subItems: IssueSubItems): AuditIssue {
  return {
    severity,
    message,
    ...(subItems.filePath === undefined ? {} : { filePath: subItems.filePath }),
    ...(subItems.line === undefined ? {} : { line: subItems.line }),
    ...(subItems.snippet === undefined ? {} : { snippet: subItems.snippet }),
    ...(subItems.details === undefined ? {} : { details: subItems.details }),
    ...(subItems.recommendation === undefined ? {} : { recommendation: subItems.recommendation }),
  };
}

function parseIssues(
  lines: ReadonlyArray<string>,
  startIndex: number,
): {
  readonly issues: ReadonlyArray<AuditIssue>;
  readonly endIndex: number;
} {
  const issues: Array<AuditIssue> = [];
  let index = startIndex;

  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined) {
      index += 1;
      continue;
    }

    if (isSectionBoundary(line)) {
      break;
    }

    const issueMatch = /^- .{1,4} \*\*\[(\w+)]\*\* (.+)$/.exec(line);
    if (issueMatch) {
      const severityRaw = (issueMatch[1] ?? '').toLowerCase();
      const severity: Severity = isSeverity(severityRaw) ? severityRaw : 'medium';
      const message = issueMatch[2] ?? '';

      const { subItems, endIndex } = parseIssueSubItems(lines, index + 1);
      issues.push(buildIssue(severity, message, subItems));
      index = endIndex;
      continue;
    }

    index += 1;
  }

  return { issues, endIndex: index };
}

function parseSummaryLine(
  lines: ReadonlyArray<string>,
  startIndex: number,
): { summary: string; endIndex: number } {
  let index = startIndex;

  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined || line.trim().length === 0) {
      index += 1;
      continue;
    }
    if (
      isSectionBoundary(line) ||
      line.startsWith('**Details:**') ||
      line.startsWith('#### Issues')
    ) {
      return { summary: '', endIndex: index };
    }
    return { summary: line, endIndex: index + 1 };
  }

  return { summary: '', endIndex: index };
}

function parseDetailsSection(
  lines: ReadonlyArray<string>,
  startIndex: number,
): { details: string; endIndex: number } {
  let index = startIndex;
  const detailLines: Array<string> = [];

  while (index < lines.length) {
    const detailLine = lines[index];
    if (detailLine === undefined) {
      index += 1;
      continue;
    }
    if (isDetailBoundary(detailLine)) {
      break;
    }
    detailLines.push(detailLine);
    index += 1;
  }

  return { details: detailLines.join('\n').trim(), endIndex: index };
}

function handleHorizontalRule(
  lines: ReadonlyArray<string>,
  index: number,
): { shouldBreak: boolean; nextIndex: number } {
  const nextIndex = index + 1;
  const nextLine = lines[nextIndex];
  if (nextLine?.startsWith('### ') || nextLine?.startsWith('## ')) {
    return { shouldBreak: true, nextIndex };
  }
  return { shouldBreak: false, nextIndex };
}

function parseAspectBody(
  lines: ReadonlyArray<string>,
  startIndex: number,
): {
  summary: string;
  details: string;
  issues: ReadonlyArray<AuditIssue>;
  endIndex: number;
} {
  const { summary, endIndex: summaryEnd } = parseSummaryLine(lines, startIndex);
  let details = '';
  let issues: ReadonlyArray<AuditIssue> = [];
  let index = summaryEnd;

  while (index < lines.length) {
    const line = lines[index];
    if (line === undefined) {
      index += 1;
      continue;
    }

    if (line.startsWith('### ') || line.startsWith('## ')) {
      break;
    }

    if (line === '---') {
      const result = handleHorizontalRule(lines, index);
      index = result.nextIndex;
      if (result.shouldBreak) break;
      continue;
    }

    if (line.startsWith('**Details:**')) {
      const result = parseDetailsSection(lines, index + 1);
      details = result.details;
      index = result.endIndex;
      continue;
    }

    if (line.startsWith('#### Issues')) {
      const result = parseIssues(lines, index + 1);
      issues = result.issues;
      index = result.endIndex;
      continue;
    }

    index += 1;
  }

  return { summary, details, issues, endIndex: index };
}

function toAspectId(aspectName: string): AspectId {
  return aspectName
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/(?:^-)|(?:-$)/g, '') as AspectId;
}

function parseAspectSection(
  lines: ReadonlyArray<string>,
  startIndex: number,
): {
  readonly aspect: AspectResult;
  readonly endIndex: number;
} {
  const headerLine = lines[startIndex] ?? '';
  const headerMatch = /^### (.+?) \((\d+)\/100\)$/.exec(headerLine);

  const aspectName = headerMatch?.[1] ?? 'Unknown';
  const score = headerMatch?.[2] ? Number.parseInt(headerMatch[2], 10) : 0;

  const { summary, details, issues, endIndex } = parseAspectBody(lines, startIndex + 1);

  return {
    aspect: {
      aspectId: toAspectId(aspectName),
      aspectName,
      score,
      summary,
      details,
      issues,
    },
    endIndex,
  };
}

const reportHeaderPrefix = '# Tech Audit Report: ';
const pullRequestModeMarker = '**[PR Review Mode]**';

/**
 * The project name of a report header, without the PR-mode marker that follows it after
 * whitespace. String operations instead of a regex, which backtracks on long whitespace runs.
 */
function parseHeaderProjectName(title: string): string {
  if (!title.endsWith(pullRequestModeMarker)) return title;
  const beforeMarker = title.slice(0, -pullRequestModeMarker.length);
  const projectName = beforeMarker.trimEnd();
  const isMarkerAfterWhitespace =
    projectName.length > 0 && projectName.length < beforeMarker.length;
  return isMarkerAfterWhitespace ? projectName : title;
}

function parseReportHeader(lines: ReadonlyArray<string>): {
  projectName: string;
  timestamp: string;
  overallScore: number;
  isPullRequestMode: boolean;
} {
  let projectName = 'Unknown';
  let timestamp = new Date().toISOString();
  let overallScore = 0;
  let isPullRequestMode = false;

  const header = lines[0] ?? '';
  if (header.startsWith(reportHeaderPrefix) && header.length > reportHeaderPrefix.length) {
    projectName = parseHeaderProjectName(header.slice(reportHeaderPrefix.length));
    isPullRequestMode = header.includes('[PR Review Mode]');
  }

  for (const line of lines.slice(1, 10)) {
    const dateMatch = /^\*\*Date:\*\* (.+)$/.exec(line);
    if (dateMatch) {
      timestamp = dateMatch[1] ?? timestamp;
    }

    const scoreMatch = /^\*\*Overall Score:\*\* (\d+)\/100$/.exec(line);
    if (scoreMatch) {
      overallScore = Number.parseInt(scoreMatch[1] ?? '0', 10);
    }
  }

  return { projectName, timestamp, overallScore, isPullRequestMode };
}

export function parseAuditReport(markdown: string): AuditResult {
  const lines = markdown.split(/\r?\n/);

  const { projectName, timestamp, overallScore, isPullRequestMode } = parseReportHeader(lines);

  // Parse aspect sections (only under "## Detailed Results")
  const aspects: Array<AspectResult> = [];
  let index = 0;
  let isInDetailedResults = false;

  while (index < lines.length) {
    const line = lines[index];
    if (line === '## Detailed Results') {
      isInDetailedResults = true;
      index += 1;
      continue;
    }
    if (isInDetailedResults && line?.startsWith('## ')) {
      break;
    }
    if (isInDetailedResults && line?.startsWith('### ')) {
      const result = parseAspectSection(lines, index);
      aspects.push(result.aspect);
      index = result.endIndex;
    } else {
      index += 1;
    }
  }

  return {
    projectName,
    timestamp,
    aspects,
    overallScore,
    ...(isPullRequestMode ? { isPullRequestMode } : {}),
  };
}
