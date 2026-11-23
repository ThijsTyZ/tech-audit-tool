import { describe, it, expect, vi } from 'vitest';

import { OnboardingReadinessAspect } from './OnboardingReadinessAspect';
import { type AiService } from '../../services/AiService';
import { type AuditContext } from '../../types';

interface ContextOptions {
  readonly files: ReadonlyArray<string>;
  readonly fileContentMap: Record<string, string>;
  readonly aiService?: AiService;
  readonly projectRoot?: string;
  readonly monorepoRoot?: string;
  readonly execCommandWithArgs?: (
    command: string,
    commandArguments: ReadonlyArray<string>,
  ) => Promise<string>;
}

function mockContext(options: ContextOptions): AuditContext {
  return {
    projectRoot: options.projectRoot ?? '/test',
    monorepoRoot: options.monorepoRoot,
    files: options.files,
    isPullRequestMode: false,
    aiService: options.aiService,
    readFile: async (path: string) => options.fileContentMap[path] ?? '',
    fileExists: async (path: string) => path in options.fileContentMap,
    getChangedFiles: async () => options.files,
    getDiff: async () => '',
    execCommandWithArgs:
      options.execCommandWithArgs ??
      (async (): Promise<string> => {
        throw new Error('git unavailable');
      }),
  } as unknown as AuditContext;
}

const authorPrefix = '\u0001';

/**
 * Builds `git log --name-only --pretty=format:%an` style output from a
 * list of [author, ...files] commits, newest first.
 */
function gitLog(commits: ReadonlyArray<readonly [string, ...Array<string>]>): string {
  return commits
    .map(([author, ...files]) => `${authorPrefix}${author}\n${files.join('\n')}\n`)
    .join('\n');
}

function gitExec(
  logOutput: string,
  totalCommits: number,
): (command: string, commandArguments: ReadonlyArray<string>) => Promise<string> {
  return async (_command, commandArguments) => {
    if (commandArguments.includes('rev-list')) return `${totalCommits.toString()}\n`;
    return logOutput;
  };
}

const lowCoverageSource = [
  '/**',
  ' * Loads a user by id.',
  ' */',
  'export function loadUser(id: string) {',
  '  return id;',
  '}',
  '',
  'export function loadOrder(id: string) {',
  '  return id;',
  '}',
  '',
  'export function loadProduct(id: string) {',
  '  return id;',
  '}',
  '',
  'export class UserService {',
  '  public getUser(id: string) {',
  '    return id;',
  '  }',
  '}',
].join('\n');

const fullyDocumentedSource = [
  '/**',
  ' * Loads a user by id.',
  ' */',
  'export function loadUser(id: string) {',
  '  return id;',
  '}',
  '',
  '/**',
  ' * Manages user records.',
  ' */',
  'export class UserService {',
  '  /**',
  '   * Fetches a user by id.',
  '   */',
  '  public getUser(id: string) {',
  '    return id;',
  '  }',
  '',
  '  private cacheUser(id: string) {',
  '    return id;',
  '  }',
  '}',
].join('\n');

