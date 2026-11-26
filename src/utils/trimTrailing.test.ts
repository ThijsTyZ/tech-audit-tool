import { describe, expect, it } from 'vitest';

import { trimTrailing } from './trimTrailing';

describe('trimTrailing', () => {
  it('removes every trailing occurrence of the characters', () => {
    expect(trimTrailing('https://example.com///', '/')).toBe('https://example.com');
    expect(trimTrailing('fix things.!.', '.!')).toBe('fix things');
  });

  it('keeps occurrences that are not at the end', () => {
    expect(trimTrailing('/api//users', '/')).toBe('/api//users');
  });

  it('returns an empty string when every character is trimmed', () => {
    expect(trimTrailing('///', '/')).toBe('');
    expect(trimTrailing('', '/')).toBe('');
  });
});
