import { describe, expect, it } from 'vitest';

import { ResourceEfficiencyAspect, largeAssetThresholdBytes } from './ResourceEfficiencyAspect';
import { analyzeResourceEfficiency } from './resourceEfficiencyRules';
import { createFakeAuditContext } from '../../testUtils/fakeAuditContext';
import { type AspectResult, type AuditContext } from '../../types';

const aspect = new ResourceEfficiencyAspect();

function run(
  fileContents: Readonly<Record<string, string>>,
  overrides: Partial<AuditContext> = {},
): Promise<AspectResult> {
  return aspect.run(createFakeAuditContext({ fileContents, overrides }));
}

function findingsOf(
  content: string,
  relativePath = 'src/Widget.tsx',
): ReadonlyArray<{ line: number; message: string }> {
  return analyzeResourceEfficiency(relativePath, content).map(({ line, message }) => ({
    line,
    message,
  }));
}

const wastefulComponent = `import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

const POLL_MS = 2 * 1000;

async function loadPrices() {
  return fetch('/api/prices').then((response) => response.json());
}

export function Prices() {
  const [prices, setPrices] = useState([]);
  useEffect(() => {
    loadPrices().then(setPrices);
  });
  useEffect(() => {
    const timer = setInterval(() => loadPrices().then(setPrices), POLL_MS);
    return () => clearInterval(timer);
  }, []);
  const { data } = useQuery({ queryKey: ['stock'], queryFn: loadPrices, refetchInterval: 1000 });
  return <ul>{prices.map((price) => <li key={price.id}>{price.value}</li>)}</ul>;
}

export function Banner() {
  fetch('/api/banner-view');
  return <p>{'Sale'}</p>;
}
`;

const efficientComponent = `import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';

async function loadPrices() {
  return fetch('/api/prices').then((response) => response.json());
}

export function Prices({ category }) {
  const [prices, setPrices] = useState([]);
  useEffect(() => {
    loadPrices(category).then(setPrices);
  }, [category]);
  useEffect(() => {
    const timer = setInterval(() => loadPrices().then(setPrices), 60_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    document.title = String(prices.length);
  });
  const clock = setInterval(() => console.log('tick'), 1000);
  const { data } = useQuery({ queryKey: ['stock'], queryFn: loadPrices, refetchInterval: 30_000 });
  return <button onClick={() => fetch('/api/refresh')}>Refresh {clock}</button>;
}

export default async function Page() {
  const response = await fetch('https://example.com/api/items');
  return <main>{(await response.json()).length}</main>;
}
`;

