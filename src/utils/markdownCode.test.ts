import { describe, expect, it } from 'vitest';

import { formatCodeFence, formatInlineCode } from './markdownCode';

describe('formatInlineCode', () => {
  it('should use single backticks for plain text', () => {
    expect(formatInlineCode('src/app.ts:12')).toBe('`src/app.ts:12`');
  });

  it('should use a delimiter longer than any backtick run inside', () => {
    expect(formatInlineCode('ignore ` @octocat <img src=x> ` please')).toBe(
      '``ignore ` @octocat <img src=x> ` please``',
    );
    expect(formatInlineCode('a ``` b')).toBe('````a ``` b````');
  });

  it('should pad content that starts or ends with a backtick or space', () => {
    expect(formatInlineCode('`tick')).toBe('`` `tick ``');
    expect(formatInlineCode(' lead')).toBe('`  lead `');
  });

  it('should keep the span on one line', () => {
    expect(formatInlineCode('a\nb\r\nc')).toBe('`a\\nb\\nc`');
  });
});

describe('formatCodeFence', () => {
  it('should use a triple-backtick fence for ordinary code', () => {
    expect(formatCodeFence('const a = 1;', 'ts')).toBe('```ts\nconst a = 1;\n```');
  });

  it('should use a fence longer than any backtick run in the content', () => {
    expect(formatCodeFence('```\n@octocat <img src=x>\n````')).toBe(
      '`````\n```\n@octocat <img src=x>\n````\n`````',
    );
  });
});