describe('OnboardingReadinessAspect', () => {
  const aspect = new OnboardingReadinessAspect();

  it('should flag low JSDoc/TSDoc coverage of public functions and methods', async () => {
    const context = mockContext({
      files: ['src/users.ts'],
      fileContentMap: { 'src/users.ts': lowCoverageSource },
    });

    const result = await aspect.run(context);

    const coverageIssue = result.issues.find((issue) => issue.message.includes('JSDoc/TSDoc'));
    expect(coverageIssue).toBeDefined();
    expect(coverageIssue?.message).toContain('20%');
    expect(coverageIssue?.severity).toBe('high');
    expect(
      result.issues.some(
        (issue) => issue.message.includes('"loadOrder"') && issue.severity === 'info',
      ),
    ).toBe(true);
  });

  it('should not flag coverage when public functions/methods are fully documented', async () => {
    const context = mockContext({
      files: ['src/users.ts'],
      fileContentMap: { 'src/users.ts': fullyDocumentedSource },
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('JSDoc/TSDoc'))).toBe(false);
  });

  it('should not flag private methods for missing JSDoc', async () => {
    const context = mockContext({
      files: ['src/users.ts'],
      fileContentMap: { 'src/users.ts': fullyDocumentedSource },
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('cacheUser'))).toBe(false);
  });

  it('should detect exported arrow function exports, including via an export list', async () => {
    const source = [
      '/**',
      ' * Documented arrow export.',
      ' */',
      'export const DocumentedApp = () => 1;',
      '',
      'export const UndocumentedApp = () => 2;',
      '',
      'const ExportListedApp = () => 3;',
      'export { ExportListedApp };',
    ].join('\n');

    const context = mockContext({
      files: ['src/app.tsx'],
      fileContentMap: { 'src/app.tsx': source },
    });

    const result = await aspect.run(context);
    const coverageIssue = result.issues.find((issue) => issue.message.includes('JSDoc/TSDoc'));
    expect(coverageIssue).toBeDefined();
    expect(coverageIssue?.message).toContain('1/3');
    expect(
      result.issues.some(
        (issue) => issue.message.includes('"UndocumentedApp"') && issue.severity === 'info',
      ),
    ).toBe(true);
    expect(
      result.issues.some(
        (issue) => issue.message.includes('"ExportListedApp"') && issue.severity === 'info',
      ),
    ).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes('"DocumentedApp"'))).toBe(false);
  });

  it('should not flag ECMAScript private methods (#foo()) for missing JSDoc', async () => {
    const source = [
      '/**',
      ' * Manages user records.',
      ' */',
      'export class UserService {',
      '  /**',
      '   * Fetches a user by id.',
      '   */',
      '  public getUser(id: string) {',
      '    return id;',
      '  }',
      '',
      '  #cacheUser(id: string) {',
      '    return id;',
      '  }',
      '}',
    ].join('\n');

    const context = mockContext({
      files: ['src/users.ts'],
      fileContentMap: { 'src/users.ts': source },
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('JSDoc/TSDoc'))).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes('cacheUser'))).toBe(false);
  });

  it('should deterministically flag a missing README even without an AI service', async () => {
    const context = mockContext({
      files: ['src/users.ts', 'docs/adr/0001-use-postgres.md'],
      fileContentMap: {
        'src/users.ts': fullyDocumentedSource,
        'docs/adr/0001-use-postgres.md': '# 1. Use Postgres',
      },
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message === 'No README found')).toBe(true);
    expect(result.score).toBeLessThan(100);
  });

  it('should not use a malformed AI response (non-array gaps) as a genuine issue', async () => {
    const aiService = {
      generate: vi
        .fn()
        .mockResolvedValue(JSON.stringify({ score: 20, gaps: 'no setup instructions' })),
    } as unknown as AiService;

    const context = mockContext({
      files: ['src/users.ts', 'docs/adr/0001-use-postgres.md'],
      fileContentMap: {
        'docs/adr/0001-use-postgres.md': '# 1. Use Postgres',
        'README.md': '# Project',
      },
      aiService,
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.startsWith('AI:'))).toBe(false);
    // An unvalidatable response must not be reported as "AI review found no setup gaps".
    expect(result.details).not.toContain('AI review found no setup gaps');
    expect(result.details).toContain('deeper AI setup review not available');
  });

  it('should reject an AI response with a non-numeric score and report the AI check as failed', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const aiService = {
      generate: vi.fn().mockResolvedValue(
        JSON.stringify({
          score: 'very bad',
          gaps: ['No setup instructions'],
        }),
      ),
    } as unknown as AiService;

    const context = mockContext({
      files: ['src/users.ts', 'docs/adr/0001-use-postgres.md'],
      fileContentMap: {
        'docs/adr/0001-use-postgres.md': '# 1. Use Postgres',
        'README.md': '# Project',
      },
      aiService,
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.startsWith('AI:'))).toBe(false);
    expect(result.aiCoverage).toEqual({
      analysedChunkCount: 0,
      totalChunkCount: 1,
      isTruncated: false,
      invalidItemCount: 0,
    });
    warnSpy.mockRestore();
  });

  it('should flag a missing Architecture Decision Record directory', async () => {
    const context = mockContext({ files: ['src/users.ts'], fileContentMap: {} });

    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('Architecture Decision Records')),
    ).toBe(true);
  });

  it('should not flag ADRs when an adr directory with markdown files exists', async () => {
    const context = mockContext({
      files: ['src/users.ts', 'docs/adr/0001-use-postgres.md'],
      fileContentMap: { 'docs/adr/0001-use-postgres.md': '# 1. Use Postgres' },
    });

    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('Architecture Decision Records')),
    ).toBe(false);
  });

  it('should skip the AI check gracefully when no AI service is configured', async () => {
    const context = mockContext({
      files: ['src/users.ts', 'docs/adr/0001-use-postgres.md'],
      fileContentMap: {
        'docs/adr/0001-use-postgres.md': '# 1. Use Postgres',
        'README.md': '# Project',
      },
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.startsWith('AI:'))).toBe(false);
    expect(result.details).toContain('AI setup judgement skipped');
  });

  it('should report AI-identified onboarding gaps', async () => {
    const aiService = {
      generate: vi.fn().mockResolvedValue(
        JSON.stringify({
          score: 30,
          gaps: ['No Node.js version specified', 'No instructions for running tests'],
        }),
      ),
    } as unknown as AiService;

    const context = mockContext({
      files: ['src/users.ts', 'docs/adr/0001-use-postgres.md'],
      fileContentMap: {
        'docs/adr/0001-use-postgres.md': '# 1. Use Postgres',
        'README.md': '# Project\n\nRun `npm start`.',
      },
      aiService,
    });

    const result = await aspect.run(context);
    const aiIssue = result.issues.find((issue) => issue.message.startsWith('AI:'));
    expect(aiIssue).toBeDefined();
    expect(aiIssue?.severity).toBe('high');
    expect(aiIssue?.message).toContain('No Node.js version specified');
  });

  it('should not report an AI issue when the AI judges the docs sufficient', async () => {
    const aiService = {
      generate: vi.fn().mockResolvedValue(JSON.stringify({ score: 95, gaps: [] })),
    } as unknown as AiService;

    const context = mockContext({
      files: ['src/users.ts', 'docs/adr/0001-use-postgres.md'],
      fileContentMap: {
        'docs/adr/0001-use-postgres.md': '# 1. Use Postgres',
        'README.md':
          '# Project\n\n## Prerequisites\nNode 20+.\n\n## Setup\n`npm install && npm start`.',
      },
      aiService,
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.startsWith('AI:'))).toBe(false);
  });

  it('should degrade gracefully when the AI service throws', async () => {
    const aiService = {
      generate: vi.fn().mockRejectedValue(new Error('AI unavailable')),
    } as unknown as AiService;

    const context = mockContext({
      files: ['src/users.ts', 'docs/adr/0001-use-postgres.md'],
      fileContentMap: {
        'docs/adr/0001-use-postgres.md': '# 1. Use Postgres',
        'README.md': '# Project',
      },
      aiService,
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.startsWith('AI:'))).toBe(false);
  });

  it('should return score 100 and no issues for a fully onboarding-ready project', async () => {
    const aiService = {
      generate: vi.fn().mockResolvedValue(JSON.stringify({ score: 100, gaps: [] })),
    } as unknown as AiService;

    const context = mockContext({
      files: ['src/users.ts', 'docs/adr/0001-use-postgres.md'],
      fileContentMap: {
        'src/users.ts': fullyDocumentedSource,
        'docs/adr/0001-use-postgres.md': '# 1. Use Postgres',
        'README.md':
          '# Project\n\n## Prerequisites\nNode 20+.\n\n## Setup\n`npm install && npm start`.',
      },
      aiService,
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should render the contributing factors table in the details', async () => {
    const context = mockContext({
      files: ['src/users.ts', 'docs/adr/0001-use-postgres.md'],
      fileContentMap: {
        'src/users.ts': fullyDocumentedSource,
        'docs/adr/0001-use-postgres.md': '# 1. Use Postgres',
        'README.md': '# Project',
      },
    });

    const result = await aspect.run(context);
    expect(result.details).toContain('| Factor | Rating | Notes |');
    expect(result.details).toContain('Knowledge distribution (bus factor)');
    expect(result.summary).toContain('contributing factor(s)');
  });

  describe('bus factor', () => {
    const filesFromCommits = (
      commits: ReadonlyArray<readonly [string, ...Array<string>]>,
    ): ReadonlyArray<string> => [
      ...new Set(commits.flatMap(([, ...files]) => files.filter((file) => file.endsWith('.ts')))),
    ];

    const runWithHistory = async (
      commits: ReadonlyArray<readonly [string, ...Array<string>]>,
      extraFiles: ReadonlyArray<string> = ['README.md', 'docs/adr/0001.md'],
    ): ReturnType<OnboardingReadinessAspect['run']> => {
      const log = gitLog(commits);
      const context = mockContext({
        files: [...filesFromCommits(commits), ...extraFiles],
        fileContentMap: { 'README.md': '# Project', 'docs/adr/0001.md': '# ADR' },
        execCommandWithArgs: gitExec(log, commits.length),
      });
      return aspect.run(context);
    };

    it('should flag a bus factor of 1 when a single contributor dominates history', async () => {
      const result = await runWithHistory([
        ['Alice', 'src/core/a.ts', 'src/core/b.ts'],
        ['Alice', 'src/core/a.ts'],
        ['Alice', 'src/api/x.ts'],
        ['Alice', 'src/api/y.ts'],
        ['Alice', 'src/core/c.ts'],
        ['Alice', 'src/ui/z.ts'],
        ['Bob', 'src/core/a.ts'],
      ]);

      const busFactorIssue = result.issues.find((issue) =>
        issue.message.includes('Bus factor of 1'),
      );
      expect(busFactorIssue).toBeDefined();
      expect(busFactorIssue?.severity).toBe('medium');
      expect(result.score).toBeLessThan(100);
      expect(result.details).toContain('Bus factor 1');
    });

    it('should not flag bus factor for a healthy, well-distributed history', async () => {
      const result = await runWithHistory([
        ['Alice', 'src/core/a.ts'],
        ['Bob', 'src/core/b.ts'],
        ['Carol', 'src/api/x.ts'],
        ['Dave', 'src/ui/z.ts'],
        ['Erin', 'src/core/e.ts'],
        ['Alice', 'src/api/z.ts'],
        ['Bob', 'src/api/y.ts'],
        ['Carol', 'src/core/c.ts'],
        ['Dave', 'src/core/d.ts'],
        ['Erin', 'src/ui/w.ts'],
      ]);

      expect(result.issues.some((issue) => issue.message.includes('Bus factor'))).toBe(false);
      expect(result.details).toContain('Bus factor 3');
    });

    it('should flag an area owned by a single contributor even when the project is healthy overall', async () => {
      const result = await runWithHistory([
        ['Alice', 'src/payments/a.ts'],
        ['Alice', 'src/payments/b.ts'],
        ['Alice', 'src/payments/c.ts'],
        ['Alice', 'src/payments/d.ts'],
        ['Alice', 'src/payments/e.ts'],
        ['Bob', 'src/core/a.ts'],
        ['Bob', 'src/core/b.ts'],
        ['Bob', 'src/core/c.ts'],
        ['Bob', 'src/core/d.ts'],
        ['Carol', 'src/core/e.ts'],
        ['Carol', 'src/ui/a.ts'],
        ['Carol', 'src/ui/b.ts'],
        ['Carol', 'src/ui/c.ts'],
        ['Dave', 'src/api/a.ts'],
        ['Dave', 'src/api/b.ts'],
        ['Dave', 'src/api/c.ts'],
        ['Dave', 'src/api/d.ts'],
        ['Erin', 'src/api/e.ts'],
        ['Erin', 'src/api/f.ts'],
        ['Erin', 'src/core/f.ts'],
      ]);

      const areaIssue = result.issues.find((issue) =>
        issue.message.includes('Knowledge concentration in `src/payments`'),
      );
      expect(areaIssue).toBeDefined();
      expect(areaIssue?.severity).toBe('info');
      expect(result.issues.some((issue) => issue.message.includes('Bus factor of'))).toBe(false);
    });

    it('should ignore bot committers when measuring the bus factor', async () => {
      const result = await runWithHistory([
        ['Alice', 'src/core/a.ts'],
        ['Alice', 'src/core/b.ts'],
        ['Alice', 'src/core/c.ts'],
        ['renovate[bot]', 'src/core/a.ts'],
        ['github-actions[bot]', 'src/core/b.ts'],
      ]);

      expect(result.issues.some((issue) => issue.message.includes('Only one contributor'))).toBe(
        true,
      );
      expect(result.issues.some((issue) => issue.message.includes('Bus factor of 1'))).toBe(false);
    });

    it('should mark knowledge distribution as not assessed outside a git repository', async () => {
      const context = mockContext({
        files: ['src/users.ts', 'docs/adr/0001.md', 'README.md'],
        fileContentMap: { 'README.md': '# Project', 'docs/adr/0001.md': '# ADR' },
      });

      const result = await aspect.run(context);
      expect(result.details).toContain('Git history unavailable');
      expect(result.issues.some((issue) => issue.message.includes('Bus factor'))).toBe(false);
    });

    it('should re-root repo-relative git paths against the project in a monorepo', async () => {
      const commits: ReadonlyArray<readonly [string, ...Array<string>]> = [
        ['Alice', 'packages/app/src/core/a.ts'],
        ['Alice', 'packages/app/src/core/b.ts'],
        ['Alice', 'packages/app/src/api/x.ts'],
        ['Alice', 'packages/app/src/api/y.ts'],
        ['Bob', 'packages/app/src/core/a.ts'],
        // A commit touching only another workspace package must be ignored.
        ['Carol', 'packages/other/src/z.ts'],
      ];
      const context = mockContext({
        projectRoot: '/repo/packages/app',
        monorepoRoot: '/repo',
        files: ['src/core/a.ts', 'src/core/b.ts', 'src/api/x.ts', 'src/api/y.ts', 'README.md'],
        fileContentMap: { 'README.md': '# Project' },
        execCommandWithArgs: gitExec(gitLog(commits), commits.length),
      });

      const result = await aspect.run(context);
      // `git log` emits `packages/app/src/core/a.ts`; the aspect must strip the
      // workspace prefix and still match `src/core/a.ts`, so the bus factor is
      // measured rather than reported as "not assessed".
      expect(result.details).not.toContain('Git history unavailable');
      expect(result.issues.some((issue) => issue.message.includes('Bus factor of 1'))).toBe(true);
    });
  });

  describe('test runnability', () => {
    it('should flag test files that have no runnable test script', async () => {
      const context = mockContext({
        files: ['src/users.ts', 'src/users.test.ts', 'package.json', 'docs/adr/0001.md'],
        fileContentMap: {
          'package.json': JSON.stringify({ scripts: { build: 'tsc' } }),
          'README.md': '# Project',
          'docs/adr/0001.md': '# ADR',
        },
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((candidate) =>
        candidate.message.includes('no runnable `test` script'),
      );
      expect(issue).toBeDefined();
      expect(issue?.severity).toBe('low');
    });

    it('should not flag test runnability when a real test script is defined', async () => {
      const context = mockContext({
        files: ['src/users.ts', 'src/users.test.ts', 'package.json', 'docs/adr/0001.md'],
        fileContentMap: {
          'package.json': JSON.stringify({ scripts: { test: 'vitest run' } }),
          'README.md': '# Project',
          'docs/adr/0001.md': '# ADR',
        },
      });

      const result = await aspect.run(context);
      expect(result.issues.some((candidate) => candidate.message.includes('`test` script'))).toBe(
        false,
      );
      expect(result.details).toContain('A runnable `test` script is defined');
    });
  });
});
