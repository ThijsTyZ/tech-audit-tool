import { describe, it, expect } from 'vitest';

import { PipelineAspect } from './PipelineAspect';
import { type AuditContext } from '../../types';

describe('PipelineAspect', () => {
  const aspect = new PipelineAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: (path: string) => {
        // Simple check: if exact match OR if it's a directory component of a file
        if (fileContentMap[path] !== undefined || files.includes(path)) return true;
        // Check if it's a directory containing files
        return files.some((f) => f.startsWith(`${path}/`));
      },
    }) as unknown as AuditContext;

  it('should detect GitHub Actions', async () => {
    // Ensure files list includes the file so directory check passes
    const context = mockContext(['.github/workflows/ci.yml'], {
      '.github/workflows/ci.yml':
        'on: pull_request\njobs:\n  ci:\n    steps:\n      - run: npm run lint\n      - run: npm test\n      - run: npm run build',
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('GitHub Actions');
  });

  it('should not take the ubuntu-latest runner label for a test step', async () => {
    const context = mockContext(['.github/workflows/ci.yml'], {
      '.github/workflows/ci.yml':
        'on: pull_request\njobs:\n  build:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm run lint\n      - run: npm run build',
    });

    const result = await aspect.run(context);

    expect(result.issues.map((issue) => issue.message)).toContain(
      'No test step detected in CI pipeline',
    );
  });

  it.each(['npm test', 'npm run test:unit', 'npx vitest run', 'yarn e2e-tests'])(
    'should recognise "%s" as a test step',
    async (command) => {
      const context = mockContext(['.github/workflows/ci.yml'], {
        '.github/workflows/ci.yml': `on: pull_request\njobs:\n  ci:\n    steps:\n      - run: npm run lint\n      - run: ${command}\n      - run: npm run build`,
      });

      const result = await aspect.run(context);

      expect(result.issues).toEqual([]);
    },
  );

  it('should return 0 score if no pipeline found', async () => {
    const context = mockContext([]);
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toBe('No CI/CD pipeline found');
  });
});
