import { fileFilters } from './fileFilters';

const diffFileHeaderPrefix = 'diff --git ';

export interface FileDiff {
  readonly filePath: string;
  readonly diffText: string;
}

/**
 * Extensions that carry reviewable source code. Used to keep a raw `git diff`
 * (which also contains docs, tooling config, agent scaffolding, lockfiles and
 * generated output) down to the files an AI code/architecture review can
 * actually reason about — a long-lived feature branch's diff is otherwise
 * dominated by non-code and blows past AI chunk/time budgets.
 */
const sourceCodeDiffExtensions: ReadonlyArray<string> = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.html',
  '.scss',
  '.css',
  '.less',
  '.vue',
  '.svelte',
];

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
 * Reduces a unified diff to only the source-code files worth sending to an AI
 * aspect, dropping docs, `.claude/` and other agent scaffolding, generated
 * output, tests, mocks and vendored code. Returns the concatenated per-file
 * diffs (empty string when nothing relevant changed).
 */
export function filterDiffToSourceFiles(diffText: string): string {
  return splitDiffByFile(diffText)
    .filter((file) => {
      const lowerCasePath = file.filePath.toLowerCase();
      return (
        sourceCodeDiffExtensions.some((extension) => lowerCasePath.endsWith(extension)) &&
        fileFilters.isSourceFile(file.filePath)
      );
    })
    .map((file) => file.diffText)
    .join('\n');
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
 *
 * `maxChunks`, when given, caps how many chunks are produced: the chunks
 * processed one AI request at a time run sequentially, so an unbounded count
 * (a very large branch) would time the aspect out. Once the cap is reached the
 * remaining files are dropped and a trailing note records how many.
 */
export function chunkDiffText(
  diffText: string,
  maxChunkLength: number,
  maxChunks?: number,
): ReadonlyArray<string> {
  const files = splitDiffByFile(diffText);
  if (files.length === 0) {
    return diffText.length > 0
      ? [truncateFileDiff({ filePath: '', diffText }, maxChunkLength)]
      : [];
  }

  const chunks: Array<string> = [];
  let currentChunk = '';
  let droppedFileCount = 0;

  for (const file of files) {
    const fileText = truncateFileDiff(file, maxChunkLength);
    const candidate = currentChunk === '' ? fileText : `${currentChunk}\n${fileText}`;

    if (candidate.length <= maxChunkLength || currentChunk === '') {
      currentChunk = candidate;
      continue;
    }

    if (maxChunks !== undefined && chunks.length + 1 >= maxChunks) {
      droppedFileCount = files.length - files.indexOf(file);
      break;
    }

    chunks.push(currentChunk);
    currentChunk = fileText;
  }

  if (currentChunk !== '') {
    chunks.push(currentChunk);
  }

  if (droppedFileCount > 0) {
    const lastIndex = chunks.length - 1;
    chunks[lastIndex] =
      `${chunks[lastIndex] ?? ''}\n... (${droppedFileCount.toString()} more changed files omitted to keep the review within budget)`;
  }

  return chunks;
}
