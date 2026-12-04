import {
  type AspectResult,
  type AuditIssue,
  type AuditResult,
  type CodeContext,
  type CodeContextLine,
} from '../types';

const defaultContextLines = 3;

/**
 * Returns a function that adds the surrounding code lines to an issue with a filePath and line
 * number. Files are read once and cached across calls. Issues without filePath/line or with
 * unreadable files are returned unchanged.
 */
export function createCodeContextEnricher(
  readFile: (filePath: string) => Promise<string>,
  contextLines: number = defaultContextLines,
): (issue: AuditIssue) => Promise<AuditIssue> {
  const fileCache = new Map<string, ReadonlyArray<string>>();

  async function getFileLines(filePath: string): Promise<ReadonlyArray<string> | undefined> {
    if (fileCache.has(filePath)) {
      return fileCache.get(filePath);
    }

    try {
      const content = await readFile(filePath);
      const lines = content.split('\n');
      fileCache.set(filePath, lines);
      return lines;
    } catch {
      fileCache.set(filePath, []);
      return undefined;
    }
  }

  function buildCodeContext(
    fileLines: ReadonlyArray<string>,
    issueLine: number,
  ): CodeContext | undefined {
    if (issueLine <= 0 || issueLine > fileLines.length) {
      return undefined;
    }

    const startLine = Math.max(1, issueLine - contextLines);
    const endLine = Math.min(fileLines.length, issueLine + contextLines);

    const lines: Array<CodeContextLine> = [];
    for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
      const content = fileLines[lineNumber - 1];
      if (content === undefined) continue;
      lines.push({
        lineNumber,
        content,
        isIssueLine: lineNumber === issueLine,
      });
    }

    return { lines };
  }

  async function enrichIssue(issue: AuditIssue): Promise<AuditIssue> {
    if (!issue.filePath || !issue.line || issue.line <= 0) {
      return issue;
    }

    const fileLines = await getFileLines(issue.filePath);
    if (!fileLines || fileLines.length === 0) {
      return issue;
    }

    const codeContext = buildCodeContext(fileLines, issue.line);
    if (!codeContext) {
      return issue;
    }

    return { ...issue, codeContext };
  }

  return enrichIssue;
}

/**
 * Enriches an AuditResult by adding surrounding code lines to each issue
 * that has a filePath and line number. Files are read once and cached.
 * Issues without filePath/line or with unreadable files remain unchanged.
 */
export async function enrichResultWithCodeContext(
  result: AuditResult,
  readFile: (filePath: string) => Promise<string>,
  contextLines: number = defaultContextLines,
): Promise<AuditResult> {
  const enrichIssue = createCodeContextEnricher(readFile, contextLines);

  const enrichedAspects: Array<AspectResult> = [];
  for (const aspect of result.aspects) {
    const enrichedIssues: Array<AuditIssue> = [];
    for (const issue of aspect.issues) {
      enrichedIssues.push(await enrichIssue(issue));
    }
    enrichedAspects.push({ ...aspect, issues: enrichedIssues });
  }

  return { ...result, aspects: enrichedAspects };
}
