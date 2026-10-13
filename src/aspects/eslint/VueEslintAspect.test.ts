import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { VueEslintAspect } from './VueEslintAspect';
import { type AuditContext } from '../../types';
import * as dockerUtilities from '../../utils/docker';

vi.mock('../../utils/docker', () => ({
  ensureDockerImage: vi.fn(),
  runDockerContainer: vi.fn(),
}));

describe('VueEslintAspect', () => {
  const aspect = new VueEslintAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
    overrides: Partial<AuditContext> = {},
  ): AuditContext =>
    ({
      projectRoot: '/nonexistent-vue-project',
      files,
      readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string) => filePath in fileContentMap,
      getChangedFiles: async () => [],
      ...overrides,
    }) as unknown as AuditContext;

  const eslintOutput = (
    messages: Array<{ ruleId: string | null; severity: number; message: string }>,
  ): string =>
    JSON.stringify([
      {
        filePath: '/project/src/App.vue',
        messages: messages.map((message) => ({ ...message, line: 7, column: 1 })),
        errorCount: 0,
        warningCount: 0,
      },
    ]);

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('skips the analysis when the project uses no Vue', async () => {
    const context = mockContext(['src/index.tsx'], {
      'package.json': JSON.stringify({ dependencies: { react: '^19.0.0' } }),
    });

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.summary).toContain('Vue not found');
    expect(dockerUtilities.runDockerContainer).not.toHaveBeenCalled();
  });

  it('detects Vue from a vue dependency in package.json', async () => {
    const context = mockContext(['src/main.ts'], {
      'package.json': JSON.stringify({ dependencies: { vue: '^3.5.0' } }),
    });
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue('[]');

    const result = await aspect.run(context);

    expect(dockerUtilities.runDockerContainer).toHaveBeenCalledOnce();
    expect(result.score).toBe(100);
    expect(result.summary).toBe('No Vue ESLint issues found.');
  });

  it('reports vue/ findings and ignores rules from other plugins', async () => {
    const context = mockContext(['src/App.vue']);
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      eslintOutput([
        { ruleId: 'vue/no-mutating-props', severity: 2, message: 'Unexpected prop mutation' },
        { ruleId: 'vue/require-v-for-key', severity: 1, message: 'Missing :key' },
        { ruleId: 'no-unused-vars', severity: 2, message: 'Unused variable' },
      ]),
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]).toMatchObject({
      severity: 'medium',
      message: '[Vue] Unexpected prop mutation',
      filePath: 'src/App.vue',
      line: 7,
    });
    expect(result.issues[1]?.severity).toBe('low');
    expect(result.score).toBe(96);
  });

  it('returns a failed result when the ESLint output cannot be parsed', async () => {
    const context = mockContext(['src/App.vue']);
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue('not json');

    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.summary).toBe('Error: Vue ESLint analysis failed.');
  });

  it('drops issues in unchanged files in pull request mode', async () => {
    const context = mockContext(
      ['src/App.vue'],
      {},
      {
        isPullRequestMode: true,
        getChangedFiles: async () => ['/nonexistent-vue-project/src/Other.vue'],
      },
    );
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      eslintOutput([{ ruleId: 'vue/no-v-html', severity: 2, message: 'Avoid v-html' }]),
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });
});
