export interface AddedDiffLine {
  readonly lineNumber: number;
  readonly content: string;
}

export interface LineRange {
  readonly start: number;
  readonly end: number;
}

export type DiffFileStatus = 'added' | 'deleted' | 'renamed' | 'modified';

export interface DiffFileChange {
  /** Path in the new version of the tree, relative to the git root. */
  readonly filePath: string;
  /** Previous path, present only for renames. */
  readonly previousPath?: string;
  readonly status: DiffFileStatus;
  readonly added: number;
  readonly deleted: number;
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

const diffHeaderPattern = /^diff --git a\/.+? b\/(?<newPath>.+)$/;
const renameToPattern = /^rename to (?<path>.+)$/;
const renameFromPattern = /^rename from (?<path>.+)$/;

interface MutableDiffFileChange {
  filePath: string;
  previousPath?: string;
  status: DiffFileStatus;
  added: number;
  deleted: number;
}

function toDiffFileChange(change: MutableDiffFileChange): DiffFileChange {
  const { filePath, previousPath, status, added, deleted } = change;
  return previousPath === undefined
    ? { filePath, status, added, deleted }
    : { filePath, previousPath, status, added, deleted };
}

/**
 * Parses a unified diff into one entry per changed file, with how the file
 * changed (added / deleted / renamed / modified) and its added and deleted line
 * counts. Lets aspects reason about the shape of a change — new code vs moved
 * code vs edits — from a single `getDiff()` call instead of one call per file.
 */
export function parseDiffFileChanges(diffText: string): ReadonlyArray<DiffFileChange> {
  const changes: Array<DiffFileChange> = [];
  let current: MutableDiffFileChange | undefined;

  const flush = (): void => {
    if (current !== undefined) {
      changes.push(toDiffFileChange(current));
      current = undefined;
    }
  };

  for (const line of diffText.split('\n')) {
    const headerMatch = diffHeaderPattern.exec(line);
    if (headerMatch?.groups !== undefined) {
      flush();
      current = {
        filePath: headerMatch.groups['newPath'] ?? '',
        status: 'modified',
        added: 0,
        deleted: 0,
      };
      continue;
    }

    if (current === undefined) continue;

    if (line.startsWith('new file mode')) {
      current.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      current.status = 'deleted';
      continue;
    }
    const renameFromMatch = renameFromPattern.exec(line);
    if (renameFromMatch?.groups !== undefined) {
      current.status = 'renamed';
      current.previousPath = renameFromMatch.groups['path'] ?? '';
      continue;
    }
    const renameToMatch = renameToPattern.exec(line);
    if (renameToMatch?.groups !== undefined) {
      current.status = 'renamed';
      current.filePath = renameToMatch.groups['path'] ?? current.filePath;
      continue;
    }

    // Metadata lines (`+++ b/...`, `--- a/...`) must not be counted as content.
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) {
      current.added += 1;
    } else if (line.startsWith('-')) {
      current.deleted += 1;
    }
  }

  flush();
  return changes;
}
