import { describe, it, expect } from 'vitest';

import { fileFilters, ignoredDirectories, defaultIgnoreGlobs } from './fileFilters';

describe('fileFilters', () => {
  describe('isSourceFile', () => {
    it('should return true for regular source files', () => {
      expect(fileFilters.isSourceFile('src/index.ts')).toBe(true);
      expect(fileFilters.isSourceFile('src/components/Button.tsx')).toBe(true);
      expect(fileFilters.isSourceFile('src/utils/helper.js')).toBe(true);
    });

    it('should return false for minified files', () => {
      expect(fileFilters.isSourceFile('dist/bundle.min.js')).toBe(false);
      expect(fileFilters.isSourceFile('src/utils/helper.min.ts')).toBe(false);
    });

    it('should return false for bundled files', () => {
      expect(fileFilters.isSourceFile('dist/main.bundle.js')).toBe(false);
    });

    it('should return false for declaration files', () => {
      expect(fileFilters.isSourceFile('src/types.d.ts')).toBe(false);
    });

    it('should return false for test files', () => {
      expect(fileFilters.isSourceFile('src/components/Button.test.tsx')).toBe(false);
      expect(fileFilters.isSourceFile('src/utils/helper.spec.ts')).toBe(false);
      expect(fileFilters.isSourceFile('src/__tests__/utils.ts')).toBe(false);
    });

    it('should return false for files in ignored directories', () => {
      expect(fileFilters.isSourceFile('node_modules/package/index.js')).toBe(false);
      expect(fileFilters.isSourceFile('dist/index.js')).toBe(false);
      expect(fileFilters.isSourceFile('coverage/lcov-report/index.html')).toBe(false);
      expect(fileFilters.isSourceFile('.next/server/pages/index.js')).toBe(false);
    });
  });

  describe('ignoredDirectories', () => {
    it('should contain expected directories', () => {
      expect(ignoredDirectories).toContain('node_modules');
      expect(ignoredDirectories).toContain('dist');
      expect(ignoredDirectories).toContain('coverage');
    });
  });

  describe('defaultIgnoreGlobs', () => {
    it('should contain patterns for ignored directories', () => {
      expect(defaultIgnoreGlobs).toContain('**/node_modules/**');
      expect(defaultIgnoreGlobs).toContain('**/dist/**');
    });

    it('should contain patterns for test files', () => {
      expect(defaultIgnoreGlobs).toContain('**/*.test.{ts,tsx,js,jsx}');
    });
  });
});
