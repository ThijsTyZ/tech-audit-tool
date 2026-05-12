import { describe, it, expect } from 'vitest';

import { InputValidationAspect } from './InputValidationAspect';
import { type AuditContext } from '../../types';

describe('InputValidationAspect', () => {
  const aspect = new InputValidationAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  it('should return score 100 for clean project with validation library', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: { express: '4.18.0', zod: '3.0.0' } }),
      'src/app.ts': 'const schema = z.object({ name: z.string() });',
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
  });

  it('should detect req.body dot access', async () => {
    const context = mockContext(['src/route.ts'], {
      'package.json': JSON.stringify({ dependencies: { express: '4.18.0', zod: '3.0.0' } }),
      'src/route.ts': 'const email = req.body.email;',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('req.body'))).toBe(true);
  });

  it('should detect req.query bracket access', async () => {
    const context = mockContext(['src/route.ts'], {
      'package.json': JSON.stringify({ dependencies: { express: '4.18.0', zod: '3.0.0' } }),
      'src/route.ts': "const page = req.query['page'];",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('req.query'))).toBe(true);
  });

  it('should flag missing validation library for server apps', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: { express: '4.18.0' } }),
      'src/app.ts': 'const app = express();',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('validation library'))).toBe(true);
  });

  it('should not flag non-server projects for missing validation', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: { react: '18.0.0' } }),
      'src/app.ts': 'export const App = () => <div>Hello</div>;',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('validation library'))).toBe(false);
  });
});
