import { describe, it, expect, vi } from 'vitest';

import { OnboardingReadinessAspect } from './OnboardingReadinessAspect';
import { type AiService } from '../../services/AiService';
import { type AuditContext } from '../../types';

interface ContextOptions {
  readonly files: ReadonlyArray<string>;
  readonly fileContentMap: Record<string, string>;
  readonly aiService?: AiService;
}

function mockContext(options: ContextOptions): AuditContext {
  return {
    projectRoot: '/test',
    files: options.files,
    isPullRequestMode: false,
    aiService: options.aiService,
    readFile: async (path: string) => options.fileContentMap[path] ?? '',
    fileExists: async (path: string) => path in options.fileContentMap,
    getChangedFiles: async () => options.files,
    getDiff: async () => '',
  } as unknown as AuditContext;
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
  });

  it('should default to medium severity when the AI returns a non-numeric score', async () => {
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
    const aiIssue = result.issues.find((issue) => issue.message.startsWith('AI:'));
    expect(aiIssue).toBeDefined();
    expect(aiIssue?.severity).toBe('medium');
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
});
