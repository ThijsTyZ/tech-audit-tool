import { type FixSuggestion, type FixSuggestionsResult } from '../types';

/**
 * Why a suggested fix could not be applied safely to the working tree.
 *
 * - `file-not-found` — the target file could not be read.
 * - `code-not-found` — the `originalCode` snippet does not appear in the file.
 * - `ambiguous-match` — the `originalCode` snippet appears more than once, so
 *   replacing it would be guesswork.
 * - `no-op` — `originalCode` and `suggestedCode` are identical once trimmed.
 * - `whole-file-rewrite` — the snippet spans most of the file; applying it would
 *   be an unreviewable rewrite rather than a targeted fix.
 */
export type FixSkipReason =
  | 'file-not-found'
  | 'code-not-found'
  | 'ambiguous-match'
  | 'no-op'
  | 'whole-file-rewrite';

export interface AppliedFix {
  readonly filePath: string;
  readonly suggestion: FixSuggestion;
}

export interface SkippedFix {
  readonly filePath: string;
  readonly suggestion: FixSuggestion;
  readonly reason: FixSkipReason;
}

export interface FixApplicationResult {
  readonly applied: ReadonlyArray<AppliedFix>;
  readonly skipped: ReadonlyArray<SkippedFix>;
  readonly changedFiles: ReadonlyArray<string>;
}

export interface FixApplierIo {
  readonly readFile: (filePath: string) => Promise<string>;
  readonly writeFile: (filePath: string, content: string) => Promise<void>;
}

/**
 * A snippet covering this fraction (or more) of the file's non-empty lines is
 * treated as a whole-file rewrite and skipped rather than applied blindly.
 */
const wholeFileRewriteRatio = 0.8;

function countOccurrences(haystack: string, needle: string): number {
  if (needle.length === 0) {
    return 0;
  }

  let count = 0;
  let fromIndex = 0;

  for (;;) {
    const matchIndex = haystack.indexOf(needle, fromIndex);
    if (matchIndex === -1) {
      break;
    }
    count += 1;
    // Advance by one character, not by `needle.length`, so overlapping
    // occurrences (e.g. `aa` in `aaa`) are both counted — an overlapping
    // snippet is ambiguous and must not be treated as a unique match.
    fromIndex = matchIndex + 1;
  }

  return count;
}

function nonEmptyLineCount(content: string): number {
  return content.split('\n').filter((line) => line.trim().length > 0).length;
}

function classifyFix(fileContent: string, suggestion: FixSuggestion): FixSkipReason | undefined {
  if (suggestion.originalCode.trim() === suggestion.suggestedCode.trim()) {
    return 'no-op';
  }

  const occurrences = countOccurrences(fileContent, suggestion.originalCode);
  if (occurrences === 0) {
    return 'code-not-found';
  }
  if (occurrences > 1) {
    return 'ambiguous-match';
  }

  const fileLines = nonEmptyLineCount(fileContent);
  const snippetLines = nonEmptyLineCount(suggestion.originalCode);
  if (fileLines > 0 && snippetLines / fileLines >= wholeFileRewriteRatio) {
    return 'whole-file-rewrite';
  }

  return undefined;
}

function groupSuggestionsByFile(
  suggestions: ReadonlyArray<FixSuggestion>,
): ReadonlyMap<string, ReadonlyArray<FixSuggestion>> {
  const grouped = new Map<string, Array<FixSuggestion>>();

  for (const suggestion of suggestions) {
    const existing = grouped.get(suggestion.filePath);
    if (existing) {
      existing.push(suggestion);
    } else {
      grouped.set(suggestion.filePath, [suggestion]);
    }
  }

  return grouped;
}

/**
 * Applies the safe subset of AI fix suggestions directly to the working tree.
 *
 * "Safe" means the `originalCode` snippet appears exactly once in the target
 * file, the change is not a no-op, and it is not a whole-file rewrite. Anything
 * else is reported in `skipped` with a reason and left untouched, so a human can
 * still act on it from the `*-fixes.md` report.
 *
 * Multiple fixes to the same file are applied sequentially against the evolving
 * file contents; a fix whose snippet is invalidated by an earlier one is skipped
 * as `code-not-found` rather than corrupting the file.
 */
export async function applyFixSuggestions(
  result: FixSuggestionsResult,
  io: FixApplierIo,
): Promise<FixApplicationResult> {
  const applied: Array<AppliedFix> = [];
  const skipped: Array<SkippedFix> = [];
  const changedFiles: Array<string> = [];

  for (const [filePath, fileSuggestions] of groupSuggestionsByFile(result.suggestions)) {
    let content: string;
    try {
      content = await io.readFile(filePath);
    } catch {
      for (const suggestion of fileSuggestions) {
        skipped.push({ filePath, suggestion, reason: 'file-not-found' });
      }
      continue;
    }

    let didChangeFile = false;

    for (const suggestion of fileSuggestions) {
      const skipReason = classifyFix(content, suggestion);
      if (skipReason) {
        skipped.push({ filePath, suggestion, reason: skipReason });
        continue;
      }

      content = content.replace(suggestion.originalCode, suggestion.suggestedCode);
      didChangeFile = true;
      applied.push({ filePath, suggestion });
    }

    if (didChangeFile) {
      await io.writeFile(filePath, content);
      changedFiles.push(filePath);
    }
  }

  return { applied, skipped, changedFiles };
}

const skipReasonDescriptions: Readonly<Record<FixSkipReason, string>> = {
  'file-not-found': 'file could not be read',
  'code-not-found': 'the original code snippet was not found in the file',
  'ambiguous-match': 'the original code snippet appears more than once',
  'no-op': 'the suggested code is identical to the original',
  'whole-file-rewrite': 'the change would rewrite most of the file',
};

export function describeSkipReason(reason: FixSkipReason): string {
  return skipReasonDescriptions[reason];
}

export const fixApplier = {
  applyFixSuggestions,
  describeSkipReason,
  /** Visible for testing */
  classifyFix,
  countOccurrences,
};
