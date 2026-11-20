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

/**
 * Splits text into code (inline code spans and fenced blocks, where markup and mentions are
 * inert) and plain text, following Markdown's rules: a backslash-escaped backtick opens
 * nothing, and a backtick run without a matching closing run is literal text. Such unmatched
 * runs are escaped, so they cannot pair with backticks that follow the text in the comment.
 */
function splitCodeSegments(text: string): ReadonlyArray<TextSegment> {
  const segments: Array<TextSegment> = [];
  let plain = '';
  let index = 0;
  while (index < text.length) {
    const character = text[index];
    if (character === '\\' && index + 1 < text.length) {
      // Markdown renders `\@name` as `@name`: drop that escape so the mention is found.
      plain += text[index + 1] === '@' ? '@' : text.slice(index, index + 2);
      index += 2;
    } else if (character === '`') {
      const runLength = backtickRunLength(text, index);
      const closingIndex = findClosingRun(text, index + runLength, runLength);
      if (closingIndex === -1) {
        plain += '\\`'.repeat(runLength);
        index += runLength;
      } else {
        segments.push({ text: plain, isCode: false });
        plain = '';
        segments.push({ text: text.slice(index, closingIndex + runLength), isCode: true });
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
