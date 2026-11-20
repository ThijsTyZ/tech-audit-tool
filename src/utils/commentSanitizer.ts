/**
 * Cleans text that tech-audit posts to a pull request. Issue text can come from an AI model
 * that read PR-controlled content, or quote that content directly (commit messages, code), so
 * it must not inject markup or ping people under the reviewer's token.
 */

export interface CommentSanitizeOptions {
  /** Truncates longer text, marking the cut with an ellipsis. */
  readonly maxLength?: number;
  /** HTML tags that are kept as they are (lowercase names), e.g. the report's own `details`. */
  readonly allowedTags?: ReadonlyArray<string>;
}

/** Fenced code blocks and inline code spans: markup and mentions inside them are inert. */
const codePattern = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g;
/** The start of an HTML tag, comment or declaration. */
const tagStartPattern = /<(?=(\/?)([a-z][\w-]*)|!|\?)/gi;
/** `@name` or `@org/team` that is not part of an e-mail address or a word. */
const mentionPattern = /(^|[^\w`@./-])@([a-z\d](?:[\w-]*[a-z\d])?(?:\/[\w.-]+)?)/gi;

function escapeTags(text: string, allowedTags: ReadonlySet<string>): string {
  return text.replaceAll(tagStartPattern, (match: string, ...groups: Array<unknown>) => {
    const tagName = groups[1];
    return typeof tagName === 'string' && allowedTags.has(tagName.toLowerCase()) ? match : '&lt;';
  });
}

function neutraliseMentions(text: string): string {
  return text.replaceAll(mentionPattern, (_match: string, prefix: string, name: string) => {
    return `${prefix}\`@${name}\``;
  });
}

function truncate(text: string, maxLength: number | undefined): string {
  if (maxLength === undefined || text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

/**
 * Escapes raw HTML (except `allowedTags`) and turns `@mentions` into code spans, leaving code
 * spans and fenced code blocks untouched, then applies the length limit.
 */
export function sanitizeCommentText(text: string, options: CommentSanitizeOptions = {}): string {
  const allowedTags = new Set(options.allowedTags);
  const sanitized = text
    .split(codePattern)
    .map((part, index) =>
      index % 2 === 1 ? part : neutraliseMentions(escapeTags(part, allowedTags)),
    )
    .join('');
  return truncate(sanitized, options.maxLength);
}
