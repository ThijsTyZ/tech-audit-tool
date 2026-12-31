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
        line: 1,
        message: 'Caddy site example.com does not enable response compression',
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

  describe('review follow-ups', () => {
    const renderFetch =
      'Component makes a network request while rendering, so every re-render fetches again';

    it('recognizes inline nginx directives and judges each server with inheritance', async () => {
      const result = await run({
        'nginx/inline.conf': 'server { listen 80; gzip on; }\n',
        'nginx/mixed.conf': `http {
  gzip on;
  server {
    listen 80;
  }
  server {
    listen 81;
    gzip off;
  }
}
server {
  listen 82;
}
`,
      });
      expect(result.issues.map(({ filePath, line }) => ({ filePath, line }))).toEqual([
        { filePath: 'nginx/mixed.conf', line: 6 },
        { filePath: 'nginx/mixed.conf', line: 11 },
      ]);
    });

    it('only exempts a server framework when every nginx server compresses', async () => {
      const express = JSON.stringify({ dependencies: { express: '^4.19.0' } });
      const partly = await run({
        'package.json': express,
        'nginx/nginx.conf': 'server {\n  gzip on;\n}\nserver {\n  listen 81;\n}\n',
      });
      const snippet = await run({ 'package.json': express, 'nginx/gzip.conf': 'gzip on;\n' });
      expect(partly.issues.map((issue) => issue.filePath)).toEqual([
        'nginx/nginx.conf',
        'package.json',
      ]);
      expect(snippet.issues).toEqual([]);
    });

    it('does not report a legacy font that a PR deletes', async () => {
      const result = await run(
        {},
        {
          files: [],
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['public/fonts/Old.ttf']),
          fileExists: () => Promise.resolve(false),
        },
      );
      expect(result.issues).toEqual([]);
    });

    it('only counts request methods of HTTP clients as network requests', () => {
      const content = `import axios from 'axios';
import http from 'node:http';
export function Client() {
  const api = axios.create({ baseURL: '/api' });
  const isCancelled = axios.isCancel(undefined);
  return <p>{String(isCancelled)}{api.defaults.baseURL}</p>;
}
setInterval(() => http.createServer(), 1000);
setInterval(() => http.get('http://localhost/health'), 1000);
`;
      expect(findingsOf(content)).toEqual([
        { line: 9, message: 'setInterval makes a network request every 1000 ms (short polling)' },
      ]);
    });

    it('resolves callbacks and constants by lexical scope', () => {
      const content = `const POLL_MS = 1000;
function refresh() {
  return fetch('/api/prices');
}
export function start() {
  const POLL_MS = 60_000;
  const refresh = () => console.log('tick');
  setInterval(refresh, 1000);
  setInterval(() => fetch('/api/slow'), POLL_MS);
}
export function fast() {
  setInterval(refresh, POLL_MS);
}
`;
      expect(findingsOf(content, 'src/poll.ts')).toEqual([
        { line: 12, message: 'setInterval makes a network request every 1000 ms (short polling)' },
      ]);
    });

    it('does not count requests in deferred handlers as running with the callback', () => {
      const content = `import { useEffect } from 'react';
export function Tracker() {
  useEffect(() => {
    const onClick = () => fetch('/api/click');
    window.addEventListener('click', () => fetch('/api/click'));
    return () => window.removeEventListener('click', onClick);
  });
  useEffect(() => {
    ['a', 'b'].forEach((id) => fetch(\`/api/\${id}\`));
  });
  return <p>Tracking</p>;
}
setInterval(() => {
  document.addEventListener('visibilitychange', () => fetch('/api/visible'));
}, 1000);
`;
      expect(findingsOf(content)).toEqual([
        {
          line: 8,
          message:
            'useEffect without a dependency array makes a network request after every render',
        },
      ]);
    });

    it('treats an omitted or zero setInterval delay as short polling, but not a zero option', () => {
      const content = `setInterval(() => fetch('/api/a'));
setInterval(() => fetch('/api/b'), 0);
useQuery({ queryKey: ['c'], queryFn, refetchInterval: 0 });
`;
      expect(findingsOf(content, 'src/poll.ts')).toEqual([
        { line: 1, message: 'setInterval makes a network request without a delay (short polling)' },
        { line: 2, message: 'setInterval makes a network request without a delay (short polling)' },
      ]);
    });

    it('follows same-file calls made while rendering, not handlers or effects', () => {
      const content = `import { useEffect } from 'react';
async function loadPrices() {
  return fetch('/api/prices');
}
export function Banner() {
  loadPrices();
  return <p>Banner</p>;
}
export function Prices() {
  useEffect(() => {
    loadPrices();
  }, []);
  return <button onClick={() => loadPrices()}>Load</button>;
}
`;
      expect(findingsOf(content)).toEqual([{ line: 6, message: renderFetch }]);
    });

    it('scans served assets under directories the source filters skip', async () => {
      const large = 'x'.repeat(largeAssetThresholdBytes);
      const result = await run({
        'public/scripts/app.js': large,
        'public/docs/manual.json': large,
        'node_modules/pkg/public/bundle.js': large,
      });
      expect(result.issues.map((issue) => issue.filePath)).toEqual([
        'public/scripts/app.js',
        'public/docs/manual.json',
      ]);
    });

    it('judges compression per Caddy site, also for the middleware exemption', async () => {
      const caddyfile = `{
  email admin@example.com
}
(compressed) {
  encode gzip
}
shop.example.com {
  encode zstd gzip
  reverse_proxy localhost:3000
}
api.example.com {
  reverse_proxy localhost:3001
}
docs.example.com {
  import compressed
  file_server
}
`;
      const result = await run({
        'package.json': JSON.stringify({ dependencies: { express: '^4.19.0' } }),
        Caddyfile: caddyfile,
      });
      expect(
        result.issues.map(({ filePath, line, message }) => ({ filePath, line, message })),
      ).toEqual([
        {
          filePath: 'Caddyfile',
          line: 11,
          message: 'Caddy site api.example.com does not enable response compression',
        },
        {
          filePath: 'package.json',
          line: undefined,
          message:
            'express server without a compression middleware (compression or shrink-ray-current), so responses are sent uncompressed',
        },
      ]);
      const braceless = await run({ Caddyfile: 'localhost\n\nencode gzip\nfile_server\n' });
      expect(braceless.issues).toEqual([]);
    });

    it('judges a same-file function named fetch by its body', () => {
      const content = `const cache = new Map();
const fetch = (key) => cache.get(key);
export function Cached() {
  const value = fetch('price');
  return <p>{value}</p>;
}
setInterval(() => fetch('price'), 1000);
`;
      expect(findingsOf(content)).toEqual([]);
    });

    it('only treats array and promise methods as running their callbacks', () => {
      const content = `import { useEffect } from 'react';
function map(callback) {
  return callback;
}
export function Lazy() {
  useEffect(() => {
    map(() => fetch('/api'));
  });
  return <p>Lazy</p>;
}
`;
      expect(findingsOf(content)).toEqual([]);
    });

    it('follows named callbacks passed to array and promise methods', () => {
      const content = `import { useEffect } from 'react';
function refresh() {
  fetch('/api/prices');
}
setInterval(() => [1].forEach(refresh), 1000);
export function Prices() {
  useEffect(() => {
    Promise.resolve().then(refresh);
  });
  [1].forEach(refresh);
  return <p>Prices</p>;
}
`;
      expect(findingsOf(content)).toEqual([
        { line: 5, message: 'setInterval makes a network request every 1000 ms (short polling)' },
        {
          line: 7,
          message:
            'useEffect without a dependency array makes a network request after every render',
        },
        { line: 10, message: renderFetch },
      ]);
    });

    it('treats statically undefined effect dependencies like omitted ones', () => {
      const content = `import { useEffect, useLayoutEffect } from 'react';
export function Prices() {
  useEffect(() => {
    fetch('/api/a');
  }, undefined);
  useLayoutEffect(() => {
    fetch('/api/b');
  }, void 0);
  useEffect(() => {
    fetch('/api/c');
  }, []);
  return <p>Prices</p>;
}
`;
      expect(findingsOf(content).map((finding) => finding.line)).toEqual([3, 6]);
    });

    it('does not treat a factory returning a component as a component', () => {
      const content = `export function AppFactory() {
  fetch('/config');
  return () => <main />;
}
`;
      expect(findingsOf(content)).toEqual([]);
    });

    it('analyzes components wrapped in memo or forwardRef', () => {
      const content = `import { forwardRef, memo } from 'react';
const Banner = memo(() => {
  fetch('/api/banner');
  return <p>Banner</p>;
});
const Input = React.memo(
  forwardRef(function Input(props, ref) {
    fetch('/api/input');
    return <input ref={ref} {...props} />;
  }),
);
const Lazy = memo(async () => {
  await fetch('/api/lazy');
  return <p>Lazy</p>;
});
`;
      expect(findingsOf(content)).toEqual([
        { line: 3, message: renderFetch },
        { line: 8, message: renderFetch },
      ]);
    });

    it('does not take a top-level Caddy import for a site', async () => {
      const result = await run({
        Caddyfile: `import sites/*.caddy

shop.example.com {
  encode gzip
}
api.example.com {
  reverse_proxy localhost:3001
}
`,
      });
      expect(result.issues.map(({ line, message }) => ({ line, message }))).toEqual([
        { line: 6, message: 'Caddy site api.example.com does not enable response compression' },
      ]);
      const onlyImports = await run({
        'package.json': JSON.stringify({ dependencies: { express: '^4.19.0' } }),
        Caddyfile: 'import sites/*.caddy\n',
      });
      expect(onlyImports.issues).toEqual([]);
    });

    it('reads a Caddy site address continued over several lines', async () => {
      const result = await run({
        'package.json': JSON.stringify({ dependencies: { express: '^4.19.0' } }),
        Caddyfile: `example.com,
www.example.com {
  encode gzip
}
api.example.com {
  reverse_proxy localhost:3001
}
`,
      });
      expect(
        result.issues.map(({ filePath, line, message }) => ({ filePath, line, message })),
      ).toEqual([
        {
          filePath: 'Caddyfile',
          line: 5,
          message: 'Caddy site api.example.com does not enable response compression',
        },
        {
          filePath: 'package.json',
          line: undefined,
          message:
            'express server without a compression middleware (compression or shrink-ray-current), so responses are sent uncompressed',
        },
      ]);
    });
  });

  describe('change attribution and project-wide proxy configs', () => {
    const express = JSON.stringify({ dependencies: { express: '^4.19.0' } });
    const shortPolling = 'setInterval makes a network request every 1000 ms (short polling)';

    /** A PR-mode run whose base commit holds `baseContents` (missing files did not exist). */
    function runChange(
      fileContents: Readonly<Record<string, string>>,
      baseContents: Readonly<Record<string, string>>,
      changedFiles: ReadonlyArray<string>,
    ): Promise<AspectResult> {
      return run(fileContents, {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve([...changedFiles]),
        getPullRequestDiffBase: () =>
          Promise.resolve({ baseRef: 'main', headRef: 'HEAD', commit: 'base', isMergeBase: true }),
        runCommand: (command, commandArguments) => {
          const target = commandArguments[1] ?? '';
          const relativePath = target.replace(/^base:\.\//u, '');
          const content = command === 'git' ? baseContents[relativePath] : undefined;
          return Promise.resolve({
            stdout: content ?? '',
            stderr: '',
            exitCode: content === undefined ? 128 : 0,
          });
        },
      });
    }

    it('marks findings a change introduces on an unchanged line, and keeps old ones unmarked', async () => {
      const before = `setInterval(
  () => fetch('/api'),
  10000,
);
setInterval(() => fetch('/old'), 1000);
`;
      const after = before.replace('10000', '1000');
      const result = await runChange({ 'src/poll.ts': after }, { 'src/poll.ts': before }, [
        'src/poll.ts',
      ]);
      expect(
        result.issues.map(({ line, message, isIntroducedByChange }) => ({
          line,
          message,
          isIntroducedByChange,
        })),
      ).toEqual([
        { line: 1, message: shortPolling, isIntroducedByChange: true },
        { line: 5, message: shortPolling, isIntroducedByChange: undefined },
      ]);
    });

    it('marks an nginx server whose gzip a change removed as introduced', async () => {
      const result = await runChange(
        { 'nginx/site.conf': 'server {\n  listen 80;\n}\n' },
        { 'nginx/site.conf': 'server {\n  listen 80;\n  gzip on;\n}\n' },
        ['nginx/site.conf'],
      );
      expect(
        result.issues.map(({ line, isIntroducedByChange }) => ({ line, isIntroducedByChange })),
      ).toEqual([{ line: 1, isIntroducedByChange: true }]);
    });

    it('reports the font whose WOFF2 version a change deletes', async () => {
      const result = await run(
        { 'public/fonts/Brand.ttf': 'font' },
        {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['public/fonts/Brand.woff2']),
        },
      );
      expect(
        result.issues.map(({ filePath, isIntroducedByChange }) => ({
          filePath,
          isIntroducedByChange,
        })),
      ).toEqual([{ filePath: 'public/fonts/Brand.ttf', isIntroducedByChange: true }]);
    });

    it('only exempts a server framework for a firebase.json that configures hosting', async () => {
      const rulesOnly = await run({
        'package.json': express,
        'firebase.json': JSON.stringify({ firestore: { rules: 'firestore.rules' } }),
      });
      const hosting = await run({
        'package.json': express,
        'firebase.json': JSON.stringify({ hosting: { public: 'dist' } }),
      });
      expect(rulesOnly.issues.map((issue) => issue.filePath)).toEqual(['package.json']);
      expect(hosting.issues).toEqual([]);
    });

    it('judges all proxy configs together for the middleware exemption', async () => {
      const result = await run({
        'package.json': express,
        'nginx/shop.conf': 'server { gzip on; }\n',
        'nginx/api.conf': 'server { location / { proxy_pass http://localhost:3000; } }\n',
      });
      expect(result.issues.map((issue) => issue.filePath)).toEqual([
        'nginx/api.conf',
        'package.json',
      ]);
    });

    it('lets an included nginx server inherit compression from the including config', async () => {
      const result = await run({
        'package.json': express,
        'nginx/nginx.conf':
          'http {\n  include /etc/nginx/mime.types;\n  gzip on;\n  include conf.d/*.conf;\n}\n',
        'nginx/conf.d/site.conf': 'server {\n  listen 80;\n}\n',
      });
      expect(result.issues).toEqual([]);
    });

    it('leaves a server undecided when an include outside the project may compress it', async () => {
      const result = await run({
        'nginx/site.conf': 'server {\n  listen 80;\n  include snippets/common.conf;\n}\n',
      });
      expect(result.issues).toEqual([]);
    });

    it('reads quoted nginx switches', async () => {
      const result = await run({
        'nginx/on.conf': 'server { gzip "on"; }\n',
        'nginx/off.conf': "http {\n  gzip on;\n  server {\n    gzip 'off';\n  }\n}\n",
      });
      expect(result.issues.map(({ filePath, line }) => ({ filePath, line }))).toEqual([
        { filePath: 'nginx/off.conf', line: 3 },
      ]);
    });

    it('looks through parentheses, type assertions, Promise executors and useMemo', () => {
      const content = `const POLL_MS = 1000 as const;
setInterval((() => fetch('/a')), POLL_MS);
setInterval(() => new Promise((resolve) => { fetch('/b').then(resolve); }), 1000);
export function Banner() {
  useMemo(() => fetch('/api/banner'));
  return <p />;
}
export function Cached({ id }) {
  useMemo(() => fetch('/api/item/' + id), [id]);
  useCallback(() => fetch('/api/later'));
  return <p />;
}
`;
      expect(findingsOf(content)).toEqual([
        { line: 2, message: shortPolling },
        { line: 3, message: shortPolling },
        {
          line: 5,
          message:
            'Component makes a network request while rendering, so every re-render fetches again',
        },
      ]);
    });

    it('reports an unchanged included server that a change to its parent made uncompressed', async () => {
      const parentBefore = 'http {\n  gzip on;\n  include conf.d/*.conf;\n}\n';
      const site = 'server {\n  listen 80;\n}\n';
      const result = await runChange(
        {
          'package.json': express,
          'nginx/nginx.conf': 'http {\n  include conf.d/*.conf;\n}\n',
          'nginx/conf.d/site.conf': site,
        },
        {
          'nginx/nginx.conf': parentBefore,
          'nginx/conf.d/site.conf': site,
          'package.json': express,
        },
        ['nginx/nginx.conf'],
      );
      expect(
        result.issues.map(({ filePath, line, isIntroducedByChange }) => ({
          filePath,
          line,
          isIntroducedByChange,
        })),
      ).toEqual([
        { filePath: 'nginx/conf.d/site.conf', line: 1, isIntroducedByChange: true },
        { filePath: 'package.json', line: undefined, isIntroducedByChange: true },
      ]);
    });

    it('only follows callback arguments of executing methods, and named useMemo callbacks', () => {
      const content = `function load() { return fetch('/api/banner'); }
setInterval(() => [1].map((value) => value, () => fetch('/a')), 1000);
setInterval(() => [1].reduce((sum) => sum, load), 1000);
setInterval(() => promise.then(undefined, () => fetch('/b')), 1000);
export function Banner() {
  useMemo(load);
  return <p />;
}
`;
      expect(findingsOf(content)).toEqual([
        { line: 4, message: shortPolling },
        {
          line: 6,
          message:
            'Component makes a network request while rendering, so every re-render fetches again',
        },
      ]);
    });

    it('does not mistake a local non-network binding named fetch for the network API', () => {
      const content = `import ky from 'ky';
const cache = new Map();
const fetch = cache.get.bind(cache);
const axios = require('axios');
setInterval(() => fetch('price'), 1000);
setInterval(() => axios.get('/a'), 1000);
setInterval(() => ky('/b'), 1000);
export async function load({ fetch: injected }) { return injected; }
`;
      expect(findingsOf(content).map(({ line }) => line)).toEqual([6, 7]);
    });
  });
});
