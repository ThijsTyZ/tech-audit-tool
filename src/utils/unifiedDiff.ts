export interface AddedDiffLine {
  readonly lineNumber: number;
  readonly content: string;
}

export interface LineRange {
  readonly start: number;
  readonly end: number;
}

const hunkHeaderPattern = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const newFileHeaderPattern = /^\+\+\+ (?:b\/)?(.+)$/;

/**
 * Extracts the added lines from unified diff text, with their line numbers in
 * the new version of the file. Removed lines, context lines and diff metadata
 * (headers, hunk markers, "no newline" annotations) are skipped, so line-based
 * analyzers can scan only the code a change introduces and report real file
 * line numbers.
 */
/**
 * Extracts, per file in a unified diff, the line ranges (in the new version of
 * the file) that were added or changed. Consecutive added lines are coalesced
 * into a single range. Deleted files (`+++ /dev/null`) are skipped. Paths are
 * returned as they appear in the diff, relative to the git root, without the
 * `b/` prefix.
 */
export function extractChangedLineRangesByFile(
  diffText: string,
): ReadonlyMap<string, ReadonlyArray<LineRange>> {
  const rangesByFile = new Map<string, Array<LineRange>>();
  let currentFile: string | undefined;
  let newFileLineNumber = 0;
  let isInsideHunk = false;

  const addLine = (lineNumber: number): void => {
    if (currentFile === undefined) {
      return;
    }
    const ranges = rangesByFile.get(currentFile) ?? [];
    const lastRange = ranges.at(-1);
    if (lastRange?.end === lineNumber - 1) {
      ranges[ranges.length - 1] = { start: lastRange.start, end: lineNumber };
    } else {
      ranges.push({ start: lineNumber, end: lineNumber });
    }
    rangesByFile.set(currentFile, ranges);
  };

  for (const line of diffText.split('\n')) {
    if (!isInsideHunk) {
      const newFileMatch = newFileHeaderPattern.exec(line);
      if (newFileMatch) {
        const filePath = newFileMatch[1];
        currentFile = filePath === undefined || filePath === '/dev/null' ? undefined : filePath;
        continue;
      }
    }
    const hunkMatch = hunkHeaderPattern.exec(line);
    if (hunkMatch) {
      const capturedLineNumber = hunkMatch[1];
      newFileLineNumber = capturedLineNumber === undefined ? 0 : Number(capturedLineNumber);
      isInsideHunk = true;
      continue;
    }
    if (line.startsWith('diff ')) {
      currentFile = undefined;
      isInsideHunk = false;
      continue;
    }
    if (!isInsideHunk || line.startsWith('\\')) {
      continue;
    }
    if (line.startsWith('+')) {
      addLine(newFileLineNumber);
      newFileLineNumber++;
    } else if (!line.startsWith('-')) {
      newFileLineNumber++;
    }
  }

  return rangesByFile;
}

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
