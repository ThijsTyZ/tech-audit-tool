import { describe, it, expect } from 'vitest';

import { AuthSecurityAspect } from './AuthSecurityAspect';
import { type AuditContext } from '../../types';

describe('AuthSecurityAspect', () => {
  const aspect = new AuthSecurityAspect();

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

  it('should return score 100 for clean files', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({
        dependencies: { express: '4.18.0', helmet: '7.0.0', 'express-rate-limit': '6.0.0' },
      }),
      'src/app.ts': 'const app = express();\napp.listen(3000);',
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect jwt.decode() usage', async () => {
    const context = mockContext(['src/auth.ts'], {
      'package.json': JSON.stringify({
        dependencies: { helmet: '7.0.0', 'express-rate-limit': '6.0.0' },
      }),
      'src/auth.ts': 'const payload = jwt.decode(token);',
    });
    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const jwtIssue = result.issues.find((item) => item.message.includes('jwt.decode'));
    expect(jwtIssue).toBeDefined();
    expect(jwtIssue?.severity).toBe('critical');
  });

  it('should detect CORS wildcard origin', async () => {
    const context = mockContext(['src/server.ts'], {
      'package.json': JSON.stringify({
        dependencies: { helmet: '7.0.0', 'express-rate-limit': '6.0.0' },
      }),
      'src/server.ts': "app.use(cors({ origin: '*' }));",
    });
    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.some((issue) => issue.message.includes('CORS wildcard'))).toBe(true);
  });

  it('should flag missing rate limiting', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: { express: '4.18.0', helmet: '7.0.0' } }),
      'src/app.ts': 'const app = express();',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('rate limiting'))).toBe(true);
  });

  it('should flag missing helmet', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({
        dependencies: { express: '4.18.0', 'express-rate-limit': '6.0.0' },
      }),
      'src/app.ts': 'const app = express();',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('helmet'))).toBe(true);
  });

  it('should detect CORS credentials with wildcard origin', async () => {
    const context = mockContext(['src/server.ts'], {
      'package.json': JSON.stringify({
        dependencies: { helmet: '7.0.0', 'express-rate-limit': '6.0.0' },
      }),
      'src/server.ts': [
        "import cors from 'cors';",
        'app.use(cors({',
        "  origin: '*',",
        '  credentials: true,',
        '}));',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('credentials and wildcard'))).toBe(
      true,
    );
  });
});
