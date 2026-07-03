import { describe, expect, it } from 'vitest';

import { ErrorMonitoringAspect } from './ErrorMonitoringAspect';
import { type AuditContext } from '../../types';

describe('ErrorMonitoringAspect', () => {
  const aspect = new ErrorMonitoringAspect();

  const mockContext = (fileContentMap: Record<string, string>): AuditContext =>
    ({
      projectRoot: '/test',
      files: Object.keys(fileContentMap),
      isPullRequestMode: false,
      readFile: async (filePath: string): Promise<string> => {
        const content = fileContentMap[filePath];
        if (content === undefined) throw new Error(`File not found: ${filePath}`);
        return content;
      },
      fileExists: async (filePath: string): Promise<boolean> =>
        fileContentMap[filePath] !== undefined,
    }) as unknown as AuditContext;

  const packageJson = (
    dependencies: Record<string, string>,
    devDependencies: Record<string, string> = {},
  ): string => JSON.stringify({ dependencies, devDependencies });

  it('should flag a project without any monitoring SDK', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0' }),
      'src/index.ts': 'export const value = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(25);
    expect(result.issues[0]?.severity).toBe('high');
    expect(result.issues[0]?.message).toBe('No error monitoring configured');
  });

  it('should flag an installed SDK without initialization', async () => {
    const context = mockContext({
      'package.json': packageJson({ '@sentry/node': '^8.0.0' }),
      'src/index.ts': 'export const value = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(60);
    expect(result.issues[0]?.severity).toBe('medium');
    expect(result.issues[0]?.message).toContain('no initialization');
  });

  it('should pass for a server project with an initialized SDK', async () => {
    const context = mockContext({
      'package.json': packageJson({ '@sentry/node': '^8.0.0' }),
      'src/index.ts': "import * as Sentry from '@sentry/node';\nSentry.init({ dsn: 'x' });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('Sentry');
  });

  it('should detect Bugsnag.start as initialization', async () => {
    const context = mockContext({
      'package.json': packageJson({ '@bugsnag/js': '^7.0.0' }),
      'src/monitoring.ts': "import Bugsnag from '@bugsnag/js';\nBugsnag.start({ apiKey: 'x' });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Bugsnag');
  });

  it('should flag React error boundaries that do not report', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', '@sentry/react': '^8.0.0' }),
      'src/main.tsx': "import * as Sentry from '@sentry/browser';\nSentry.init({ dsn: 'x' });",
      'src/AppBoundary.tsx':
        'export class AppBoundary extends Component {\n  componentDidCatch(error) {\n    this.setState({ hasError: true });\n  }\n}',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(85);
    expect(result.issues[0]?.severity).toBe('low');
    expect(result.issues[0]?.message).toContain('do not appear to report');
  });

  it('should pass when error boundaries report via captureException', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', '@sentry/react': '^8.0.0' }),
      'src/main.tsx': "import * as Sentry from '@sentry/react';\nSentry.init({ dsn: 'x' });",
      'src/AppBoundary.tsx':
        "import * as Sentry from '@sentry/react';\nexport class AppBoundary extends Component {\n  componentDidCatch(error) {\n    Sentry.captureException(error);\n  }\n}",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should treat a used @sentry/react ErrorBoundary as a reporting boundary', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', '@sentry/react': '^8.0.0' }),
      'src/main.tsx': "import * as Sentry from '@sentry/react';\nSentry.init({ dsn: 'x' });",
      'src/App.tsx':
        "import { ErrorBoundary } from '@sentry/react';\nexport const App = () => (\n  <ErrorBoundary fallback={<p>Something went wrong</p>}>\n    <Routes />\n  </ErrorBoundary>\n);",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should treat withErrorBoundary as a reporting boundary', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', '@sentry/react': '^8.0.0' }),
      'src/main.tsx': "import * as Sentry from '@sentry/react';\nSentry.init({ dsn: 'x' });",
      'src/App.tsx':
        "import { withErrorBoundary } from '@sentry/react';\nexport const App = withErrorBoundary(AppComponent, { fallback: <p>Error</p> });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not count a bare @sentry/react import as a reporting boundary', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', '@sentry/react': '^8.0.0' }),
      'src/main.tsx':
        "import * as Sentry from '@sentry/react';\nimport { ErrorBoundary } from '@sentry/react';\nSentry.init({ dsn: 'x' });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(90);
    expect(result.issues[0]?.message).toBe('No React error boundary found');
  });

  it('should flag a React project without any error boundary', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', '@sentry/react': '^8.0.0' }),
      'src/main.tsx': "import * as Sentry from '@sentry/browser';\nSentry.init({ dsn: 'x' });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(90);
    expect(result.issues[0]?.message).toBe('No React error boundary found');
  });

  it('should not require error boundaries for non-React projects', async () => {
    const context = mockContext({
      'package.json': packageJson({ express: '^4.0.0', '@sentry/node': '^8.0.0' }),
      'src/server.ts': "import * as Sentry from '@sentry/node';\nSentry.init({ dsn: 'x' });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect SDKs declared in peerDependencies', async () => {
    const context = mockContext({
      'package.json': JSON.stringify({
        dependencies: { express: '^4.0.0' },
        peerDependencies: { '@sentry/node': '^8.0.0' },
      }),
      'src/server.ts': "import * as Sentry from '@sentry/node';\nSentry.init({ dsn: 'x' });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Sentry');
  });

  it('should treat react in peerDependencies as a React project', async () => {
    const context = mockContext({
      'package.json': JSON.stringify({
        dependencies: { '@sentry/react': '^8.0.0' },
        peerDependencies: { react: '^18.2.0' },
      }),
      'src/main.tsx': "import * as Sentry from '@sentry/react';\nSentry.init({ dsn: 'x' });",
    });

    const result = await aspect.run(context);
    expect(result.issues[0]?.message).toBe('No React error boundary found');
  });

  it('should report a critical issue when package.json is missing', async () => {
    const context = mockContext({});

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.severity).toBe('critical');
  });
});
