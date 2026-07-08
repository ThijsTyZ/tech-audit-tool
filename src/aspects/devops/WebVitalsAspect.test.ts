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

  it('should skip server-only projects neutrally instead of penalizing them', async () => {
    const context = mockContext({
      'package.json': packageJson({ express: '^4.19.0' }),
      'src/server.ts': 'export const app = createServer();',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('not applicable');
  });

  it('should treat an index.html entry point as a browser UI signal', async () => {
    const context = mockContext({
      'package.json': packageJson({ vite: '^5.0.0' }),
      'index.html': '<!doctype html><div id="app"></div>',
      'src/main.ts': 'document.querySelector("#app");',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(25);
    expect(result.issues[0]?.message).toBe('No Web Vitals / RUM instrumentation configured');
  });

  it('should not treat generated index.html output as a browser UI signal', async () => {
    const context = mockContext({
      'package.json': packageJson({ express: '^4.19.0' }),
      'coverage/lcov-report/index.html': '<!doctype html>',
      'docs/index.html': '<!doctype html>',
      'src/server.ts': 'export const app = createServer();',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('not applicable');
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

  it('should detect web-vitals listed under devDependencies', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0' }, { 'web-vitals': '^4.0.0' }),
      'src/App.tsx': 'export const App = () => null;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(60);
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

  it('should not credit reporting for an unrelated fetch in the handler file', async () => {
    const context = mockContext({
      'package.json': packageJson({ 'web-vitals': '^4.0.0' }),
      'src/vitals.ts': [
        "import { onCLS } from 'web-vitals';",
        'onCLS(console.log);',
        'export async function loadUser() {',
        "  return fetch('/api/user');",
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(75);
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

  it('should treat a named handler callback as reporting wired elsewhere', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', 'web-vitals': '^2.1.4' }),
      'src/reportWebVitals.js':
        "import('web-vitals').then(({ getCLS, getFID, getLCP }) => {\n  getCLS(onPerfEntry);\n  getFID(onPerfEntry);\n  getLCP(onPerfEntry);\n});",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect handler calls in a file without the import when the dependency is declared', async () => {
    const context = mockContext({
      'package.json': packageJson({ 'web-vitals': '^4.0.0' }),
      'src/lib/vitals.ts': "export { onCLS, onLCP } from 'web-vitals';",
      'src/main.ts':
        "import { onCLS, onLCP } from './lib/vitals';\nonCLS((m) => navigator.sendBeacon('/v', JSON.stringify(m)));\nonLCP((m) => navigator.sendBeacon('/v', JSON.stringify(m)));",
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

  it('should not treat an unrelated init call next to an SDK mention as initialization', async () => {
    const context = mockContext({
      'package.json': packageJson({ '@datadog/browser-rum': '^5.0.0' }),
      'src/bootstrap.ts':
        "import type { RumEvent } from '@datadog/browser-rum';\ni18next.init({ lng: 'en' });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(60);
    expect(result.issues[0]?.message).toContain('no initialization');
  });

  it('should require the SDK import and its initialization in the same file', async () => {
    const context = mockContext({
      'package.json': packageJson({ '@datadog/browser-rum': '^5.0.0' }),
      'src/imports.ts':
        "import { datadogRum } from '@datadog/browser-rum';\nexport { datadogRum };",
      'src/elsewhere.ts': 'datadogRum.init({ applicationId: "x" });',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(60);
    expect(result.issues[0]?.message).toContain('no initialization');
  });

  it('should detect the aliased Elastic APM RUM initialization', async () => {
    const context = mockContext({
      'package.json': packageJson({ '@elastic/apm-rum': '^5.0.0' }),
      'src/apm.ts':
        "import { init as initApm } from '@elastic/apm-rum';\nconst apm = initApm({ serviceName: 'x' });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Elastic APM RUM');
  });

  it('should scan config directories for SDK initialization', async () => {
    const context = mockContext({
      'package.json': packageJson({ '@datadog/browser-rum': '^5.0.0' }),
      'src/config/datadogRum.ts':
        "import { datadogRum } from '@datadog/browser-rum';\ndatadogRum.init({ applicationId: 'x' });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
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

  it('should detect the kebab-case SpeedInsights tag in Vue templates', async () => {
    const context = mockContext({
      'package.json': packageJson({ vue: '^3.4.0', '@vercel/speed-insights': '^1.0.0' }),
      'src/App.vue':
        "<script setup>\nimport { SpeedInsights } from '@vercel/speed-insights/vue';\n</script>\n<template>\n  <speed-insights />\n</template>",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Vercel Speed Insights');
  });

  it('should detect the Nuxt Web Vitals module registration', async () => {
    const context = mockContext({
      'package.json': packageJson({ nuxt: '^3.11.0', '@nuxtjs/web-vitals': '^0.2.0' }),
      'nuxt.config.ts': "export default defineNuxtConfig({ modules: ['@nuxtjs/web-vitals'] });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Nuxt Web Vitals module');
  });

  it('should detect Sentry browser tracing as RUM instrumentation', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', '@sentry/react': '^8.0.0' }),
      'src/monitoring.ts':
        "import * as Sentry from '@sentry/react';\nSentry.init({ dsn: 'x', integrations: [Sentry.browserTracingIntegration()] });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Sentry Browser Tracing');
  });

  it('should not report Sentry without tracing as missing RUM initialization', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', '@sentry/react': '^8.0.0' }),
      'src/monitoring.ts': "import * as Sentry from '@sentry/react';\nSentry.init({ dsn: 'x' });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(25);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toBe('No Web Vitals / RUM instrumentation configured');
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

  it('should detect the named pages-router reportWebVitals export', async () => {
    const context = mockContext({
      'package.json': packageJson({ next: '^14.0.0', react: '^18.2.0' }),
      'src/pages/_app.tsx': [
        'export function reportWebVitals(metric) {',
        "  navigator.sendBeacon('/vitals', JSON.stringify(metric));",
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Next.js reportWebVitals');
  });

  it('should not count a default reportWebVitals export that Next.js would never call', async () => {
    const context = mockContext({
      'package.json': packageJson({ next: '^14.0.0', react: '^18.2.0' }),
      'src/pages/_app.tsx': [
        'export default function reportWebVitals(metric) {',
        "  navigator.sendBeacon('/vitals', JSON.stringify(metric));",
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(25);
    expect(result.issues[0]?.message).toBe('No Web Vitals / RUM instrumentation configured');
  });

  it('should not count a bare reportWebVitals mention as Next.js usage', async () => {
    const context = mockContext({
      'package.json': packageJson({ next: '^14.0.0', react: '^18.2.0' }),
      'src/app/page.tsx':
        "// TODO: wire up reportWebVitals later\nexport const data = fetch('/api/products');",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(25);
    expect(result.issues[0]?.message).toBe('No Web Vitals / RUM instrumentation configured');
  });

  it('should label unreported Next.js usage with the actual route name', async () => {
    const context = mockContext({
      'package.json': packageJson({ next: '^14.0.0', react: '^18.2.0' }),
      'src/app/WebVitals.tsx':
        "import { useReportWebVitals } from 'next/web-vitals';\nexport function WebVitals() {\n  useReportWebVitals(console.log);\n  return null;\n}",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(75);
    expect(result.summary).toContain('Next.js reportWebVitals');
    expect(result.issues[0]?.details).toContain('Next.js reportWebVitals');
  });

  it('should surface an installed but uninitialized RUM SDK even when another route is wired', async () => {
    const context = mockContext({
      'package.json': packageJson({
        '@datadog/browser-rum': '^5.0.0',
        'web-vitals': '^4.0.0',
      }),
      'src/vitals.ts':
        "import { onCLS } from 'web-vitals';\nonCLS((metric) => navigator.sendBeacon('/vitals', JSON.stringify(metric)));",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(90);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.severity).toBe('low');
    expect(result.issues[0]?.message).toContain('Datadog RUM');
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

  it('should return score 0 when package.json is valid JSON but not an object', async () => {
    const context = mockContext({
      'package.json': 'null',
      'src/App.tsx': 'export const App = () => null;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.severity).toBe('critical');
    expect(result.issues[0]?.message).toBe('Missing or invalid package.json');
  });
});
