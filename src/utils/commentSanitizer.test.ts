import { describe, expect, it } from 'vitest';

import { sanitizeCommentText } from './commentSanitizer';

describe('sanitizeCommentText', () => {
  it('should leave ordinary text unchanged', () => {
    const text = 'Rename `data` to `userProfile` (a < b and b > c); mail dev@example.com.';
    expect(sanitizeCommentText(text)).toBe(text);
  });

  it('should escape raw HTML tags, comments and declarations', () => {
    expect(sanitizeCommentText('<img src=x onerror=alert(1)> and </details> <!-- hide -->')).toBe(
      '&lt;img src=x onerror=alert(1)> and &lt;/details> &lt;!-- hide -->',
    );
  });

  it('should turn user and team mentions into code spans', () => {
    expect(sanitizeCommentText('@octocat please review, cc @org/security-team and (@all)')).toBe(
      '`@octocat` please review, cc `@org/security-team` and (`@all`)',
    );
  });

  it('should not touch e-mail addresses or scoped package names in code', () => {
    expect(sanitizeCommentText('Contact a@b.io about `@types/node`.')).toBe(
      'Contact a@b.io about `@types/node`.',
    );
  });

  it('should leave inline code and fenced code blocks untouched', () => {
    const text =
      'Use `Array<string>` here:\n```ts\nconst list: Array<string> = []; // @owner\n```\n<b>done</b>';
    expect(sanitizeCommentText(text)).toBe(
      'Use `Array<string>` here:\n```ts\nconst list: Array<string> = []; // @owner\n```\n&lt;b>done&lt;/b>',
    );
  });

  it('should not treat backslash-escaped backticks as code', () => {
    expect(sanitizeCommentText('\\`@octocat <img src=x>\\`')).toBe(
      '\\``@octocat` &lt;img src=x>\\`',
    );
  });

  it('should escape unmatched backticks so they cannot pair with later text', () => {
    expect(sanitizeCommentText('a `b @c <i>')).toBe('a \\`b `@c` &lt;i>');
    expect(sanitizeCommentText('``code` @c``')).toBe('``code` @c``');
  });

  it('should not pair backticks across lines or blank lines', () => {
    expect(sanitizeCommentText('a `\n\n@octocat <img src=x>\n\n`')).toBe(
      'a \\`\n\n`@octocat` &lt;img src=x>\n\n\\`',
    );
  });

  it('should close a fence at a longer fence, as Markdown does', () => {
    const text = 'Fix:\n```\ncode\n````\n@octocat <img src=x>\n```\nmore';
    expect(sanitizeCommentText(text)).toBe(
      'Fix:\n```\ncode\n````\n`@octocat` &lt;img src=x>\n\\`\\`\\`\nmore',
    );
  });

  it('should escape fence openers that are unclosed or on the first line', () => {
    expect(sanitizeCommentText('Fix:\n~~~\n@octocat')).toBe('Fix:\n\\~\\~\\~\n`@octocat`');
    expect(sanitizeCommentText('```\n@octocat <img src=x>\n```')).toBe(
      '\\`\\`\\`\n`@octocat` &lt;img src=x>\n\\`\\`\\`',
    );
  });

  it('should escape indented fences, which a list boundary can close early', () => {
    const text = 'Fix:\n- item\n  ~~~\n  code\n# outside\n@octocat <img src=x>\n~~~';
    expect(sanitizeCommentText(text)).toBe(
      'Fix:\n- item\n  \\~\\~\\~\n  code\n# outside\n`@octocat` &lt;img src=x>\n\\~\\~\\~',
    );
  });

  it('should neutralise escaped mentions, which Markdown renders as mentions', () => {
    expect(sanitizeCommentText(String.raw`hi \@octocat`)).toBe('hi `@octocat`');
  });

  it('should truncate before sanitising, so a cut code span cannot reactivate its content', () => {
    const text = `\`@octocat <img src=x>${' '.repeat(300)}\``;

    const sanitized = sanitizeCommentText(text, { maxLength: 100 });

    expect(sanitized.startsWith('\\``@octocat` &lt;img src=x>')).toBe(true);
    expect(sanitized.endsWith('…')).toBe(true);
  });

  it('should truncate text beyond the length limit', () => {
    expect(sanitizeCommentText('x'.repeat(20), { maxLength: 10 })).toBe(`${'x'.repeat(9)}…`);
    expect(sanitizeCommentText('short', { maxLength: 10 })).toBe('short');
  });
});
