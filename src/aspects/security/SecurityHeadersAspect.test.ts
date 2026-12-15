import { describe, expect, it } from 'vitest';

import {
  SecurityHeadersAspect,
  analyzeContentSecurityPolicy,
  analyzeStrictTransportSecurity,
} from './SecurityHeadersAspect';
import { createFakeAuditContext } from '../../testUtils/fakeAuditContext';
import { type AspectResult, type AuditContext } from '../../types';

const aspect = new SecurityHeadersAspect();

const strongPolicy = "default-src 'self'; script-src 'self' 'nonce-abc'; frame-ancestors 'none'";

function run(
  fileContents: Readonly<Record<string, string>>,
  overrides: Partial<AuditContext> = {},
): Promise<AspectResult> {
  return aspect.run(createFakeAuditContext({ fileContents, overrides }));
}

function messages(result: AspectResult): ReadonlyArray<string> {
  return result.issues.map((issue) => issue.message);
}

const cleanNextConfig = `/** @type {import('next').NextConfig} */
const securityHeaders = [
  { key: 'Content-Security-Policy', value: "${strongPolicy}" },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
];

module.exports = {
  async headers() {
    return [{ source: '/(.*)', headers: securityHeaders }];
  },
};
`;

describe('SecurityHeadersAspect', () => {
  describe('next.config', () => {
    it('passes a config that sets every header with a strong CSP', async () => {
      const result = await run({ 'next.config.js': cleanNextConfig });

      expect(result.issues).toEqual([]);
      expect(result.score).toBe(100);
    });

    it('flags a weak CSP and missing headers', async () => {
      const config = `export default {
  async headers() {
    return [{
      source: '/(.*)',
      headers: [
        { key: 'Content-Security-Policy', value: "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:" },
      ],
    }];
  },
};
`;
      const result = await run({ 'next.config.mjs': config });

      expect(messages(result)).toEqual([
        "Content-Security-Policy allows inline scripts ('unsafe-inline')",
        "Content-Security-Policy allows eval() ('unsafe-eval')",
        'Content-Security-Policy allows scripts from any origin (https:)',
        'Missing security header: Strict-Transport-Security',
        'Missing security header: X-Frame-Options',
        'Missing security header: Referrer-Policy',
      ]);
      expect(result.issues[0]).toMatchObject({
        filePath: 'next.config.mjs',
        line: 6,
        severity: 'high',
      });
      expect(result.score).toBeLessThan(100);
    });

    it('reads a CSP built in a variable from the literal in the file', async () => {
      const config = `const csp = \`default-src 'self'; script-src * 'unsafe-eval'\`;
module.exports = {
  async headers() {
    return [{ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: csp.trim() }] }];
  },
};
`;
      const result = await run({ 'next.config.js': config });

      expect(messages(result)).toContain("Content-Security-Policy allows eval() ('unsafe-eval')");
      expect(messages(result)).toContain(
        'Content-Security-Policy allows scripts from any origin (*)',
      );
    });

    it('flags a Next.js project that sends no security headers', async () => {
      const result = await run({
        'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
        'next.config.js': 'module.exports = { reactStrictMode: true };',
      });

      expect(messages(result)).toEqual(['Next.js project sends no security headers']);
      expect(result.issues[0]?.filePath).toBe('next.config.js');
    });
  });

  describe('vercel.json', () => {
    it('reads headers rules and does not require HSTS, which Vercel sends', async () => {
      const vercel = JSON.stringify(
        {
          headers: [
            {
              source: '/(.*)',
              headers: [
                { key: 'Content-Security-Policy', value: "default-src 'self'" },
                { key: 'X-Frame-Options', value: 'DENY' },
              ],
            },
          ],
        },
        undefined,
        2,
      );
      const result = await run({ 'vercel.json': vercel });

      expect(messages(result)).toEqual(['Missing security header: Referrer-Policy']);
      expect(result.issues[0]?.filePath).toBe('vercel.json');
    });
  });

  describe('netlify.toml', () => {
    it('reads [headers.values] and flags a CSP without script restriction', async () => {
      const toml = `[build]
  publish = "dist"

[[headers]]
  for = "/*"
  [headers.values]
    Content-Security-Policy = "img-src 'self'"
    X-Frame-Options = "DENY"
    Referrer-Policy = "no-referrer"
`;
      const result = await run({ 'netlify.toml': toml });

      expect(messages(result)).toEqual([
        'Content-Security-Policy has no `script-src` or `default-src`, so scripts are not restricted',
      ]);
      expect(result.issues[0]?.line).toBe(7);
    });
  });

  describe('_headers', () => {
    it('reads indented header lines and lets frame-ancestors stand in for X-Frame-Options', async () => {
      const headersFile = `/*
  Content-Security-Policy: ${strongPolicy}
  Referrer-Policy: same-origin
`;
      const result = await run({ 'public/_headers': headersFile });

      expect(result.issues).toEqual([]);
    });
  });

  describe('nginx', () => {
    it('reads add_header directives and flags a short HSTS max-age', async () => {
      const nginx = `server {
  listen 443 ssl;
  # add_header X-Debug "ignored";
  add_header Strict-Transport-Security "max-age=3600" always;
  add_header Content-Security-Policy "${strongPolicy}" always;
  add_header Referrer-Policy no-referrer;
}
`;
      const result = await run({ 'deploy/nginx/site.conf': nginx });

      expect(messages(result)).toEqual([
        'Strict-Transport-Security max-age is short (3600 seconds)',
      ]);
      expect(result.issues[0]).toMatchObject({ filePath: 'deploy/nginx/site.conf', line: 4 });
    });
  });

  describe('helmet', () => {
    it('treats helmet defaults as configured', async () => {
      const server = `import express from 'express';
import helmet from 'helmet';

const app = express();
app.use(helmet());
`;
      const result = await run({ 'src/server.ts': server });

      expect(result.issues).toEqual([]);
    });

    it('flags switched-off headers and weak CSP directives', async () => {
      const server = `const helmet = require('helmet');

app.use(
  helmet({
    frameguard: false,
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'"],
      },
    },
  }),
);
`;
      const result = await run({ 'src/app.js': server });

      expect(messages(result)).toEqual([
        'helmet is configured with `frameguard: false`, so X-Frame-Options is not sent',
        "Content-Security-Policy allows inline scripts ('unsafe-inline')",
        'Missing security header: X-Frame-Options',
      ]);
      expect(result.issues[0]?.line).toBe(5);
      expect(result.issues[1]?.line).toBe(8);
    });

    it('flags a Fastify server without @fastify/helmet or other headers', async () => {
      const result = await run({
        'package.json': JSON.stringify({ dependencies: { fastify: '5.0.0' } }),
        'src/server.ts': "import Fastify from 'fastify';\nconst app = Fastify();\n",
      });

      expect(messages(result)).toEqual(['Fastify server sends no security headers']);
    });
  });

  describe('headers set in code', () => {
    it('reads setHeader and headers.set calls', async () => {
      const middleware = `export function middleware(request) {
  const response = NextResponse.next();
  response.headers.set('Content-Security-Policy', "${strongPolicy}");
  response.headers.set('Strict-Transport-Security', 'max-age=31536000');
  response.headers.set('Referrer-Policy', 'no-referrer');
  return response;
}
`;
      const result = await run({ 'src/middleware.ts': middleware });

      expect(result.issues).toEqual([]);
    });
  });

  it('reports a project without header configuration or web framework as clean', async () => {
    const result = await run({
      'package.json': JSON.stringify({ dependencies: { lodash: '4.17.21' } }),
      'src/index.ts': 'export const answer = 42;\n',
    });

    expect(result.issues).toEqual([]);
    expect(result.summary).toBe('No security header configuration found.');
  });

  it('ignores header configuration in test files', async () => {
    const result = await run({
      'src/server.test.ts': "res.setHeader('X-Frame-Options', 'DENY');\n",
    });

    expect(result.issues).toEqual([]);
  });

  describe('PR mode', () => {
    it('skips a PR that changes no header source', async () => {
      const result = await run(
        {
          'next.config.js':
            "module.exports = { headers: [{ key: 'X-Frame-Options', value: 'DENY' }] };",
        },
        {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/src/index.ts']),
        },
      );

      expect(result.issues).toEqual([]);
      expect(result.summary).toBe('No security header configuration changes in this PR.');
    });

    it('checks every source when the PR changes one of them', async () => {
      const result = await run(
        {
          'next.config.js':
            "module.exports = { headers: [{ key: 'X-Frame-Options', value: 'DENY' }] };",
        },
        {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/next.config.js']),
        },
      );

      expect(messages(result)).toContain('Missing security header: Content-Security-Policy');
    });
  });
});

describe('analyzeContentSecurityPolicy', () => {
  it('ignores unsafe-inline next to a nonce or hash, and host wildcards', () => {
    expect(
      analyzeContentSecurityPolicy(
        "script-src 'self' 'unsafe-inline' 'sha256-abc' https://*.example.com",
      ),
    ).toEqual([]);
  });

  it('falls back to default-src for scripts', () => {
    expect(analyzeContentSecurityPolicy("default-src *; img-src 'self'")).toHaveLength(1);
  });
});

describe('analyzeStrictTransportSecurity', () => {
  it('accepts a max-age of at least 180 days and flags a missing one', () => {
    expect(analyzeStrictTransportSecurity('max-age=31536000; includeSubDomains')).toBeUndefined();
    expect(analyzeStrictTransportSecurity('includeSubDomains')?.message).toBe(
      'Strict-Transport-Security has no max-age',
    );
  });
});
