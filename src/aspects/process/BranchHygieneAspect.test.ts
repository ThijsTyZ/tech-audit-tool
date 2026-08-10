import { describe, it, expect } from 'vitest';

import { BranchHygieneAspect } from './BranchHygieneAspect';
import { type AuditContext } from '../../types';

interface FileDiffFixture {
  readonly path: string;
  readonly added: number;
  readonly deleted: number;
  readonly status?: 'added' | 'deleted' | 'renamed' | 'modified';
  readonly previousPath?: string;
}

function buildDiff(files: ReadonlyArray<FileDiffFixture>): string {
  return files
    .map((file) => {
      const lines: Array<string> = [
        `diff --git a/${file.previousPath ?? file.path} b/${file.path}`,
      ];
      if (file.status === 'added') lines.push('new file mode 100644');
      if (file.status === 'deleted') lines.push('deleted file mode 100644');
      if (file.status === 'renamed') {
        lines.push(
          'similarity index 90%',
          `rename from ${file.previousPath ?? ''}`,
          `rename to ${file.path}`,
        );
      }
      lines.push(
        `--- a/${file.previousPath ?? file.path}`,
        `+++ b/${file.path}`,
        '@@ -1,10 +1,10 @@',
      );
      for (let index = 0; index < file.deleted; index++)
        lines.push(`-old line ${index.toString()}`);
      for (let index = 0; index < file.added; index++) lines.push(`+new line ${index.toString()}`);
      return lines.join('\n');
    })
    .join('\n');
}

interface ContextOptions {
  readonly files: ReadonlyArray<FileDiffFixture>;
  readonly commits?: ReadonlyArray<string>;
  readonly title?: string;
  readonly description?: string;
  readonly isPullRequestMode?: boolean;
}

function mockContext(options: ContextOptions): AuditContext {
  return {
    projectRoot: '/test',
    files: options.files.map((file) => `/test/${file.path}`),
    isPullRequestMode: options.isPullRequestMode ?? true,
    pullRequestTitle: options.title ?? 'feat: add widget',
    pullRequestDescription: options.description ?? 'Closes #42',
    config: {},
    getChangedFiles: async () => options.files.map((file) => `/test/${file.path}`),
    getDiff: async () => buildDiff(options.files),
    getPullRequestCommits: async () => options.commits ?? ['feat: add widget'],
    readFile: async () => '',
    fileExists: async () => false,
  } as unknown as AuditContext;
}

