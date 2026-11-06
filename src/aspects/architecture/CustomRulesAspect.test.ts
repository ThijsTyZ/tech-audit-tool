import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { CustomRulesAspect } from './CustomRulesAspect';
import { type AuditContext, type CustomRule } from '../../types';
import { computeIssueFingerprint } from '../../utils/issueFingerprint';
import { buildProjectGraph } from '../../utils/projectGraph';

interface ContextOptions {
  readonly isPullRequestMode?: boolean;
  readonly changedFiles?: ReadonlyArray<string>;
  readonly diff?: string;
  /** Files listed in `context.files`; defaults to every written file. */
  readonly contextFiles?: ReadonlyArray<string>;
  readonly readFile?: (filePath: string) => Promise<string>;
}

const temporaryDirectories: Array<string> = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => fs.rm(directory, { recursive: true, force: true })),
  );
});

/** Writes `files` to a temporary project and returns a context over it. */
async function createContext(
  files: Readonly<Record<string, string>>,
  customRules: ReadonlyArray<CustomRule> | undefined,
  options: ContextOptions = {},
): Promise<AuditContext> {
  const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'custom-rules-'));
  temporaryDirectories.push(projectRoot);
  for (const [relativePath, content] of Object.entries(files)) {
    const absolutePath = path.join(projectRoot, relativePath);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, content);
  }

  const readFromDisk = async (filePath: string): Promise<string> =>
    fs.readFile(path.resolve(projectRoot, filePath), 'utf8');
  const context = {
    projectRoot,
    files: options.contextFiles ?? Object.keys(files),
    isPullRequestMode: options.isPullRequestMode ?? false,
    config: customRules === undefined ? {} : { customRules },
    readFile: options.readFile ?? readFromDisk,
    fileExists: async (filePath: string): Promise<boolean> => {
      try {
        await fs.access(path.resolve(projectRoot, filePath));
        return true;
      } catch {
        return false;
      }
    },
    getChangedFiles: async (): Promise<ReadonlyArray<string>> => options.changedFiles ?? [],
    getDiff: async (): Promise<string> => options.diff ?? '',
  } as unknown as AuditContext;
  return { ...context, getProjectGraph: async () => buildProjectGraph(context) };
}

