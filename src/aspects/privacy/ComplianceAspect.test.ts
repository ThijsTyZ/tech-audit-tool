import { describe, it, expect } from 'vitest';

import { ComplianceAspect } from './ComplianceAspect';
import { type AuditContext } from '../../types';

describe('ComplianceAspect', () => {
  const aspect = new ComplianceAspect();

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

  it('should detect missing privacy policy', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: {} }),
      'src/app.ts': '',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('privacy policy'))).toBe(true);
  });

  it('should not flag privacy policy when present', async () => {
    const context = mockContext(['src/app.ts', 'PRIVACY.md'], {
      'package.json': JSON.stringify({ dependencies: {} }),
      'src/app.ts': '',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('privacy policy'))).toBe(false);
  });

  it('should flag tracking without cookie consent', async () => {
    const context = mockContext(['src/app.ts', 'PRIVACY.md'], {
      'package.json': JSON.stringify({ dependencies: { 'react-ga4': '2.0.0' } }),
      'src/app.ts': '',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('cookie consent'))).toBe(true);
  });

  it('should not flag tracking when cookie consent library is present', async () => {
    const context = mockContext(['src/app.ts', 'PRIVACY.md'], {
      'package.json': JSON.stringify({
        dependencies: { 'react-ga4': '2.0.0', 'react-cookie-consent': '9.0.0' },
      }),
      'src/app.ts': '',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('without cookie consent'))).toBe(
      false,
    );
  });

  it('should detect missing audit logging', async () => {
    const context = mockContext(['src/app.ts', 'PRIVACY.md'], {
      'package.json': JSON.stringify({ dependencies: {} }),
      'src/app.ts': '',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('audit logging'))).toBe(true);
  });
});
