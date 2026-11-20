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

  it('should keep allowed tags', () => {
    expect(
      sanitizeCommentText('<details><summary>Files</summary><script>x</script></details>', {
        allowedTags: ['details', 'summary'],
      }),
    ).toBe('<details><summary>Files</summary>&lt;script>x&lt;/script></details>');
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

  it('should truncate text beyond the length limit', () => {
    expect(sanitizeCommentText('x'.repeat(20), { maxLength: 10 })).toBe(`${'x'.repeat(9)}…`);
    expect(sanitizeCommentText('short', { maxLength: 10 })).toBe('short');
  });
});
