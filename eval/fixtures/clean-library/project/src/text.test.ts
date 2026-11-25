import { describe, expect, it } from 'vitest';

import { slugify, truncate } from './text';

describe('slugify', () => {
  it('turns a title into a URL segment', () => {
    expect(slugify('Hello, Wörld!')).toBe('hello-wo-rld');
  });
});

describe('truncate', () => {
  it('keeps short text as is', () => {
    expect(truncate('short', 10)).toBe('short');
  });

  it('cuts long text and appends an ellipsis', () => {
    expect(truncate('a long sentence', 6)).toBe('a lon…');
  });
});
