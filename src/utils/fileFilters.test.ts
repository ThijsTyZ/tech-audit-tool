import { describe, it, expect } from 'vitest';

import {
  fileFilters,
  ignoredDirectories,
  defaultIgnoreGlobs,
  createGitignoreFilter,
  toRelativePosixPath,
  filterSourceFiles,
} from './fileFilters';
import { type AuditContext } from '../types';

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

    it('should re-include directories listed in includedIgnoredDirectories', () => {
      expect(fileFilters.isSourceFile('src/config/datadog.ts')).toBe(false);
      expect(fileFilters.isSourceFile('src/config/datadog.ts', ['config'])).toBe(true);
      expect(fileFilters.isSourceFile('src/configs/monitoring.ts', ['config', 'configs'])).toBe(
        true,
      );
    });

    it('should match includedIgnoredDirectories case-insensitively', () => {
      expect(fileFilters.isSourceFile('src/Config/datadog.ts', ['config'])).toBe(true);
      expect(fileFilters.isSourceFile('src/config/datadog.ts', ['Config'])).toBe(true);
    });

    it('should keep other ignored directories excluded when re-including one', () => {
      expect(fileFilters.isSourceFile('node_modules/package/index.js', ['config'])).toBe(false);
      expect(fileFilters.isSourceFile('dist/config/settings.js', ['config'])).toBe(false);
    });

    it('should return false for mock files', () => {
      expect(fileFilters.isSourceFile('src/services/api.mock.ts')).toBe(false);
    });

    it('should return false for story files', () => {
      expect(fileFilters.isSourceFile('src/components/Button.stories.tsx')).toBe(false);
    });

    it('should return false for files in tests/ directory', () => {
      expect(fileFilters.isSourceFile('tests/integration/login.ts')).toBe(false);
    });

    it('should return false for files in .git/ directory', () => {
      expect(fileFilters.isSourceFile('.git/hooks/pre-commit')).toBe(false);
    });

    it('should return false for files in scripts/ directory', () => {
      expect(fileFilters.isSourceFile('scripts/deploy.ts')).toBe(false);
    });

    it('should return false for files in config/ directory', () => {
      expect(fileFilters.isSourceFile('config/webpack.config.ts')).toBe(false);
    });

    it('should return false for files in public/ directory', () => {
      expect(fileFilters.isSourceFile('public/assets/logo.svg')).toBe(false);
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

  describe('createGitignoreFilter', () => {
    const mockContext = (fileContentMap: Record<string, string>): AuditContext =>
      ({
        fileExists: async (path: string) => Boolean(fileContentMap[path]),
        readFile: async (path: string) => fileContentMap[path] ?? '',
      }) as unknown as AuditContext;

    it('should return an ignore instance that respects .gitignore rules', async () => {
      const context = mockContext({
        '.gitignore': 'audit-reports/\n*.log',
      });

      const ig = await createGitignoreFilter(context);
      expect(ig.ignores('audit-reports/some-report.html')).toBe(true);
      expect(ig.ignores('debug.log')).toBe(true);
      expect(ig.ignores('src/index.ts')).toBe(false);
    });

    it('should return an empty ignore instance when .gitignore does not exist', async () => {
      const context = mockContext({});

      const ig = await createGitignoreFilter(context);
      expect(ig.ignores('audit-reports/some-report.html')).toBe(false);
    });

    it('should not throw when reading .gitignore fails', async () => {
      const context = {
        fileExists: async () => true,
        readFile: async () => {
          throw new Error('read error');
        },
      } as unknown as AuditContext;

      await expect(createGitignoreFilter(context)).resolves.toBeDefined();
    });
  });

  describe('filterSourceFiles', () => {
    it('should filter by extension and exclude test/vendor files', async () => {
      const context = {
        projectRoot: '/project',
        files: [
          'src/index.ts',
          'src/utils.test.ts',
          'src/helper.js',
          'node_modules/pkg/index.ts',
          'dist/bundle.js',
          'src/data.json',
          'src/__tests__/foo.ts',
        ],
        isPullRequestMode: false,
        fileExists: async () => false,
        readFile: async () => '',
        getChangedFiles: async () => [],
        getDiff: async () => '',
      } as unknown as AuditContext;

      const ig = await createGitignoreFilter(context);
      const result = await filterSourceFiles(context, ig, ['.ts', '.js']);

      expect(result).toContain('src/index.ts');
      expect(result).toContain('src/helper.js');
      expect(result).not.toContain('src/utils.test.ts');
      expect(result).not.toContain('node_modules/pkg/index.ts');
      expect(result).not.toContain('dist/bundle.js');
      expect(result).not.toContain('src/data.json');
      expect(result).not.toContain('src/__tests__/foo.ts');
    });

    it('should use changed files in PR mode', async () => {
      const context = {
        projectRoot: '/project',
        files: ['src/old.ts'],
        isPullRequestMode: true,
        fileExists: async () => false,
        readFile: async () => '',
        getChangedFiles: async () => ['src/changed.ts'],
        getDiff: async () => '',
      } as unknown as AuditContext;

      const ig = await createGitignoreFilter(context);
      const result = await filterSourceFiles(context, ig, ['.ts']);

      expect(result).toContain('src/changed.ts');
      expect(result).not.toContain('src/old.ts');
    });
  });

  describe('toRelativePosixPath', () => {
    it('should return relative paths unchanged when already relative', () => {
      expect(toRelativePosixPath('audit-reports/report.html', '/project')).toBe(
        'audit-reports/report.html',
      );
    });

    it('should convert absolute paths to project-root-relative paths', () => {
      expect(toRelativePosixPath('/project/audit-reports/report.html', '/project')).toBe(
        'audit-reports/report.html',
      );
    });

    it('should convert backslashes to forward slashes', () => {
      const windowsRelative = String.raw`audit-reports\report.html`;
      expect(toRelativePosixPath(windowsRelative, String.raw`C:\project`)).toBe(
        'audit-reports/report.html',
      );
    });
  });
});
