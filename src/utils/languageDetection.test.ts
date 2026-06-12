import { describe, expect, it } from 'vitest';

import { getLanguageFromFilePath } from './languageDetection';

describe('getLanguageFromFilePath', () => {
  it('should map TypeScript extensions', () => {
    expect(getLanguageFromFilePath('src/app.ts')).toBe('typescript');
    expect(getLanguageFromFilePath('src/App.tsx')).toBe('typescript');
  });

  it('should map JavaScript extensions', () => {
    expect(getLanguageFromFilePath('index.js')).toBe('javascript');
    expect(getLanguageFromFilePath('index.cjs')).toBe('javascript');
  });

  it('should map config file extensions', () => {
    expect(getLanguageFromFilePath('package.json')).toBe('json');
    expect(getLanguageFromFilePath('.github/workflows/ci.yml')).toBe('yaml');
  });

  it('should return an empty string for unknown extensions', () => {
    expect(getLanguageFromFilePath('README.md')).toBe('');
    expect(getLanguageFromFilePath('Makefile')).toBe('');
  });

  it('should be case-insensitive', () => {
    expect(getLanguageFromFilePath('src/App.TS')).toBe('typescript');
  });
});
