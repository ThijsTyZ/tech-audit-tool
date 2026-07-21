const diffFileHeaderPrefix = 'diff --git ';

export interface FileDiff {
  readonly filePath: string;
  readonly diffText: string;
}

/**
 * Splits a unified diff (as returned by `context.getDiff()`) into one entry
 * per file, using the `diff --git` boundary. Each entry's `diffText` includes
 * that file's header through the end of its hunks. The file path is read
 * from the `+++ b/<path>` line; deleted files (`+++ /dev/null`) fall back to
 * the `---` line so they still get a usable label.
 */
export function splitDiffByFile(diffText: string): ReadonlyArray<FileDiff> {
  const lines = diffText.split('\n');
  const files: Array<FileDiff> = [];
  let currentLines: Array<string> = [];
  let currentPath: string | undefined;

  const flush = (): void => {
    if (currentPath !== undefined && currentLines.length > 0) {
      files.push({ filePath: currentPath, diffText: currentLines.join('\n') });
    }
  };

  for (const line of lines) {
    if (line.startsWith(diffFileHeaderPrefix)) {
      flush();
      currentLines = [line];
      currentPath = undefined;
      continue;
    }

    currentLines.push(line);

    if (currentPath === undefined) {
      if (line.startsWith('+++ b/')) {
        currentPath = line.slice('+++ b/'.length);
      } else if (line.startsWith('+++ ') && line !== '+++ /dev/null') {
        currentPath = line.slice('+++ '.length);
      } else if (line.startsWith('--- a/')) {
        currentPath = line.slice('--- a/'.length);
      }
    }
  }
  flush();

  return files;
}

/**
 * Truncates a single file's diff text to fit within `maxLength`, appending a
 * note so the AI (and anyone reading the prompt) knows content was cut.
 */
function truncateFileDiff(fileDiff: FileDiff, maxLength: number): string {
  if (fileDiff.diffText.length <= maxLength) {
    return fileDiff.diffText;
  }
  return `${fileDiff.diffText.slice(0, maxLength)}\n... (diff truncated)`;
}

/**
 * Splits a unified diff into chunks that each fit within `maxChunkLength`
 * characters, so large PRs can be sent to an AI aspect across multiple
 * requests instead of failing or being silently cut off mid-file. Chunking
 * happens at file boundaries: each file's diff is kept whole within a chunk
 * whenever possible, and only truncated (with a trailing note) when a single
 * file's diff alone exceeds the budget.
 *
 * Returns a single chunk (possibly empty) when the whole diff already fits.
 */
export function chunkDiffText(diffText: string, maxChunkLength: number): ReadonlyArray<string> {
  const files = splitDiffByFile(diffText);
  if (files.length === 0) {
    return diffText.length > 0
      ? [truncateFileDiff({ filePath: '', diffText }, maxChunkLength)]
      : [];
  }

  const chunks: Array<string> = [];
  let currentChunk = '';

  for (const file of files) {
    const fileText = truncateFileDiff(file, maxChunkLength);
    const candidate = currentChunk === '' ? fileText : `${currentChunk}\n${fileText}`;

    if (candidate.length <= maxChunkLength || currentChunk === '') {
      currentChunk = candidate;
      continue;
    }

    chunks.push(currentChunk);
    currentChunk = fileText;
  }

  if (currentChunk !== '') {
    chunks.push(currentChunk);
  }

  return chunks;
}