describe('BranchHygieneAspect', () => {
  const aspect = new BranchHygieneAspect();

  it('should score 100 for a focused, linked PR', async () => {
    const context = mockContext({
      files: [
        { path: 'src/widgets/Widget.ts', added: 60, deleted: 4, status: 'added' },
        { path: 'src/widgets/Widget.test.ts', added: 40, deleted: 0, status: 'added' },
      ],
    });
    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
    expect(result.score).toBe(100);
  });

  it('should skip outside PR mode', async () => {
    const context = mockContext({ files: [], isPullRequestMode: false });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.details).toContain('not in PR mode');
  });

  it('should skip a dependency-only PR', async () => {
    const context = mockContext({
      files: [
        { path: 'package.json', added: 2, deleted: 2 },
        { path: 'package-lock.json', added: 400, deleted: 380 },
      ],
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Dependency-only');
  });

  it('should flag a PR spanning many unrelated domains', async () => {
    const context = mockContext({
      files: [
        { path: 'src/auth/login.ts', added: 40, deleted: 10 },
        { path: 'src/billing/invoice.ts', added: 35, deleted: 5 },
        { path: 'src/reporting/export.ts', added: 30, deleted: 8 },
        { path: 'src/search/index.ts', added: 45, deleted: 12 },
        { path: 'src/notifications/email.ts', added: 38, deleted: 6 },
      ],
    });
    const result = await aspect.run(context);
    const spread = result.issues.find((issue) => issue.message.includes('unrelated domains'));
    expect(spread).toBeDefined();
    expect(spread?.message).toContain('5 unrelated domains');
    expect(result.score).toBeLessThan(100);
  });

  it('should rate a very wide spread as high severity', async () => {
    const domains = ['auth', 'billing', 'reporting', 'search', 'notifications', 'admin', 'jobs'];
    const context = mockContext({
      files: domains.map((domain) => ({
        path: `src/${domain}/index.ts`,
        added: 30,
        deleted: 5,
      })),
    });
    const result = await aspect.run(context);
    const spread = result.issues.find((issue) => issue.message.includes('unrelated domains'));
    expect(spread?.severity).toBe('high');
  });

  it('should not count incidental one-line touches as separate domains', async () => {
    const context = mockContext({
      files: [
        { path: 'src/widgets/Widget.ts', added: 200, deleted: 20 },
        { path: 'src/auth/login.ts', added: 1, deleted: 0 },
        { path: 'src/billing/invoice.ts', added: 1, deleted: 0 },
        { path: 'src/search/index.ts', added: 1, deleted: 0 },
        { path: 'src/admin/panel.ts', added: 1, deleted: 0 },
      ],
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('unrelated domains'))).toBe(false);
  });

  it('should treat each workspace package as one domain in a monorepo', async () => {
    const context = mockContext({
      files: [
        { path: 'packages/ui/src/button/Button.ts', added: 40, deleted: 5 },
        { path: 'packages/ui/src/modal/Modal.ts', added: 35, deleted: 4 },
        { path: 'packages/ui/src/form/Form.ts', added: 30, deleted: 3 },
        { path: 'packages/ui/src/table/Table.ts', added: 25, deleted: 2 },
      ],
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('unrelated domains'))).toBe(false);
    expect(result.details).toContain('packages/ui');
  });

  it('should flag a PR mixing new files with restructuring', async () => {
    const context = mockContext({
      files: [
        { path: 'src/widgets/NewWidget.ts', added: 80, deleted: 0, status: 'added' },
        {
          path: 'src/widgets/Renamed.ts',
          added: 0,
          deleted: 0,
          status: 'renamed',
          previousPath: 'src/widgets/Old.ts',
        },
        { path: 'src/widgets/Legacy.ts', added: 0, deleted: 60, status: 'deleted' },
      ],
    });
    const result = await aspect.run(context);
    const mixed = result.issues.find((issue) => issue.message.includes('mixes new functionality'));
    expect(mixed).toBeDefined();
    expect(mixed?.message).toContain('NewWidget.ts');
  });

  it('should flag a mix signalled by feature and refactor commits', async () => {
    const context = mockContext({
      files: [{ path: 'src/widgets/Widget.ts', added: 40, deleted: 10 }],
      commits: ['feat: add widget', 'refactor: extract helper'],
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('mixes new functionality'))).toBe(
      true,
    );
  });

  it('should not flag a pure refactor as mixed', async () => {
    const context = mockContext({
      files: [
        {
          path: 'src/widgets/Renamed.ts',
          added: 0,
          deleted: 0,
          status: 'renamed',
          previousPath: 'src/widgets/Old.ts',
        },
        { path: 'src/widgets/Legacy.ts', added: 0, deleted: 60, status: 'deleted' },
      ],
      commits: ['refactor: move widgets'],
      title: 'refactor: move widgets',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('mixes new functionality'))).toBe(
      false,
    );
  });

  it('should flag a PR without a linked issue', async () => {
    const context = mockContext({
      files: [{ path: 'src/widgets/Widget.ts', added: 30, deleted: 2 }],
      title: 'feat: add widget',
      description: 'Adds a widget.',
      commits: ['feat: add widget'],
    });
    const result = await aspect.run(context);
    const link = result.issues.find((issue) => issue.message.includes('no linked issue'));
    expect(link).toBeDefined();
    expect(link?.severity).toBe('low');
  });

  it('should accept a Jira key as a tracking reference', async () => {
    const context = mockContext({
      files: [{ path: 'src/widgets/Widget.ts', added: 30, deleted: 2 }],
      title: 'PROJ-1234 add widget',
      description: 'Adds a widget.',
      commits: ['PROJ-1234 add widget'],
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('no linked issue'))).toBe(false);
  });

  it('should accept a reference that only appears in a commit message', async () => {
    const context = mockContext({
      files: [{ path: 'src/widgets/Widget.ts', added: 30, deleted: 2 }],
      title: 'add widget',
      description: '',
      commits: ['feat: add widget (#42)'],
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('no linked issue'))).toBe(false);
  });

  it('should not demand a linked issue when no PR metadata is available', async () => {
    const context = mockContext({
      files: [{ path: 'src/widgets/Widget.ts', added: 30, deleted: 2 }],
      title: '',
      description: '',
      commits: [],
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('no linked issue'))).toBe(false);
  });

  it('should report no changed files when the diff is empty', async () => {
    const context = mockContext({ files: [] });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('No changed files');
  });
});
