export interface AddedDiffLine {
  readonly lineNumber: number;
  readonly content: string;
}

const hunkHeaderPattern = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/**
 * Extracts the added lines from unified diff text, with their line numbers in
 * the new version of the file. Removed lines, context lines and diff metadata
 * (headers, hunk markers, "no newline" annotations) are skipped, so line-based
 * analyzers can scan only the code a change introduces and report real file
 * line numbers.
 */
export function extractAddedLines(diffText: string): ReadonlyArray<AddedDiffLine> {
  const addedLines: Array<AddedDiffLine> = [];
  let newFileLineNumber = 0;
  let isInsideHunk = false;

  for (const line of diffText.split('\n')) {
    const hunkMatch = hunkHeaderPattern.exec(line);
    if (hunkMatch) {
      const capturedLineNumber = hunkMatch[1];
      newFileLineNumber = capturedLineNumber === undefined ? 0 : Number(capturedLineNumber);
      isInsideHunk = true;
      continue;
    }
    if (line.startsWith('diff ')) {
      isInsideHunk = false;
      continue;
    }
    if (!isInsideHunk || line.startsWith('\\')) {
      continue;
    }
    if (line.startsWith('+')) {
      addedLines.push({ lineNumber: newFileLineNumber, content: line.slice(1) });
      newFileLineNumber++;
    } else if (!line.startsWith('-')) {
      newFileLineNumber++;
    }
  }

  return addedLines;
}
