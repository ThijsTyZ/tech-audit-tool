import { describe, expect, it } from 'vitest';

import { WebVitalsAspect } from './WebVitalsAspect';
import { type AuditContext } from '../../types';

describe('WebVitalsAspect', () => {
  const aspect = new WebVitalsAspect();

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

  it('should flag a UI project without any instrumentation', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0' }),
      'src/App.tsx': 'export const App = () => null;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(25);
    expect(result.issues[0]?.severity).toBe('high');
    expect(result.issues[0]?.message).toBe('No Web Vitals / RUM instrumentation configured');
  });

  it('should flag an installed web-vitals library without metric handlers', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', 'web-vitals': '^4.0.0' }),
      'src/App.tsx': 'export const App = () => null;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(60);
    expect(result.issues[0]?.severity).toBe('medium');
    expect(result.issues[0]?.message).toContain('no metric handlers');
  });

  it('should not count a web-vitals import without handler calls as usage', async () => {
    const context = mockContext({
      'package.json': packageJson({ 'web-vitals': '^4.0.0' }),
      'src/vitals.ts': "import { onCLS } from 'web-vitals';\nexport { onCLS };",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(60);
    expect(result.issues[0]?.message).toContain('no metric handlers');
  });

  it('should flag measured Web Vitals that are not reported anywhere', async () => {
    const context = mockContext({
      'package.json': packageJson({ 'web-vitals': '^4.0.0' }),
      'src/vitals.ts':
        "import { onCLS, onLCP } from 'web-vitals';\nonCLS(console.log);\nonLCP(console.log);",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(75);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('do not appear to be reported');
  });

  it('should pass for web-vitals handlers that report via sendBeacon', async () => {
    const context = mockContext({
      'package.json': packageJson({ 'web-vitals': '^4.0.0' }),
      'src/vitals.ts': [
        "import { onCLS, onINP, onLCP } from 'web-vitals';",
        'const sendToAnalytics = (metric) => {',
        "  navigator.sendBeacon('/vitals', JSON.stringify(metric));",
        '};',
        'onCLS(sendToAnalytics);',
        'onINP(sendToAnalytics);',
        'onLCP(sendToAnalytics);',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('web-vitals');
  });

  it('should pass for legacy web-vitals getters that report to analytics', async () => {
    const context = mockContext({
      'package.json': packageJson({ 'web-vitals': '^2.1.4' }),
      'src/vitals.js':
        "import { getCLS, getFID } from 'web-vitals';\ngetCLS((metric) => gtag('event', metric.name));\ngetFID((metric) => gtag('event', metric.name));",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should pass for an initialized RUM SDK', async () => {
    const context = mockContext({
      'package.json': packageJson({ '@datadog/browser-rum': '^5.0.0' }),
      'src/monitoring.ts':
        "import { datadogRum } from '@datadog/browser-rum';\ndatadogRum.init({ applicationId: 'x' });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('Datadog RUM');
  });

  it('should flag an installed RUM SDK without initialization', async () => {
    const context = mockContext({
      'package.json': packageJson({ '@datadog/browser-rum': '^5.0.0' }),
      'src/App.tsx': 'export const App = () => null;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(60);
    expect(result.issues[0]?.severity).toBe('medium');
    expect(result.issues[0]?.message).toContain('no initialization');
  });

  it('should detect the Vercel SpeedInsights component as initialization', async () => {
    const context = mockContext({
      'package.json': packageJson({ '@vercel/speed-insights': '^1.0.0' }),
      'src/App.tsx':
        "import { SpeedInsights } from '@vercel/speed-insights/react';\nexport const App = () => <SpeedInsights />;",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Vercel Speed Insights');
  });

  it('should pass for Next.js useReportWebVitals that forwards metrics', async () => {
    const context = mockContext({
      'package.json': packageJson({ next: '^14.0.0', react: '^18.2.0' }),
      'src/app/WebVitals.tsx': [
        "import { useReportWebVitals } from 'next/web-vitals';",
        'export function WebVitals() {',
        "  useReportWebVitals((metric) => fetch('/api/vitals', { body: JSON.stringify(metric) }));",
        '  return null;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('Next.js reportWebVitals');
  });

  it('should flag a Next.js project without any Web Vitals usage', async () => {
    const context = mockContext({
      'package.json': packageJson({ next: '^14.0.0', react: '^18.2.0' }),
      'src/app/page.tsx': 'export default function Page() { return null; }',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(25);
    expect(result.issues[0]?.message).toBe('No Web Vitals / RUM instrumentation configured');
  });

  it('should report both partial routes when neither is fully wired', async () => {
    const context = mockContext({
      'package.json': packageJson({
        '@datadog/browser-rum': '^5.0.0',
        'web-vitals': '^4.0.0',
      }),
      'src/App.tsx': 'export const App = () => null;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(60);
    expect(result.issues).toHaveLength(2);
    expect(result.summary).toContain('Datadog RUM');
    expect(result.summary).toContain('web-vitals');
  });

  it('should return score 0 when package.json is missing', async () => {
    const context = mockContext({
      'src/App.tsx': 'export const App = () => null;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.severity).toBe('critical');
  });
});
