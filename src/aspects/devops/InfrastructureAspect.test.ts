import { describe, it, expect } from 'vitest';

import { InfrastructureAspect } from './InfrastructureAspect';
import { type AuditContext } from '../../types';

describe('InfrastructureAspect', () => {
  const aspect = new InfrastructureAspect();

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

  it('should detect missing .env.example', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': '',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('.env.example'))).toBe(true);
  });

  it('should not flag .env.example when present', async () => {
    const context = mockContext(['src/app.ts', '.env.example'], {
      'src/app.ts': '',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('.env.example'))).toBe(false);
  });

  it('should detect Dockerfile without multi-stage build', async () => {
    const context = mockContext(['Dockerfile', '.env.example'], {
      Dockerfile: 'FROM node:18\nCOPY . .\nRUN npm install\nCMD ["node", "dist/index.js"]',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('multi-stage'))).toBe(true);
  });

  it('leaves the runtime user to the container-iac-quality aspect', async () => {
    const context = mockContext(['Dockerfile', '.env.example'], {
      Dockerfile: 'FROM node:18\nCOPY . .\nCMD ["node", "dist/index.js"]',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('root user'))).toBe(false);
  });

  it('should not flag Dockerfile with multi-stage and non-root user', async () => {
    const context = mockContext(['Dockerfile', '.env.example'], {
      Dockerfile: [
        'FROM node:18 AS builder',
        'COPY . .',
        'RUN npm run build',
        'FROM node:18-slim',
        'USER node',
        'COPY --from=builder /app/dist ./dist',
        'CMD ["node", "dist/index.js"]',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('multi-stage'))).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes('root user'))).toBe(false);
  });

  it('should flag missing health check for server apps', async () => {
    const context = mockContext(['src/app.ts', '.env.example'], {
      'package.json': JSON.stringify({
        dependencies: { express: '4.18.0', '@sentry/node': '7.0.0' },
      }),
      'src/app.ts': "app.get('/api/users', listUsers);",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('health check'))).toBe(true);
  });

  it('should not flag health check when present', async () => {
    const context = mockContext(['src/app.ts', '.env.example'], {
      'package.json': JSON.stringify({
        dependencies: { express: '4.18.0', '@sentry/node': '7.0.0' },
      }),
      'src/app.ts': "app.get('/health', (req, res) => res.send('ok'));",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('health check'))).toBe(false);
  });
});