describe('ResourceEfficiencyAspect', () => {
  it('flags short polling, effects without dependencies and fetching while rendering', () => {
    expect(findingsOf(wastefulComponent)).toEqual([
      {
        line: 12,
        message: 'useEffect without a dependency array makes a network request after every render',
      },
      {
        line: 16,
        message: 'setInterval makes a network request every 2000 ms (short polling)',
      },
      { line: 19, message: 'refetchInterval polls every 1000 ms (short polling)' },
      {
        line: 24,
        message:
          'Component makes a network request while rendering, so every re-render fetches again',
      },
    ]);
  });

  it('does not flag slow polling, effects with dependencies, handlers or server components', () => {
    expect(findingsOf(efficientComponent)).toEqual([]);
  });

  it('recognizes HTTP clients, named callbacks and polling options of other libraries', () => {
    const content = `import axios from 'axios';
class PriceService {
  constructor(private readonly http) {}
  start() {
    setInterval(() => this.http.get('/api/prices'), 3000);
  }
}
function refresh() {
  axios.get('/api/prices');
}
setInterval(refresh, 500);
setInterval(() => window.fetch('/api/ping'), 1000);
useSWR('/api/user', fetcher, { refreshInterval: 2000 });
useQuery(QUERY, { pollInterval: 500 });
useGetPostsQuery(undefined, { pollingInterval: 0 });
`;
    expect(findingsOf(content, 'src/prices.ts')).toEqual([
      { line: 5, message: 'setInterval makes a network request every 3000 ms (short polling)' },
      { line: 11, message: 'setInterval makes a network request every 500 ms (short polling)' },
      { line: 12, message: 'setInterval makes a network request every 1000 ms (short polling)' },
      { line: 13, message: 'refreshInterval polls every 2000 ms (short polling)' },
      { line: 14, message: 'pollInterval polls every 500 ms (short polling)' },
    ]);
  });

  it('reports source findings with the file path through the aspect', async () => {
    const result = await run({ 'src/Prices.tsx': wastefulComponent });
    expect(result.issues).toHaveLength(4);
    expect(result.issues[0]).toMatchObject({ filePath: 'src/Prices.tsx', severity: 'high' });
    expect(result.score).toBeLessThan(100);
  });

  it('flags a server framework without a compression middleware', async () => {
    const result = await run({
      'package.json': JSON.stringify({ dependencies: { express: '^4.19.0' } }),
      'src/server.js': "const app = require('express')();",
    });
    expect(result.issues).toEqual([
      expect.objectContaining({
        severity: 'medium',
        filePath: 'package.json',
        message:
          'express server without a compression middleware (compression or shrink-ray-current), so responses are sent uncompressed',
      }),
    ]);
  });

  it('accepts a compression middleware, a compressing proxy or a compressing host', async () => {
    const express = JSON.stringify({ dependencies: { express: '^4.19.0' } });
    const withMiddleware = await run({
      'package.json': JSON.stringify({
        dependencies: { fastify: '^4', '@fastify/compress': '^7' },
      }),
    });
    const withNginx = await run({
      'package.json': express,
      'nginx/nginx.conf': 'http {\n  gzip on;\n  server {\n    listen 80;\n  }\n}\n',
    });
    const withHost = await run({ 'package.json': express, 'vercel.json': '{}' });
    expect(withMiddleware.issues).toEqual([]);
    expect(withNginx.issues).toEqual([]);
    expect(withHost.issues).toEqual([]);
  });

  it('flags nginx and Caddy configs without compression', async () => {
    const result = await run({
      'deploy/nginx/site.conf': '# site\nserver {\n  listen 80;\n  # gzip on;\n}\n',
      'nginx.conf': 'include /etc/nginx/conf.d/*.conf;\nserver {\n  listen 80;\n}\n',
      Caddyfile: 'example.com {\n  root * /srv\n  file_server\n}\n',
    });
    expect(result.issues).toEqual([
      expect.objectContaining({
        filePath: 'deploy/nginx/site.conf',
        line: 2,
        message: 'nginx server does not enable gzip or Brotli compression',
      }),
      expect.objectContaining({
        filePath: 'Caddyfile',
        message: 'Caddyfile does not enable response compression',
      }),
    ]);
  });

  it('flags legacy fonts without WOFF2 and large uncompressed text assets', async () => {
    const large = 'x'.repeat(largeAssetThresholdBytes);
    const result = await run({
      'public/fonts/Inter.ttf': 'font',
      'public/fonts/Mono.otf': 'font',
      'public/fonts/Mono.woff2': 'font',
      'public/data/countries.json': large,
      'public/data/cities.json': large,
      'public/data/cities.json.br': 'compressed',
      'static/app.css': 'body {}',
      'dist/assets/vendor.js': large,
      'src/fonts/Local.ttf': 'font',
    });
    expect(result.issues.map(({ filePath, message }) => ({ filePath, message }))).toEqual([
      {
        filePath: 'public/fonts/Inter.ttf',
        message: 'Font served as TTF/OTF/EOT without a WOFF2 version',
      },
      {
        filePath: 'public/data/countries.json',
        message: `Large static asset (${Math.round(largeAssetThresholdBytes / 1024).toString()} KB) without a precompressed .br or .gz version`,
      },
    ]);
  });

  it('only checks changed files, and dependencies only when they changed, in PR mode', async () => {
    const fileContents = {
      'package.json': JSON.stringify({ dependencies: { koa: '^2' } }),
      'src/Prices.tsx': wastefulComponent,
      'src/Other.tsx': wastefulComponent,
      'public/fonts/Inter.ttf': 'font',
    };
    const unchangedDependencies = await run(fileContents, {
      isPullRequestMode: true,
      getChangedFiles: () => Promise.resolve(['src/Prices.tsx']),
    });
    const changedDependencies = await run(fileContents, {
      isPullRequestMode: true,
      getChangedFiles: () => Promise.resolve(['package.json']),
    });
    expect(new Set(unchangedDependencies.issues.map((issue) => issue.filePath))).toEqual(
      new Set(['src/Prices.tsx']),
    );
    expect(changedDependencies.issues.map((issue) => issue.filePath)).toEqual(['package.json']);
  });

  it('reports a clean project as fully efficient', async () => {
    const result = await run({ 'src/Prices.tsx': efficientComponent });
    expect(result.issues).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.summary).toBe('No resource efficiency issues found.');
  });
});
