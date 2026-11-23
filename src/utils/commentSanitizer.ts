/**
 * Cleans text that tech-audit posts to a pull request. Issue text can come from an AI model
 * that read PR-controlled content, or quote that content directly (commit messages, code), so
 * it must not inject markup or ping people under the reviewer's token.
 */

export interface CommentSanitizeOptions {
  /** Truncates longer text (before sanitising), marking the cut with an ellipsis. */
  readonly maxLength?: number;
}

interface TextSegment {
  readonly text: string;
  readonly isCode: boolean;
}

/** The start of an HTML tag, comment or declaration. */
const tagStartPattern = /<(?=\/?[a-z]|!|\?)/gi;
/** `@name` or `@org/team` that is not part of an e-mail address or a word. */
const mentionPattern = /(^|[^\w@./-])@([a-z\d](?:[\w-]*[a-z\d])?(?:\/[\w.-]+)?)/gi;

function backtickRunLength(text: string, start: number): number {
  let end = start;
  while (text[end] === '`') end++;
  return end - start;
}

/** Where the next backtick run of exactly `length` backticks starts, or -1. */
function findClosingRun(text: string, from: number, length: number): number {
  let index = text.indexOf('`', from);
  while (index !== -1) {
    const runLength = backtickRunLength(text, index);
    if (runLength === length) return index;
    index = text.indexOf('`', index + runLength);
  }
  return -1;
}

/** A fence opener: up to three spaces, then three or more backticks or tildes. */
const fenceOpenerPattern = /^( {0,3})(`{3,}|~{3,})(.*)/;

interface Fence {
  readonly character: string;
  readonly length: number;
  /**
   * An indented fence may belong to a list item that a later, unindented line closes
   * together with the fence, so only an unindented fence is certain to hold its content.
   */
  readonly isIndented: boolean;
}

function parseFenceOpener(line: string): Fence | undefined {
  const match = fenceOpenerPattern.exec(line);
  const run = match?.[2];
  if (run === undefined) return undefined;
  const character = run.charAt(0);
  // A backtick fence's info string cannot hold backticks; such a line is inline code.
  if (character === '`' && (match?.[3] ?? '').includes('`')) return undefined;
  return { character, length: run.length, isIndented: (match?.[1] ?? '') !== '' };
}

function isClosingFence(line: string, fence: Fence): boolean {
  const match = /^ {0,3}(`+|~+)\s*$/.exec(line);
  const run = match?.[1];
  return run?.startsWith(fence.character) === true && run.length >= fence.length;
}

/** The index of the line that closes `fence`, searching from `from`, or -1. */
function findClosingFenceLine(lines: ReadonlyArray<string>, from: number, fence: Fence): number {
  for (let index = from; index < lines.length; index++) {
    if (isClosingFence(lines[index] ?? '', fence)) return index;
  }
  return -1;
}

/** Escapes the fence characters at the start of a line, so the line cannot open a fence. */
function escapeFenceOpener(line: string): string {
  return line.replace(
    /^( {0,3})(`+|~+)/,
    (_match: string, indent: string, run: string) =>
      indent + run.replaceAll(/[`~]/g, String.raw`\$&`),
  );
}

/**
 * Splits one line into inline code spans and plain text, following Markdown's rules: a
 * backslash-escaped backtick opens nothing, and a span closes only at a backtick run of the
 * same length. A span is only exempted when it closes on the same line, because a span
 * cannot cross a block boundary and the line's block context depends on where the text ends
 * up in the comment. Unmatched runs are escaped, so they cannot pair with other backticks.
 */
function splitInlineCode(line: string): ReadonlyArray<TextSegment> {
  const segments: Array<TextSegment> = [];
  let plain = '';
  let index = 0;
  while (index < line.length) {
    const character = line[index];
    if (character === '\\' && index + 1 < line.length) {
      // Markdown renders `\@name` as `@name`: drop that escape so the mention is found.
      plain += line[index + 1] === '@' ? '@' : line.slice(index, index + 2);
      index += 2;
    } else if (character === '`') {
      const runLength = backtickRunLength(line, index);
      const closingIndex = findClosingRun(line, index + runLength, runLength);
      if (closingIndex === -1) {
        plain += '\\`'.repeat(runLength);
        index += runLength;
      } else {
        segments.push({ text: plain, isCode: false });
        plain = '';
        segments.push({ text: line.slice(index, closingIndex + runLength), isCode: true });
        index = closingIndex + runLength;
      }
    } else {
      plain += character ?? '';
      index++;
    }
  }
  segments.push({ text: plain, isCode: false });
  return segments;
}

/**
 * Splits text into code (fenced blocks and inline code spans, where markup and mentions are
 * inert) and plain text. A fenced block is only exempted when it opens unindented at the
 * start of a line after the first (the first line may continue a line of the comment, where
 * it opens nothing) and has a closing fence; any other fence opener is escaped.
 */
function splitCodeSegments(text: string): ReadonlyArray<TextSegment> {
  const lines = text.split('\n');
  const segments: Array<TextSegment> = [];
  let index = 0;
  while (index < lines.length) {
    if (index > 0) segments.push({ text: '\n', isCode: false });
    const line = lines[index] ?? '';
    const fence = parseFenceOpener(line);
    const closingIndex =
      fence === undefined || fence.isIndented || index === 0
        ? -1
        : findClosingFenceLine(lines, index + 1, fence);
    if (closingIndex === -1) {
      segments.push(...splitInlineCode(fence === undefined ? line : escapeFenceOpener(line)));
      index++;
    } else {
      segments.push({ text: lines.slice(index, closingIndex + 1).join('\n'), isCode: true });
      index = closingIndex + 1;
    }
  }
  return segments;
}

function sanitizePlainText(text: string): string {
  return text
    .replaceAll(tagStartPattern, '&lt;')
    .replaceAll(
      mentionPattern,
      (_match: string, prefix: string, name: string) => `${prefix}\`@${name}\``,
    );
}

function truncate(text: string, maxLength: number | undefined): string {
  if (maxLength === undefined || text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

/**
 * Truncates to `maxLength`, then escapes raw HTML and turns `@mentions` into code spans,
 * leaving real code spans and fenced code blocks untouched. Truncating first means a cut can
 * never reopen sanitised text: a code span that lost its closing backticks is plain text.
 */
export function sanitizeCommentText(text: string, options: CommentSanitizeOptions = {}): string {
  return splitCodeSegments(truncate(text, options.maxLength))
    .map((segment) => (segment.isCode ? segment.text : sanitizePlainText(segment.text)))
    .join('');
}