describe('CustomRulesAspect', () => {
  const aspect = new CustomRulesAspect();

  it('scores 100 and reports nothing when no custom rules are configured', async () => {
    const result = await aspect.run(
      await createContext({ 'src/a.ts': 'export const a = 1;' }, undefined),
    );

    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toBe('No custom rules configured.');
  });

  describe('forbiddenImport', () => {
    const rules: ReadonlyArray<CustomRule> = [
      {
        id: 'no-legacy-from-features',
        type: 'forbiddenImport',
        message: 'Features must not import the legacy layer',
        severity: 'high',
        recommendation: 'Use the replacement in src/core instead.',
        files: ['src/features/**'],
        imports: ['src/legacy/**', 'moment'],
      },
    ];

    it('reports forbidden project and package imports in scope (bad fixture)', async () => {
      const context = await createContext(
        {
          'src/features/cart.ts': [
            "import { format } from 'moment/locale';",
            "import { oldPrice } from '../legacy/pricing';",
            "import { useState } from 'react';",
            'export const cart = format(oldPrice, useState);',
          ].join('\n'),
          'src/legacy/pricing.ts': 'export const oldPrice = 1;',
          // Out of scope: the rule only applies to src/features/**.
          'src/legacy/report.ts':
            "import { oldPrice } from './pricing';\nexport const r = oldPrice;",
        },
        rules,
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(2);
      expect(result.issues.map((issue) => issue.line)).toEqual([2, 1]);
      expect(result.issues[0]).toMatchObject({
        severity: 'high',
        message: '[no-legacy-from-features] Features must not import the legacy layer',
        filePath: 'src/features/cart.ts',
        recommendation: 'Use the replacement in src/core instead.',
      });
      expect(result.issues[0]?.details).toContain(
        "Import: '../legacy/pricing' (src/legacy/pricing.ts)",
      );
      expect(result.issues[1]?.details).toContain("Import: 'moment/locale'");
      expect(result.score).toBe(80);
      expect(result.summary).toBe('1 of 1 custom rule(s) violated.');
    });

    it('accepts allowed imports (clean fixture)', async () => {
      const context = await createContext(
        {
          'src/features/cart.ts': [
            "import { price } from '../core/pricing';",
            "import { useState } from 'react';",
            "import { momentum } from 'momentum';",
            'export const cart = [price, useState, momentum];',
          ].join('\n'),
          'src/core/pricing.ts': 'export const price = 1;',
        },
        rules,
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(0);
      expect(result.score).toBe(100);
      expect(result.summary).toBe('All 1 custom rule(s) pass.');
    });

    it('skips files matched by exclude', async () => {
      const context = await createContext(
        {
          'src/features/legacyBridge.ts': "import { oldPrice } from '../legacy/pricing';",
          'src/legacy/pricing.ts': 'export const oldPrice = 1;',
        },
        [{ ...rules[0], exclude: ['src/features/legacyBridge.ts'] } as CustomRule],
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(0);
    });
  });

  describe('forbiddenPattern', () => {
    const rules: ReadonlyArray<CustomRule> = [
      {
        id: 'no-console-log',
        type: 'forbiddenPattern',
        message: 'Use the logger instead of console.log',
        pattern: String.raw`console\.log\(`,
      },
    ];

    it('reports every matching line with a snippet (bad fixture)', async () => {
      const context = await createContext(
        {
          'src/a.ts': "const value = 1;\nconsole.log('debug', value);\nconsole.log(value);",
          // Test files are not part of the default scope.
          'src/a.test.ts': "console.log('allowed in tests');",
        },
        rules,
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(2);
      expect(result.issues[0]).toMatchObject({
        severity: 'medium',
        filePath: 'src/a.ts',
        line: 2,
        snippet: "console.log('debug', value);",
      });
      expect(result.score).toBe(90);
    });

    it('accepts files without a match (clean fixture)', async () => {
      const context = await createContext(
        { 'src/a.ts': "import { logger } from './logger';\nlogger.info('ok');" },
        rules,
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(0);
    });

    it('honours flags and an explicit files scope, including non-source files', async () => {
      const context = await createContext(
        {
          'docs/guide.md': 'Do NOT use TODO markers here.\nTodo: write docs',
          'src/a.ts': '// todo: not in scope',
        },
        [
          {
            id: 'no-todo-in-docs',
            type: 'forbiddenPattern',
            message: 'Docs must not contain TODO markers',
            pattern: String.raw`\btodo\b`,
            flags: 'i',
            files: ['docs/**/*.md'],
          },
        ],
      );

      const result = await aspect.run(context);

      expect(result.issues.map((issue) => [issue.filePath, issue.line])).toEqual([
        ['docs/guide.md', 1],
        ['docs/guide.md', 2],
      ]);
    });

    it('only inspects changed files in pull request mode', async () => {
      const context = await createContext(
        {
          'src/a.ts': "console.log('old');",
          'src/b.ts': "console.log('new');",
        },
        rules,
        { isPullRequestMode: true, changedFiles: ['src/b.ts'] },
      );

      const result = await aspect.run(context);

      expect(result.issues.map((issue) => issue.filePath)).toEqual(['src/b.ts']);
    });

    it('caps the issues listed per rule and summarises the rest', async () => {
      const content = Array.from({ length: 55 }, () => 'console.log(1);').join('\n');
      const context = await createContext({ 'src/noisy.ts': content }, rules);

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(51);
      expect(result.issues.at(-1)).toMatchObject({
        severity: 'info',
        message: '[no-console-log] 5 more violation(s) not listed',
      });
      expect(result.score).toBe(0);
    });
  });

  describe('requiredFile', () => {
    const rules: ReadonlyArray<CustomRule> = [
      {
        id: 'codeowners',
        type: 'requiredFile',
        message: 'A CODEOWNERS file is required',
        severity: 'low',
        path: '.github/CODEOWNERS',
      },
      {
        id: 'adr',
        type: 'requiredFile',
        message: 'Record at least one architecture decision',
        path: 'docs/adr/*.md',
      },
    ];

    it('reports missing files (bad fixture)', async () => {
      const context = await createContext({ 'src/a.ts': 'export const a = 1;' }, rules);

      const result = await aspect.run(context);

      expect(result.issues.map((issue) => issue.message)).toEqual([
        '[codeowners] A CODEOWNERS file is required',
        '[adr] Record at least one architecture decision',
      ]);
      expect(result.issues[0]?.severity).toBe('low');
      expect(result.score).toBe(93);
    });

    it('accepts an existing file and a glob with at least one match (clean fixture)', async () => {
      const context = await createContext(
        {
          '.github/CODEOWNERS': '* @team',
          'docs/adr/0001-use-typescript.md': '# Use TypeScript',
        },
        rules,
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(0);
    });
  });

  describe('maxFileLines', () => {
    const rules: ReadonlyArray<CustomRule> = [
      {
        id: 'small-components',
        type: 'maxFileLines',
        message: 'Components must stay below 3 lines',
        files: ['src/components/**/*.{ts,tsx}'],
        maxLines: 3,
      },
    ];

    it('reports files over the limit (bad fixture)', async () => {
      const context = await createContext(
        {
          'src/components/Big.tsx': 'line 1\nline 2\nline 3\nline 4\n',
          'src/utils/long.ts': 'a\nb\nc\nd\ne',
        },
        rules,
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]).toMatchObject({ filePath: 'src/components/Big.tsx' });
      expect(result.issues[0]?.details).toContain('4 lines (limit 3)');
    });

    it('accepts files at the limit, ignoring the trailing newline (clean fixture)', async () => {
      const context = await createContext(
        { 'src/components/Small.tsx': 'line 1\nline 2\nline 3\n' },
        rules,
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(0);
    });
  });

  it('reports a rule that cannot be checked as an execution failure without failing the others', async () => {
    const context = await createContext({ 'src/a.ts': "console.log('x');" }, [
      {
        id: 'imports',
        type: 'forbiddenImport',
        message: 'No lodash',
        imports: ['lodash'],
      },
      {
        id: 'no-console',
        type: 'forbiddenPattern',
        message: 'No console',
        pattern: 'console',
      },
    ]);
    const failingContext: AuditContext = {
      ...context,
      getProjectGraph: async () => {
        throw new Error('graph unavailable');
      },
    };

    const result = await aspect.run(failingContext);

    expect(result.issues[0]).toMatchObject({
      message: '[imports] Custom rule could not be checked',
      details: 'graph unavailable',
      isExecutionFailure: true,
    });
    expect(result.issues[1]?.message).toBe('[no-console] No console');
    expect(result.score).toBe(95);
    expect(result.summary).toBe('1 of 2 custom rule(s) violated; 1 of 2 could not be checked.');
    expect(result.details).toContain('- imports: could not be checked');
  });

  it('does not report a clean audit when a rule could not be checked', async () => {
    const context = await createContext({ 'src/a.ts': 'export const a = 1;' }, [
      { id: 'imports', type: 'forbiddenImport', message: 'No lodash', imports: ['lodash'] },
    ]);
    const failingContext: AuditContext = {
      ...context,
      getProjectGraph: async () => {
        throw new Error('graph unavailable');
      },
    };

    const result = await aspect.run(failingContext);

    expect(result.summary).toBe('1 of 1 could not be checked.');
  });

  it('opts out of result caching, because requiredFile looks beyond context.files', () => {
    expect(aspect.isResultCacheable).toBe(false);
  });

  describe('review regressions', () => {
    const consoleRule: CustomRule = {
      id: 'no-console',
      type: 'forbiddenPattern',
      message: 'No console',
      pattern: 'console',
    };

    it('reports a rule as not checked when a file in scope cannot be read', async () => {
      const permissionError = Object.assign(new Error('EACCES: permission denied'), {
        code: 'EACCES',
      });
      const context = await createContext({ 'src/a.ts': "console.log('x');" }, [consoleRule], {
        readFile: async () => {
          throw permissionError;
        },
      });

      const result = await aspect.run(context);

      expect(result.issues).toEqual([
        expect.objectContaining({
          message: '[no-console] Custom rule could not be checked',
          isExecutionFailure: true,
        }),
      ]);
      expect(result.summary).toBe('1 of 1 could not be checked.');
    });

    it('skips a changed file that the pull request deleted', async () => {
      const context = await createContext({ 'src/a.ts': 'export const a = 1;' }, [consoleRule], {
        isPullRequestMode: true,
        changedFiles: ['src/a.ts', 'src/deleted.ts'],
      });

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(0);
      expect(result.summary).toBe('All 1 custom rule(s) pass.');
    });

    it('resolves imports of unchanged files in pull request mode', async () => {
      const context = await createContext(
        {
          'src/features/cart.ts': "import { oldPrice } from '../legacy/pricing';",
          'src/legacy/pricing.ts': 'export const oldPrice = 1;',
        },
        [
          {
            id: 'no-legacy',
            type: 'forbiddenImport',
            message: 'No legacy imports',
            imports: ['src/legacy/**'],
          },
        ],
        { isPullRequestMode: true, changedFiles: ['src/features/cart.ts'] },
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.details).toContain('(src/legacy/pricing.ts)');
    });

    it('gives each forbidden import in a file its own fingerprint', async () => {
      const context = await createContext(
        { 'src/a.ts': "import moment from 'moment';\nimport _ from 'lodash';" },
        [
          {
            id: 'no-heavy-deps',
            type: 'forbiddenImport',
            message: 'No heavy dependencies',
            imports: ['moment', 'lodash'],
          },
        ],
      );

      const result = await aspect.run(context);

      const fingerprints = result.issues.map((issue) => computeIssueFingerprint(aspect.id, issue));
      expect(fingerprints).toHaveLength(2);
      expect(new Set(fingerprints).size).toBe(2);
      expect(result.issues.map((issue) => issue.snippet)).toEqual([
        "from 'moment'",
        "from 'lodash'",
      ]);
    });

    it('finds required files on disk even when context.files holds only staged files', async () => {
      const context = await createContext(
        { 'docs/adr/0001-record.md': '# ADR', 'src/a.ts': 'export const a = 1;' },
        [{ id: 'adr', type: 'requiredFile', message: 'ADR required', path: 'docs/adr/*.md' }],
        { contextFiles: ['src/a.ts'] },
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(0);
    });

    it('attributes a required file deleted by the pull request to the change', async () => {
      const diff = [
        'diff --git a/.github/CODEOWNERS b/.github/CODEOWNERS',
        'deleted file mode 100644',
        'index 1234567..0000000',
        '--- a/.github/CODEOWNERS',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-* @team',
      ].join('\n');
      const context = await createContext(
        { 'src/a.ts': 'export const a = 1;' },
        [
          {
            id: 'codeowners',
            type: 'requiredFile',
            message: 'CODEOWNERS required',
            path: '.github/CODEOWNERS',
          },
        ],
        { isPullRequestMode: true, changedFiles: ['src/a.ts'], diff },
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.isIntroducedByChange).toBe(true);
      expect(result.issues[0]?.details).toContain('Removed by this change: .github/CODEOWNERS');
    });

    it('leaves a required file that was already missing as a project-level finding', async () => {
      const context = await createContext(
        { 'src/a.ts': 'export const a = 1;' },
        [{ id: 'adr', type: 'requiredFile', message: 'ADR required', path: 'docs/adr/*.md' }],
        {
          isPullRequestMode: true,
          changedFiles: ['src/a.ts'],
          diff: 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-x\n+y',
        },
      );

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.isIntroducedByChange).toBeUndefined();
    });

    it('matches relative imports the graph cannot resolve, such as stylesheets', async () => {
      const context = await createContext(
        {
          'src/features/cart.ts': "import './cart.css';\nimport '../legacy/theme.scss';",
          'src/features/cart.css': '.cart {}',
          'src/legacy/theme.scss': '$x: 1;',
        },
        [
          {
            id: 'no-css-imports',
            type: 'forbiddenImport',
            message: 'No stylesheet imports',
            imports: ['**/*.css'],
          },
          {
            id: 'no-legacy',
            type: 'forbiddenImport',
            message: 'No legacy imports',
            imports: ['src/legacy/**'],
          },
        ],
      );

      const result = await aspect.run(context);

      expect(result.issues.map((issue) => [issue.message, issue.line])).toEqual([
        ['[no-css-imports] No stylesheet imports', 1],
        ['[no-legacy] No legacy imports', 2],
      ]);
      expect(result.issues[1]?.details).toContain('(src/legacy/theme.scss)');
    });

    it('builds the import graph once for all forbiddenImport rules', async () => {
      const context = await createContext({ 'src/a.ts': "import _ from 'lodash';" }, [
        { id: 'no-lodash', type: 'forbiddenImport', message: 'No lodash', imports: ['lodash'] },
        { id: 'no-moment', type: 'forbiddenImport', message: 'No moment', imports: ['moment'] },
        { id: 'no-legacy', type: 'forbiddenImport', message: 'No legacy', imports: ['src/x/**'] },
      ]);
      let graphBuildCount = 0;
      const countingContext: AuditContext = {
        ...context,
        getProjectGraph: async () => {
          graphBuildCount += 1;
          return context.getProjectGraph();
        },
      };

      const result = await aspect.run(countingContext);

      expect(graphBuildCount).toBe(1);
      expect(result.issues.map((issue) => issue.message)).toEqual(['[no-lodash] No lodash']);
    });

    it('does not accept a directory named like a required file', async () => {
      const context = await createContext({ '.github/CODEOWNERS/README.md': 'not a file' }, [
        {
          id: 'codeowners',
          type: 'requiredFile',
          message: 'CODEOWNERS required',
          path: '.github/CODEOWNERS',
        },
      ]);

      const result = await aspect.run(context);

      expect(result.issues.map((issue) => issue.message)).toEqual([
        '[codeowners] CODEOWNERS required',
      ]);
    });

    it('reports a required file that cannot be checked as an execution failure', async () => {
      const context = await createContext({ 'README.md': '# readme' }, [
        { id: 'loop', type: 'requiredFile', message: 'Loop required', path: 'loop' },
      ]);
      // A symlink pointing at itself makes stat fail with ELOOP — an error other than "missing".
      await fs.symlink('loop', path.join(context.projectRoot, 'loop'));

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toBe('[loop] Custom rule could not be checked');
      expect(result.issues[0]?.isExecutionFailure).toBe(true);
    });

    it('lists violations on changed lines first when the per-rule cap applies', async () => {
      const oldLines = Array.from({ length: 55 }, () => 'console.log(1);');
      const content = [...oldLines, "console.log('new');"].join('\n');
      const diff = [
        'diff --git a/src/noisy.ts b/src/noisy.ts',
        '--- a/src/noisy.ts',
        '+++ b/src/noisy.ts',
        '@@ -55,0 +56 @@',
        "+console.log('new');",
      ].join('\n');
      const context = await createContext({ 'src/noisy.ts': content }, [consoleRule], {
        isPullRequestMode: true,
        changedFiles: ['src/noisy.ts'],
        diff,
      });

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(51);
      expect(result.issues[0]).toMatchObject({ filePath: 'src/noisy.ts', line: 56 });
      expect(result.issues.at(-1)?.message).toBe('[no-console] 6 more violation(s) not listed');
    });

    it('does not treat the trailing newline as an extra blank line', async () => {
      const context = await createContext({ 'src/a.ts': 'export const a = 1;\n' }, [
        {
          id: 'no-blank-lines',
          type: 'forbiddenPattern',
          message: 'No blank lines',
          pattern: String.raw`^\s*$`,
        },
      ]);

      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(0);
    });
  });
});
