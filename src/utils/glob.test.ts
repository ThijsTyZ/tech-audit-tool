import { describe, expect, it } from 'vitest';

import { globToRegExp, hasGlobSyntax, matchesAnyGlob } from './glob';

describe('globToRegExp', () => {
  it.each([
    ['src/*.ts', 'src/a.ts', true],
    ['src/*.ts', 'src/nested/a.ts', false],
    ['src/**', 'src/nested/deep/a.ts', true],
    ['**/*.css', 'main.css', true],
    ['**/*.css', 'assets/styles/main.css', true],
    ['src/**/index.ts', 'src/index.ts', true],
    ['file?.js', 'file1.js', true],
    ['file?.js', 'file/.js', false],
    ['src/**/*.{ts,tsx}', 'src/components/Button.tsx', true],
    ['src/**/*.{ts,tsx}', 'src/components/Button.jsx', false],
    ['{src,lib}/index.ts', 'lib/index.ts', true],
    ['a.b+c(d).ts', 'a.b+c(d).ts', true],
    ['a.b.ts', 'aXb.ts', false],
    ['unclosed{brace', 'unclosed{brace', true],
  ])('%s matches %s: %s', (pattern, filePath, isExpectedMatch) => {
    expect(globToRegExp(pattern).test(filePath)).toBe(isExpectedMatch);
  });
});

describe('hasGlobSyntax', () => {
  it('distinguishes literal paths from globs', () => {
    expect(hasGlobSyntax('.github/CODEOWNERS')).toBe(false);
    expect(hasGlobSyntax('lodash')).toBe(false);
    expect(hasGlobSyntax('docs/*.md')).toBe(true);
    expect(hasGlobSyntax('file?.js')).toBe(true);
    expect(hasGlobSyntax('{a,b}')).toBe(true);
  });
});

describe('matchesAnyGlob', () => {
  it('matches when at least one pattern matches', () => {
    const patterns = [globToRegExp('src/**'), globToRegExp('lib/*.ts')];

    expect(matchesAnyGlob('lib/a.ts', patterns)).toBe(true);
    expect(matchesAnyGlob('test/a.ts', patterns)).toBe(false);
    expect(matchesAnyGlob('src/a.ts', [])).toBe(false);
  });
});
