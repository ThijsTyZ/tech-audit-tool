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
        'Content-Security-Policy has no `script-src` or `default-src`, so scripts are not fully restricted',
      ]);
      expect(result.issues[0]?.line).toBe(7);
    });
  });

  describe('_headers', () => {
    it('reads indented header lines and lets frame-ancestors stand in for X-Frame-Options', async () => {
      const headersFile = `/*\r\n  Content-Security-Policy: ${strongPolicy}\r\n  Referrer-Policy: same-origin\r\n`;
      const result = await run({ 'public/_headers': headersFile });

      // `_headers` alone may be Cloudflare Pages, which does not add HSTS by itself.
      expect(messages(result)).toEqual(['Missing security header: Strict-Transport-Security']);
    });

    it('does not credit a frame-ancestors that allows any origin', async () => {
      const result = await run({
        'netlify.toml': `[[headers]]
  for = "/*"
  [headers.values]
    Content-Security-Policy = "default-src 'self'; frame-ancestors *"
    Referrer-Policy = "no-referrer"
`,
      });

      expect(messages(result)).toEqual(['Missing security header: X-Frame-Options']);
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
      useDefaults: false,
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
      ]);
      expect(result.issues[0]?.line).toBe(5);
      expect(result.issues[1]?.line).toBe(10);
    });

    it("merges helmet's default directives, so its frame-ancestors still protects framing", async () => {
      const server = `import helmet from 'helmet';
app.use(helmet({ frameguard: false, contentSecurityPolicy: { directives: { imgSrc: ["'self'"] } } }));
`;
      const result = await run({ 'src/app.ts': server });

      expect(result.issues).toEqual([]);
    });

    it('checks a configured HSTS maxAge and ignores commented-out options', async () => {
      const server = `import helmet from 'helmet';
// app.use(helmet({ frameguard: false }));
app.use(helmet({ hsts: { maxAge: 0 } }));
`;
      const result = await run({ 'src/app.ts': server });

      expect(messages(result)).toEqual(['Strict-Transport-Security max-age is short (0 seconds)']);
      expect(result.issues[0]?.line).toBe(3);
    });

    it('does not credit helmet that is imported but never applied', async () => {
      const result = await run({
        'src/app.ts':
          "import type helmet from 'helmet';\nimport other from 'helmet';\nother.hsts();\n",
      });

      expect(result.summary).toBe('No security header configuration found.');
    });

    it('analyzes headers set next to helmet, and does not report a header sent elsewhere as disabled', async () => {
      const server = `import helmet from 'helmet';
app.use(helmet({ hsts: false }));
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy', "script-src * 'unsafe-inline'");
  next();
});
`;
      const nginx = 'add_header Strict-Transport-Security "max-age=31536000";\n';
      const result = await run({ 'src/server.mts': server, 'deploy/site.conf': nginx });

      expect(messages(result)).toEqual([
        "Content-Security-Policy allows inline scripts ('unsafe-inline')",
        'Content-Security-Policy allows scripts from any origin (*)',
      ]);
    });

    it('flags a Fastify server whose @fastify/helmet is installed but not registered', async () => {
      const result = await run({
        'package.json': JSON.stringify({
          dependencies: { fastify: '5.0.0', '@fastify/helmet': '12.0.0' },
        }),
        'src/server.ts': "import Fastify from 'fastify';\nconst app = Fastify();\n",
      });

      expect(messages(result)).toEqual(['Fastify server sends no security headers']);
    });

    it('reads @fastify/helmet registered in a config directory', async () => {
      const result = await run({
        'package.json': JSON.stringify({ dependencies: { fastify: '5.0.0' } }),
        'src/config/security.ts':
          "export async function setup(app) {\n  await app.register(import('@fastify/helmet'));\n}\n",
      });

      expect(result.issues).toEqual([]);
    });

    it('flags a Fastify server without @fastify/helmet or other headers', async () => {
      const result = await run({
        'package.json': JSON.stringify({ dependencies: { fastify: '5.0.0' } }),
        'src/server.ts': "import Fastify from 'fastify';\nconst app = Fastify();\n",
      });

      expect(messages(result)).toEqual(['Fastify server sends no security headers']);
    });
  });

  describe('value parsing', () => {
    it('reads a Next.js value written before its key, on the value line', async () => {
      const config = `module.exports = {
  async headers() {
    return [{ source: '/(.*)', headers: [
      {
        value: 'max-age=3600',
        key: 'Strict-Transport-Security',
      },
    ] }];
  },
};
`;
      const result = await run({ 'next.config.js': config });

      expect(result.issues[0]).toMatchObject({
        message: 'Strict-Transport-Security max-age is short (3600 seconds)',
        line: 5,
      });
    });

    it('ignores commented-out Next.js headers', async () => {
      const result = await run({
        'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
        'next.config.js':
          "module.exports = {\n  // headers: [{ key: 'X-Frame-Options', value: 'DENY' }],\n};\n",
      });

      expect(messages(result)).toEqual(['Next.js project sends no security headers']);
    });

    it('leaves a concatenated CSP unknown instead of reading only its first part', async () => {
      const config = `module.exports = { headers: async () => [{ source: '/(.*)', headers: [
  { key: 'Content-Security-Policy', value: "img-src 'self'; " + "script-src 'unsafe-inline'" },
] }] };
`;
      const result = await run({ 'next.config.js': config });

      expect(
        messages(result).some((message) => message.startsWith('Content-Security-Policy')),
      ).toBe(false);
    });

    it('decodes escapes and skips other literals when reading a CSP from a variable', async () => {
      const config = String.raw`import { withX } from 'x';
const label = "it's";
const csp = "default-src 'self';\nscript-src *";
module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: csp }] }] };
`;
      const result = await run({ 'next.config.mjs': config });

      expect(messages(result)).toContain(
        'Content-Security-Policy allows scripts from any origin (*)',
      );
      expect(result.issues[0]?.line).toBe(3);
    });

    it('reports a vercel.json value on its own line', async () => {
      const vercel = `{
  "headers": [{ "source": "/(.*)", "headers": [
    {
      "key": "Content-Security-Policy",
      "value": "script-src 'self' 'unsafe-eval'"
    }
  ] }]
}`;
      const result = await run({ 'vercel.json': vercel });

      expect(result.issues[0]).toMatchObject({ line: 5 });
    });

    it('reads multi-line, commented and quoted-key netlify.toml values', async () => {
      const toml = `[[headers]]
  for = "/*"
  [headers.values]
    "Content-Security-Policy" = '''
      default-src 'self';
      script-src 'self' 'unsafe-eval'
    '''
    'X-Frame-Options' = "DENY" # clickjacking
    Referrer-Policy = "no-referrer"
`;
      const result = await run({ 'netlify.toml': toml });

      expect(messages(result)).toEqual(["Content-Security-Policy allows eval() ('unsafe-eval')"]);
    });

    it('leaves nginx variables unknown', async () => {
      const nginx = `add_header Content-Security-Policy $csp always;
add_header Strict-Transport-Security $hsts;
add_header X-Frame-Options DENY;
add_header Referrer-Policy no-referrer;
`;
      const result = await run({ 'nginx.conf': nginx });

      expect(result.issues).toEqual([]);
    });

    it('reports a rewrites-only vercel.json, without requiring HSTS', async () => {
      const result = await run({ 'vercel.json': '{ "rewrites": [] }' });

      expect(messages(result)).toEqual([
        'Missing security header: Content-Security-Policy',
        'Missing security header: X-Frame-Options',
        'Missing security header: Referrer-Policy',
      ]);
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

    it('does not count request headers built for fetch', async () => {
      const client = `const headers = new Headers();
headers.set('X-Frame-Options', 'DENY');
await fetch(url, { headers });
`;
      const result = await run({ 'src/client.ts': client });

      expect(result.summary).toBe('No security header configuration found.');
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
            "module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] }] };",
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
            "module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] }] };",
        },
        {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/next.config.js']),
        },
      );

      expect(messages(result)).toContain('Missing security header: Content-Security-Policy');
    });

    it('checks a PR that removes the last header from a source, and reports against it', async () => {
      const result = await run(
        {
          'next.config.js': `module.exports = { headers: async () => [{ source: '/(.*)', headers: [
  { key: 'Content-Security-Policy', value: "${strongPolicy}" },
  { key: 'Referrer-Policy', value: 'no-referrer' },
] }] };`,
          'deploy/nginx.conf': 'server {\n  listen 443 ssl;\n}\n',
        },
        {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/deploy/nginx.conf']),
          getDiff: () =>
            Promise.resolve(
              [
                'diff --git a/deploy/nginx.conf b/deploy/nginx.conf',
                '@@ -1,3 +1,2 @@',
                ' server {',
                '-  add_header Strict-Transport-Security "max-age=31536000";',
              ].join('\n'),
            ),
        },
      );

      expect(result.issues).toEqual([
        expect.objectContaining({
          message: 'Missing security header: Strict-Transport-Security',
          filePath: 'deploy/nginx.conf',
          isIntroducedByChange: true,
        }),
      ]);
    });

    it('checks a PR that removes header code from a code file', async () => {
      const result = await run(
        { 'vercel.json': '{}', 'src/server.ts': 'export {};\n' },
        {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/src/server.ts']),
          getDiff: () =>
            Promise.resolve(
              'diff --git a/src/server.ts b/src/server.ts\n@@ -1 +1 @@\n-app.use(helmet());\n+export {};',
            ),
        },
      );

      expect(messages(result)).toContain('Missing security header: Content-Security-Policy');
    });
  });
});

describe('SecurityHeadersAspect review follow-ups', () => {
  it('ignores configuration in test fixtures', async () => {
    const result = await run({
      'tests/fixtures/next.config.js':
        "module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] }] };",
    });

    expect(result.summary).toBe('No security header configuration found.');
  });

  it('only counts runtime dependencies as a deployed Next.js or Fastify app', async () => {
    const result = await run({
      'package.json': JSON.stringify({
        peerDependencies: { next: '15.0.0' },
        devDependencies: { fastify: '5.0.0' },
      }),
    });

    expect(result.issues).toEqual([]);
  });

  it('keeps quotes in regular expressions from hiding comments', async () => {
    const code = `const quoted = text.replace(/"/g, '');
// res.setHeader('X-Frame-Options', 'DENY');
`;
    const result = await run({ 'src/server.ts': code });

    expect(result.summary).toBe('No security header configuration found.');
  });

  it('resolves the bound variable and leaves transformed or conditional values unknown', async () => {
    const config = `const safe = "default-src 'self'"
const csp = "script-src *"
const other = "script-src 'self'".replace("'self'", '*');
module.exports = { headers: async () => [{ source: '/(.*)', headers: [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'Content-Security-Policy-Report-Only', value: other },
  { key: 'X-Frame-Options', value: isProduction ? 'DENY' : 'SAMEORIGIN' },
] }] };
`;
    const result = await run({ 'next.config.js': config });

    expect(messages(result)).toContain(
      'Content-Security-Policy allows scripts from any origin (*)',
    );
    expect(result.issues[0]?.line).toBe(2);
  });

  it('does not count has/missing request-header conditions', async () => {
    const config = `module.exports = { async redirects() {
  return [{ source: '/', has: [{ type: 'header', key: 'x-frame-options', value: 'DENY' }] }];
} };
`;
    const result = await run({
      'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
      'next.config.js': config,
    });

    expect(messages(result)).toEqual(['Next.js project sends no security headers']);
  });

  it('keeps a # inside a quoted nginx value', async () => {
    const nginx = `add_header Content-Security-Policy "script-src 'unsafe-inline'; report-uri /csp#report"; # note
`;
    const result = await run({ 'nginx.conf': nginx });

    expect(messages(result)).toContain(
      "Content-Security-Policy allows inline scripts ('unsafe-inline')",
    );
  });

  it('leaves a helmet CSP with a nonce callback unknown', async () => {
    const server = `import helmet from 'helmet';
app.use(helmet({ contentSecurityPolicy: { directives: {
  scriptSrc: ["'self'", "'unsafe-inline'", (req, res) => \`'nonce-\${res.locals.nonce}'\`],
} } }));
`;
    const result = await run({ 'src/app.ts': server });

    expect(result.issues).toEqual([]);
  });

  it('reports a helmet weakness on the line of the directive that has it', async () => {
    const server = `import helmet from 'helmet';
app.use(helmet({ contentSecurityPolicy: { directives: {
  scriptSrc: ["'self'"],
  scriptSrcElem: ['*'],
} } }));
`;
    const result = await run({ 'src/app.ts': server });

    expect(result.issues).toEqual([
      expect.objectContaining({
        message: 'Content-Security-Policy allows scripts from any origin (*)',
        line: 4,
      }),
    ]);
  });

  it('evaluates a helmet maxAge product and does not credit a report-only CSP', async () => {
    const server = `import helmet from 'helmet';
app.use(helmet({
  frameguard: false,
  hsts: { maxAge: 60 * 60 * 24 * 365 },
  contentSecurityPolicy: { reportOnly: true },
}));
`;
    const result = await run({ 'src/app.ts': server });

    expect(messages(result)).toEqual([
      'helmet is configured with `frameguard: false`, so X-Frame-Options is not sent',
      'Missing security header: Content-Security-Policy',
    ]);
  });

  it('skips a PR that only changes an unrelated .conf file', async () => {
    const result = await run(
      {
        'next.config.js':
          "module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'X-Frame-Options', value: 'DENY' }] }] };",
        'deploy/redis.conf': 'maxmemory 1gb\n',
      },
      {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/test/deploy/redis.conf']),
        getDiff: () =>
          Promise.resolve(
            'diff --git a/deploy/redis.conf b/deploy/redis.conf\n@@ -1 +1 @@\n-maxmemory 2gb\n+maxmemory 1gb',
          ),
      },
    );

    expect(result.summary).toBe('No security header configuration changes in this PR.');
  });

  it('reports headers a PR removes with the last header source', async () => {
    const result = await run(
      { 'deploy/nginx.conf': 'server {\n}\n' },
      {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/test/deploy/nginx.conf']),
        getDiff: () =>
          Promise.resolve(
            'diff --git a/deploy/nginx.conf b/deploy/nginx.conf\n@@ -1,2 +1,1 @@\n-  add_header X-Frame-Options DENY;',
          ),
      },
    );

    expect(result.issues).toHaveLength(4);
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        message: 'Missing security header: X-Frame-Options',
        filePath: 'deploy/nginx.conf',
        isIntroducedByChange: true,
      }),
    );
    expect(result.issues.filter((issue) => issue.isIntroducedByChange === true)).toHaveLength(1);
  });
});

describe('SecurityHeadersAspect third review follow-ups', () => {
  const nextConfigWith = (body: string, valueExpression = 'csp'): string => `${body}
module.exports = {
  async headers() {
    return [{ source: '/(.*)', headers: [
      { key: 'Content-Security-Policy', value: ${valueExpression} },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'no-referrer' },
      { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
    ] }];
  },
};
`;

  it('reads whitespace-only replacements and string-annotated bindings', async () => {
    const atUse = await run({
      'next.config.ts': nextConfigWith(
        String.raw`const csp: string = "default-src 'self';\n  script-src 'self' 'unsafe-eval'";`,
        String.raw`csp.replace(/\s{2,}/g, ' ').trim()`,
      ),
    });
    const atDeclaration = await run({
      'next.config.mjs': nextConfigWith(
        "const csp = `script-src 'self'\n  'unsafe-eval'`.replaceAll('\\n', ' ');",
      ),
    });

    expect(messages(atUse)).toEqual(["Content-Security-Policy allows eval() ('unsafe-eval')"]);
    expect(messages(atDeclaration)).toEqual([
      "Content-Security-Policy allows eval() ('unsafe-eval')",
    ]);
  });

  it('leaves a replacement that can change directives unknown', async () => {
    const result = await run({
      'next.config.js': nextConfigWith(
        "const csp = \"script-src 'unsafe-eval'\".replace('unsafe-eval', 'self');",
      ),
    });

    expect(result.issues).toEqual([]);
  });

  it('marks a weak value as introduced when the PR changes where its variable is applied', async () => {
    const config = `const weakCsp = "script-src 'unsafe-eval'";
module.exports = { headers: async () => [{ source: '/(.*)', headers: [
  { key: 'Content-Security-Policy', value: weakCsp },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
] }] };
`;
    const result = await run(
      { 'next.config.js': config },
      {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/test/next.config.js']),
        getDiff: () =>
          Promise.resolve(
            [
              'diff --git a/next.config.js b/next.config.js',
              '@@ -2,2 +2,2 @@',
              " module.exports = { headers: async () => [{ source: '/(.*)', headers: [",
              "-  { key: 'Content-Security-Policy', value: safeCsp },",
              "+  { key: 'Content-Security-Policy', value: weakCsp },",
            ].join('\n'),
          ),
      },
    );

    expect(result.issues).toEqual([
      expect.objectContaining({ line: 1, isIntroducedByChange: true }),
    ]);
  });

  it('locates each repeated vercel.json value at its own entry', async () => {
    const policy = "script-src 'unsafe-eval'";
    const vercel = JSON.stringify(
      {
        headers: [
          {
            source: '/a',
            headers: [{ key: 'Content-Security-Policy-Report-Only', value: policy }],
          },
          { source: '/b', headers: [{ key: 'Content-Security-Policy', value: policy }] },
        ],
      },
      undefined,
      2,
    );
    const result = await run({ 'vercel.json': vercel });

    const evalIssue = result.issues.find((issue) => issue.message.includes('unsafe-eval'));
    expect(evalIssue?.line).toBe(
      vercel.split('\n').findIndex((line, index) => index > 8 && line.includes('unsafe-eval')) + 1,
    );
  });

  it('only credits helmet middleware that is applied, and ignores helmet inside strings', async () => {
    const unused = await run({
      'src/app.ts': "import helmet from 'helmet';\nconst unused = helmet();\n",
      'package.json': JSON.stringify({ dependencies: { fastify: '5.0.0' } }),
    });
    const inString = await run({
      'src/docs.ts':
        "export const example = `import helmet from 'helmet'; app.use(helmet()); res.setHeader('X-Frame-Options', 'DENY')`;\n",
    });
    const applied = await run({
      'src/app.ts':
        "import helmet from 'helmet';\nconst security = helmet();\napp.use(security);\n",
    });
    const aliased = await run({
      'src/server.ts':
        "import { default as fastifyHelmet } from '@fastify/helmet';\nawait app.register(fastifyHelmet);\n",
    });

    expect(messages(unused)).toEqual(['Fastify server sends no security headers']);
    expect(inString.issues).toEqual([]);
    expect(inString.summary).toBe('No security header configuration found.');
    expect(applied.issues).toEqual([]);
    expect(aliased.issues).toEqual([]);
  });

  it('keeps per-directive uncertainty and reads each helmet call on its own', async () => {
    const server = `import helmet from 'helmet';
app.use(helmet({ contentSecurityPolicy: { directives: {
  scriptSrc: ["'self'", "'unsafe-eval'", (req, res) => \`'nonce-\${res.locals.nonce}'\`],
  imgSrc: imageSources,
} } }));
app.use('/admin', helmet({ contentSecurityPolicy: { directives: { scriptSrc: ["'self'"] } } }));
`;
    const result = await run({ 'src/app.ts': server });

    expect(messages(result)).toEqual(["Content-Security-Policy allows eval() ('unsafe-eval')"]);
  });

  it('does not credit an outgoing request header or values browsers ignore', async () => {
    const result = await run({
      'src/client.ts': "request.setHeader('Content-Security-Policy', \"default-src 'self'\");\n",
      _headers:
        "/*\n  X-Frame-Options: ALLOWALL\n  Referrer-Policy: sometimes\n  Content-Security-Policy: default-src 'self'\n  Strict-Transport-Security: max-age=31536000\n",
    });

    expect(messages(result)).toEqual([
      'Missing security header: X-Frame-Options',
      'Missing security header: Referrer-Policy',
    ]);
  });

  it('does not treat a removed helmet type import as removed middleware', async () => {
    const result = await run(
      { 'src/types.ts': 'export type Options = object;\n' },
      {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/test/src/types.ts']),
        getDiff: () =>
          Promise.resolve(
            "diff --git a/src/types.ts b/src/types.ts\n@@ -1 +0,0 @@\n-import type { HelmetOptions } from 'helmet';",
          ),
      },
    );

    expect(result.summary).toBe('No security header configuration changes in this PR.');
  });

  it('keeps comment blanking aligned with emoji', async () => {
    const config = `// 🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒🔒
module.exports = { headers: async () => [{ source: '/(.*)', headers: [
  { key: 'Content-Security-Policy', value: "script-src 'unsafe-eval'" },
] }] };
`;
    const result = await run({ 'next.config.js': config });

    expect(result.issues.find((issue) => issue.message.includes('unsafe-eval'))?.line).toBe(3);
  });
});

describe('SecurityHeadersAspect fourth review follow-ups', () => {
  const evalMessage = "Content-Security-Policy allows eval() ('unsafe-eval')";

  it('keeps the static part of a CSP with a nonce interpolation', async () => {
    const middleware = [
      'export function middleware(response) {',
      "  response.headers.set('Content-Security-Policy', `default-src 'self'; script-src 'unsafe-eval' 'unsafe-inline' 'nonce-" +
        '$' +
        "{nonce}'`);",
      '}',
    ].join('\n');
    const result = await run({ 'src/middleware.ts': middleware });

    expect(messages(result)).toContain(evalMessage);
    expect(messages(result)).not.toContain(
      "Content-Security-Policy allows inline scripts ('unsafe-inline')",
    );
  });

  it('reads quoted Next.js keys and finds the object around a regex value', async () => {
    const quoted = await run({
      'next.config.js':
        'module.exports = { headers: async () => [{ source: "/(.*)", headers: [{ "key": "Content-Security-Policy", "value": "script-src *" }] }] };',
    });
    const valueFirst = await run({
      'next.config.js': String.raw`const csp = "script-src 'unsafe-eval'";
module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ value: csp.replace(/\s{2,}/g, ' ').trim(), key: 'Content-Security-Policy' }] }] };`,
    });

    expect(messages(quoted)).toContain(
      'Content-Security-Policy allows scripts from any origin (*)',
    );
    expect(messages(valueFirst)).toContain(evalMessage);
  });

  it('leaves nested-quantifier replacements, reassigned and shadowed bindings unknown', async () => {
    const nested = await run({
      'next.config.js': String.raw`const csp = "script-src 'unsafe-eval'";
module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: csp.replace(/(\s+)+\t/g, ' ') }] }] };`,
    });
    const reassigned = await run({
      'next.config.js': `let csp = "script-src *";
csp = "script-src 'self'";
module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: csp }] }] };`,
    });
    const shadowed = await run({
      'next.config.js': `const csp = "script-src 'self'";
function build() { const csp = "script-src *"; return [{ key: 'Content-Security-Policy', value: csp }]; }`,
    });

    for (const result of [nested, reassigned, shadowed]) {
      expect(messages(result).filter((message) => message.startsWith('Content-Security'))).toEqual(
        [],
      );
    }
  });

  it('reads helmet string directives and quoted option keys', async () => {
    const result = await run({
      'src/app.ts': `import helmet from 'helmet';
app.use(helmet({
  'useDefaults': false,
  'hsts': { 'maxAge': 0 },
  'frameguard': false,
  'contentSecurityPolicy': { directives: { defaultSrc: "'self'", scriptSrc: "'self' 'unsafe-eval'" } },
}));
`,
    });
    const reportOnly = await run({
      'src/app.ts':
        "import helmet from 'helmet';\napp.use(helmet({ contentSecurityPolicy: { 'reportOnly': true } }));\n",
    });

    expect(messages(result)).toEqual([
      'helmet is configured with `frameguard: false`, so X-Frame-Options is not sent',
      evalMessage,
      'Strict-Transport-Security max-age is short (0 seconds)',
    ]);
    expect(messages(reportOnly)).toEqual(['Missing security header: Content-Security-Policy']);
  });

  it('reads helmet options from a variable and ignores route-level-only registration', async () => {
    const options = await run({
      'src/app.ts':
        "import helmet from 'helmet';\nconst options = { contentSecurityPolicy: false };\napp.use(helmet(options));\n",
    });
    const routeOnly = await run({
      'src/server.ts':
        "import fastifyHelmet from '@fastify/helmet';\nawait app.register(fastifyHelmet, { global: false });\n",
      'package.json': JSON.stringify({ dependencies: { fastify: '5.0.0' } }),
    });

    expect(messages(options)).toEqual([
      'helmet is configured with `contentSecurityPolicy: false`, so Content-Security-Policy is not sent',
    ]);
    expect(messages(routeOnly)).toEqual(['Fastify server sends no security headers']);
  });

  it('skips vercel.json of an unexpected shape and reports Express with unused helmet', async () => {
    const vercel = await run({ 'vercel.json': '{"headers": {}, "routes": [null]}' });
    const express = await run({
      'src/app.ts': 'export const app = express();\n',
      'package.json': JSON.stringify({ dependencies: { express: '5.0.0', helmet: '8.0.0' } }),
    });

    expect(vercel.issues).toHaveLength(3);
    expect(messages(express)).toEqual(['Express app has helmet installed but never applies it']);
  });

  it('compares the pre-change file in PR mode, ignoring comments and report-only headers', async () => {
    const baseContents: Readonly<Record<string, string>> = {
      'src/server.ts':
        "import security from 'helmet';\n// app.use(security());\nres.setHeader('Content-Security-Policy-Report-Only', \"default-src 'self'\");\n",
      'src/app.ts': "import security from 'helmet';\napp.use(security());\n",
    };
    const prContext = (changedFile: string, diff: string): Partial<AuditContext> => ({
      isPullRequestMode: true,
      getChangedFiles: () => Promise.resolve([`/test/${changedFile}`]),
      getDiff: () => Promise.resolve(diff),
      getPullRequestDiffBase: () =>
        Promise.resolve({ baseRef: 'main', headRef: 'HEAD', commit: 'abc', isMergeBase: true }),
      execCommandWithArgs: (_command, commandArguments) =>
        Promise.resolve(baseContents[(commandArguments[1] ?? '').replace('abc:./', '')] ?? ''),
    });
    const commentOnly = await run(
      { 'src/server.ts': 'export {};\n', 'vercel.json': '{}' },
      prContext(
        'src/server.ts',
        'diff --git a/src/server.ts b/src/server.ts\n@@ -1,3 +1 @@\n-// app.use(security());',
      ),
    );
    const aliasRemoved = await run(
      { 'src/app.ts': "import security from 'helmet';\n" },
      prContext(
        'src/app.ts',
        'diff --git a/src/app.ts b/src/app.ts\n@@ -1,2 +1 @@\n-app.use(security());',
      ),
    );

    expect(commentOnly.summary).toBe('No security header configuration changes in this PR.');
    expect(aliasRemoved.issues).toHaveLength(4);
    expect(aliasRemoved.issues.every((issue) => issue.isIntroducedByChange === true)).toBe(true);
  });

  it('numbers added lines after a `+++count;` line and leaves old gaps unattributed', async () => {
    const config = `let count = 0;
++count;
const csp = "script-src 'unsafe-eval'";
module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: csp }] }] };
`;
    const result = await run(
      { 'next.config.js': config },
      {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/test/next.config.js']),
        getDiff: () =>
          Promise.resolve(
            [
              'diff --git a/next.config.js b/next.config.js',
              '@@ -1,3 +1,4 @@',
              ' let count = 0;',
              '+++count;',
              '+const csp = "script-src \'unsafe-eval\'";',
            ].join('\n'),
          ),
      },
    );

    expect(result.issues.find((issue) => issue.message === evalMessage)).toEqual(
      expect.objectContaining({ line: 3, isIntroducedByChange: true }),
    );
    const missing = result.issues.filter((issue) => issue.message.startsWith('Missing'));
    expect(missing).toHaveLength(3);
    expect(missing.every((issue) => issue.filePath === undefined)).toBe(true);
  });
});

describe('SecurityHeadersAspect fifth review follow-ups', () => {
  const inlineMessage = "Content-Security-Policy allows inline scripts ('unsafe-inline')";
  const cspMessages = (result: AspectResult): ReadonlyArray<string> =>
    messages(result).filter((message) => message.startsWith('Content-Security'));

  it('keeps known weaknesses next to a computed host and a computed whole source', async () => {
    const interpolation = ['$', '{cdn}'].join('');
    const result = await run({
      'src/middleware.ts': `export function middleware(response) {
  response.headers.set('Content-Security-Policy', \`script-src 'unsafe-inline' * https://${interpolation}\`);
}
`,
    });

    expect(cspMessages(result)).toEqual([
      inlineMessage,
      'Content-Security-Policy allows scripts from any origin (*)',
    ]);
    expect(
      analyzeContentSecurityPolicy("script-src 'unsafe-inline' *", new Set(['script-src'])),
    ).toEqual([
      expect.objectContaining({
        message: 'Content-Security-Policy allows scripts from any origin (*)',
      }),
    ]);
    expect(
      analyzeContentSecurityPolicy(
        "script-src 'unsafe-inline' 'strict-dynamic' *",
        new Set(['script-src']),
      ),
    ).toEqual([]);
  });

  it('treats any bare scheme, such as blob:, as any origin', () => {
    expect(analyzeContentSecurityPolicy('script-src blob:')).toEqual([
      expect.objectContaining({
        message: 'Content-Security-Policy allows scripts from any origin (blob:)',
      }),
    ]);
  });

  it('leaves a typed binding that is assigned again unknown', async () => {
    const result = await run({
      'next.config.js': `let csp: string = "script-src *";
csp = "script-src 'self'";
module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: csp }] }] };`,
    });

    expect(cspMessages(result)).toEqual([]);
  });

  it('reads every add_header on an nginx line', async () => {
    const result = await run({
      'nginx.conf':
        'add_header X-Frame-Options DENY; add_header Referrer-Policy no-referrer;\nadd_header Content-Security-Policy "default-src \'self\'";\nadd_header Strict-Transport-Security "max-age=63072000";\n',
    });

    expect(result.issues).toEqual([]);
  });

  it('recognizes named and inline helmet, and stale or opted-out options', async () => {
    const named = await run({
      'src/app.ts': "import { helmet as secure } from 'helmet';\napp.use(secure());\n",
    });
    const inline = await run({
      'src/app.js': "app.use(require('helmet')({ contentSecurityPolicy: false }));\n",
      'package.json': JSON.stringify({ dependencies: { express: '5.0.0', helmet: '8.0.0' } }),
    });
    const reassigned = await run({
      'src/app.ts':
        "import helmet from 'helmet';\nlet options = { contentSecurityPolicy: false };\noptions = {};\napp.use(helmet(options));\n",
    });
    const optedOut = await run({
      'src/server.ts':
        "import fastifyHelmet from '@fastify/helmet';\nawait app.register(fastifyHelmet, { global: false });\napp.get('/', { helmet: false }, handler);\n",
      'package.json': JSON.stringify({ dependencies: { fastify: '5.0.0' } }),
    });

    expect(named.issues).toEqual([]);
    expect(messages(inline)).toEqual([
      'helmet is configured with `contentSecurityPolicy: false`, so Content-Security-Policy is not sent',
    ]);
    expect(reassigned.issues).toEqual([]);
    expect(messages(optedOut)).toEqual(['Fastify server sends no security headers']);
  });

  it('leaves helmet directives from a variable or spread unknown', async () => {
    const fromVariable = await run({
      'src/app.ts':
        "import helmet from 'helmet';\napp.use(helmet({ contentSecurityPolicy: { useDefaults: false, directives: cspDirectives } }));\n",
    });
    const spread = await run({
      'src/app.ts':
        "import helmet from 'helmet';\napp.use(helmet({ contentSecurityPolicy: { useDefaults: false, directives: { ...base, imgSrc: [\"'self'\"] } } }));\n",
    });

    expect(cspMessages(fromVariable)).toEqual([]);
    expect(cspMessages(spread)).toEqual([]);
  });

  it('traces the response receiver through chained calls', async () => {
    const result = await run({
      'src/server.ts': `export function handler(req, res, reply) {
  res.status(200).set('X-Frame-Options', 'DENY');
  reply
    .code(200)
    .header('Referrer-Policy', 'no-referrer');
  request.code(1).header('Content-Security-Policy', "default-src 'self'");
}
`,
    });

    expect(messages(result)).toEqual([
      'Missing security header: Content-Security-Policy',
      'Missing security header: Strict-Transport-Security',
    ]);
  });

  describe('PR mode', () => {
    const baseRef = { baseRef: 'main', headRef: 'HEAD', commit: 'abc', isMergeBase: true };
    const prContext = (
      changedFiles: ReadonlyArray<string>,
      diff: string,
      baseContents: Readonly<Record<string, string>>,
    ): Partial<AuditContext> => ({
      isPullRequestMode: true,
      getChangedFiles: () => Promise.resolve(changedFiles.map((file) => `/test/${file}`)),
      getDiff: () => Promise.resolve(diff),
      getPullRequestDiffBase: () => Promise.resolve(baseRef),
      execCommandWithArgs: (_command, commandArguments) =>
        Promise.resolve(baseContents[(commandArguments[1] ?? '').replace('abc:./', '')] ?? ''),
    });

    it('reads a renamed file at its old path', async () => {
      const result = await run(
        { 'src/server.ts': 'export {};\n' },
        prContext(
          ['src/server.ts'],
          [
            'diff --git a/src/app.ts b/src/server.ts',
            'rename from src/app.ts',
            'rename to src/server.ts',
            '@@ -1,2 +1 @@',
            "-import helmet from 'helmet';",
            '-app.use(helmet());',
            '+export {};',
          ].join('\n'),
          { 'src/app.ts': "import helmet from 'helmet';\napp.use(helmet());\n" },
        ),
      );

      expect(result.issues).toHaveLength(4);
      expect(result.issues.every((issue) => issue.isIntroducedByChange === true)).toBe(true);
    });

    it('skips changed files outside the audited files', async () => {
      const result = await run(
        { 'src/app.ts': "import helmet from 'helmet';\napp.use(helmet());\n" },
        prContext(
          ['legacy/server.ts'],
          'diff --git a/legacy/server.ts b/legacy/server.ts\n@@ -1 +1 @@\n-app.use(helmet());\n+app.use(helmet());',
          { 'legacy/server.ts': "import helmet from 'helmet';\napp.use(helmet());\n" },
        ),
      );

      expect(result.summary).toBe('No security header configuration changes in this PR.');
    });

    it('reports a removed header once, even when helmet also switches it off', async () => {
      const result = await run(
        {
          'src/app.ts': "import helmet from 'helmet';\napp.use(helmet({ hsts: false }));\n",
          'nginx.conf': 'add_header X-Content-Type-Options nosniff;\n',
        },
        prContext(
          ['nginx.conf'],
          'diff --git a/nginx.conf b/nginx.conf\n@@ -1,2 +1 @@\n-add_header Strict-Transport-Security "max-age=63072000";',
          {
            'nginx.conf':
              'add_header X-Content-Type-Options nosniff;\nadd_header Strict-Transport-Security "max-age=63072000";\n',
          },
        ),
      );

      expect(result.issues).toEqual([
        expect.objectContaining({
          message: 'Missing security header: Strict-Transport-Security',
          filePath: 'nginx.conf',
          isIntroducedByChange: true,
        }),
      ]);
    });

    it('attributes the gaps of a project the PR adds, and not an old unconfigured project', async () => {
      const csp = `module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: "default-src 'self'" }] }] };`;
      const newProject = await run(
        {
          'next.config.js': csp,
          'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
        },
        prContext(
          ['next.config.js', 'package.json'],
          [
            'diff --git a/next.config.js b/next.config.js',
            'new file mode 100644',
            '@@ -0,0 +1 @@',
            `+${csp}`,
            'diff --git a/package.json b/package.json',
            'new file mode 100644',
            '@@ -0,0 +1 @@',
            '+{}',
          ].join('\n'),
          {},
        ),
      );
      const unconfigured = await run(
        {
          'next.config.js': 'module.exports = { reactStrictMode: true };\n',
          'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
        },
        prContext(
          ['next.config.js'],
          'diff --git a/next.config.js b/next.config.js\n@@ -1 +1 @@\n+module.exports = { reactStrictMode: true };',
          { 'next.config.js': 'module.exports = {};\n' },
        ),
      );

      const missing = newProject.issues.filter((issue) => issue.message.startsWith('Missing'));
      expect(missing).toHaveLength(3);
      expect(missing.every((issue) => issue.isIntroducedByChange === true)).toBe(true);
      expect(messages(unconfigured)).toEqual(['Next.js project sends no security headers']);
      expect(unconfigured.issues[0]?.filePath).toBeUndefined();
    });
  });
});

describe('SecurityHeadersAspect sixth review follow-ups', () => {
  const evalMessage = "Content-Security-Policy allows eval() ('unsafe-eval')";
  const inlineMessage = "Content-Security-Policy allows inline scripts ('unsafe-inline')";
  const helmetApp = (options: string): Record<string, string> => ({
    'src/app.ts': `import helmet from 'helmet';\napp.use(helmet(${options}));\n`,
  });

  it('reads helmet source-list elements as whole values only', async () => {
    const staticCallback = await run(
      helmetApp(
        `{ contentSecurityPolicy: { directives: { scriptSrc: ["'unsafe-inline'", () => 'https://cdn.example.com'] } } }`,
      ),
    );
    const nonceCallback = await run(
      helmetApp(
        `{ contentSecurityPolicy: { directives: { scriptSrc: ["'unsafe-inline'", (req, res) => \`'nonce-${[
          '$',
          '{res.locals.nonce}',
        ].join('')}'\`] } } }`,
      ),
    );
    const replaced = await run(
      helmetApp(
        `{ contentSecurityPolicy: { directives: { scriptSrc: [() => "'unsafe-eval'".replace('unsafe-eval', 'self')] } } }`,
      ),
    );
    const filtered = await run(
      helmetApp(
        `{ contentSecurityPolicy: { directives: { scriptSrc: ["'self'", "'unsafe-eval'"].filter((source) => source !== "'unsafe-eval'") } } }`,
      ),
    );
    const nestedSpread = await run(
      helmetApp(
        `{ contentSecurityPolicy: { directives: { scriptSrc: ["'self'", "'unsafe-eval'"], imgSrc: ["'self'", ...imageSources] } } }`,
      ),
    );

    expect(messages(staticCallback)).toContain(inlineMessage);
    expect(messages(nonceCallback)).not.toContain(inlineMessage);
    expect(messages(replaced)).not.toContain(evalMessage);
    expect(messages(filtered)).not.toContain(evalMessage);
    expect(messages(nestedSpread)).toContain(evalMessage);
  });

  it('leaves nested-mutated options unknown and does not credit a discarded helmet()', async () => {
    const mutated = await run({
      'src/app.ts':
        "import helmet from 'helmet';\nconst options = { hsts: { maxAge: 0 } };\noptions.hsts.maxAge = 63072000;\napp.use(helmet(options));\n",
    });
    const discarded = await run({
      'src/app.ts': "import helmet from 'helmet';\nhelmet();\n",
      'package.json': JSON.stringify({ dependencies: { express: '5.0.0', helmet: '8.0.0' } }),
    });

    expect(mutated.issues).toEqual([]);
    expect(messages(discarded)).toEqual(['Express app has helmet installed but never applies it']);
  });

  it('does not credit a frame-ancestors wildcard next to a computed source', async () => {
    const policy = (value: string): Record<string, string> => ({
      'src/middleware.ts': `export function middleware(response) {\n  response.headers.set('Content-Security-Policy', \`default-src 'self'; ${value}\`);\n}\n`,
    });
    const computed = await run(policy(`frame-ancestors * ${['$', '{parent}'].join('')}`));
    const empty = await run(policy('frame-ancestors'));

    expect(messages(computed)).toContain('Missing security header: X-Frame-Options');
    expect(messages(empty)).not.toContain('Missing security header: X-Frame-Options');
  });

  describe('PR mode', () => {
    const prContext = (
      changedFiles: ReadonlyArray<string>,
      diff: string,
      baseContents: Readonly<Record<string, string>>,
    ): Partial<AuditContext> => ({
      isPullRequestMode: true,
      getChangedFiles: () => Promise.resolve(changedFiles.map((file) => `/test/${file}`)),
      getDiff: () => Promise.resolve(diff),
      getPullRequestDiffBase: () =>
        Promise.resolve({ baseRef: 'main', headRef: 'HEAD', commit: 'abc', isMergeBase: true }),
      execCommandWithArgs: (_command, commandArguments) =>
        Promise.resolve(baseContents[(commandArguments[1] ?? '').replace('abc:./', '')] ?? ''),
    });

    it('attributes options applied by a changed call site to the PR', async () => {
      const app =
        "import helmet from 'helmet';\nconst options = { hsts: { maxAge: 60 } };\napp.use(helmet(options));\n";
      const result = await run(
        { 'src/app.ts': app },
        prContext(
          ['src/app.ts'],
          'diff --git a/src/app.ts b/src/app.ts\n@@ -3 +3 @@\n-app.use(helmet());\n+app.use(helmet(options));',
          { 'src/app.ts': app.replace('helmet(options)', 'helmet()') },
        ),
      );

      expect(result.issues).toEqual([
        expect.objectContaining({
          message: 'Strict-Transport-Security max-age is short (60 seconds)',
          line: 2,
          isIntroducedByChange: true,
        }),
      ]);
    });

    it('reports a header config renamed to an inactive name', async () => {
      const result = await run(
        { 'next.config.disabled': cleanNextConfig },
        prContext(
          ['next.config.disabled'],
          'diff --git a/next.config.js b/next.config.disabled\nsimilarity index 100%\nrename from next.config.js\nrename to next.config.disabled',
          { 'next.config.js': cleanNextConfig },
        ),
      );

      expect(result.issues).toHaveLength(4);
      expect(result.issues.every((issue) => issue.isIntroducedByChange === true)).toBe(true);
    });

    it('keeps header configs in public/ in scope', async () => {
      const result = await run(
        { 'public/_headers': '/*\n  X-Frame-Options: DENY\n' },
        prContext(
          ['public/_headers'],
          'diff --git a/public/_headers b/public/_headers\n@@ -1,2 +1,2 @@\n+  X-Frame-Options: DENY',
          { 'public/_headers': '/*\n  X-Frame-Options: SAMEORIGIN\n' },
        ),
      );

      expect(result.summary).not.toBe('No security header configuration changes in this PR.');
    });

    it('does not treat deleting a rewrites-only vercel.json as removing HSTS', async () => {
      const result = await run(
        {},
        prContext(
          ['vercel.json'],
          'diff --git a/vercel.json b/vercel.json\ndeleted file mode 100644\n@@ -1 +0,0 @@\n-{"rewrites": []}',
          { 'vercel.json': '{"rewrites": []}' },
        ),
      );

      expect(result.issues).toEqual([]);
    });
  });
});

describe('SecurityHeadersAspect seventh review follow-ups', () => {
  const evalMessage = "Content-Security-Policy allows eval() ('unsafe-eval')";
  const inlineMessage = "Content-Security-Policy allows inline scripts ('unsafe-inline')";

  it('does not read a helmet call inside a regular-expression literal', async () => {
    const result = await run({
      'src/app.ts': "import helmet from 'helmet';\nconst matcher = /helmet()/;\n",
      'package.json': JSON.stringify({ dependencies: { express: '5.0.0', helmet: '8.0.0' } }),
    });

    expect(messages(result)).toEqual(['Express app has helmet installed but never applies it']);
  });

  it('ignores declarations and assignments inside literals when resolving bindings', async () => {
    const reportUri = await run({
      'next.config.js': `const csp = "script-src 'unsafe-eval'; report-uri /report?csp=enforce";
module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: csp }] }] };`,
    });
    const example = await run({
      'next.config.js': `const help = "write const csp = ... to configure";
const csp = "script-src 'unsafe-eval'";
module.exports = { headers: async () => [{ source: '/(.*)', headers: [{ key: 'Content-Security-Policy', value: csp }] }] };`,
    });

    expect(messages(reportUri)).toContain(evalMessage);
    expect(messages(example)).toContain(evalMessage);
  });

  it('ignores the uncertainty of a repeated directive', async () => {
    const result = await run({
      'src/middleware.ts': `export function middleware(response) {
  response.headers.set('Content-Security-Policy', \`script-src 'unsafe-inline'; script-src ${['$', '{sources}'].join('')}\`);
}
`,
    });

    expect(messages(result)).toContain(inlineMessage);
  });

  it('resolves helmet options passed with a trailing comma', async () => {
    const result = await run({
      'src/app.ts':
        "import helmet from 'helmet';\nconst options = { contentSecurityPolicy: false };\napp.use(helmet(options,));\n",
    });

    expect(messages(result)).toEqual([
      'helmet is configured with `contentSecurityPolicy: false`, so Content-Security-Policy is not sent',
    ]);
  });

  it('does not credit frame-ancestors when another CSP may replace the one that has it', async () => {
    const result = await run({
      'src/app.ts': `import helmet from 'helmet';
app.use(helmet({ frameguard: false }));
app.use((req, res, next) => { res.setHeader('Content-Security-Policy', "default-src 'self'"); next(); });
`,
    });

    expect(messages(result)).toContain(
      'helmet is configured with `frameguard: false`, so X-Frame-Options is not sent',
    );
  });

  it('keeps deleted build output and gitignored files out of PR scope', async () => {
    const nginx = 'add_header Strict-Transport-Security "max-age=63072000";\n';
    const result = await run(
      {
        'src/app.ts': "import helmet from 'helmet';\napp.use(helmet());\n",
        '.gitignore': 'out/\n',
      },
      {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/test/dist/nginx.conf', '/test/out/nginx.conf']),
        getDiff: () =>
          Promise.resolve(
            ['dist', 'out']
              .map(
                (directory) =>
                  `diff --git a/${directory}/nginx.conf b/${directory}/nginx.conf\ndeleted file mode 100644\n@@ -1 +0,0 @@\n-${nginx}`,
              )
              .join('\n'),
          ),
        getPullRequestDiffBase: () =>
          Promise.resolve({ baseRef: 'main', headRef: 'HEAD', commit: 'abc', isMergeBase: true }),
        execCommandWithArgs: () => Promise.resolve(nginx),
      },
    );

    expect(result.summary).toBe('No security header configuration changes in this PR.');
  });
});

describe('SecurityHeadersAspect eighth review follow-ups', () => {
  it('ignores header entries of a Next.js config without a headers handler', async () => {
    const result = await run({
      'next.config.js': `const securityHeaders = [{ key: 'X-Frame-Options', value: 'DENY' }];
module.exports = { reactStrictMode: true };
`,
      'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
    });

    expect(messages(result)).toEqual(['Next.js project sends no security headers']);
  });

  it('does not credit CSP and Referrer-Policy defaults to helmet 3', async () => {
    const helmet3 = JSON.stringify({ dependencies: { express: '4.0.0', helmet: '^3.23.3' } });
    const defaults = await run({
      'src/app.ts': "import helmet from 'helmet';\napp.use(helmet());\n",
      'package.json': helmet3,
    });
    const configured = await run({
      'src/app.ts':
        "import helmet from 'helmet';\napp.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: [\"'self'\"] } }, referrerPolicy: { policy: 'no-referrer' } }));\n",
      'package.json': helmet3,
    });

    expect(messages(defaults)).toEqual([
      'Missing security header: Content-Security-Policy',
      'Missing security header: Referrer-Policy',
    ]);
    expect(messages(configured)).toEqual([]);
  });
});

describe('SecurityHeadersAspect ninth review follow-ups', () => {
  it('rejects an HSTS value that repeats a directive', () => {
    expect(analyzeStrictTransportSecurity('max-age=31536000; max-age=0')).toEqual(
      expect.objectContaining({
        message: 'Strict-Transport-Security repeats a directive, so browsers ignore it',
      }),
    );
    expect(analyzeStrictTransportSecurity('max-age=31536000; includeSubDomains')).toBeUndefined();
  });

  it('matches absolute project files against the project root in PR mode', async () => {
    const config = `module.exports = { async headers() { return [{ source: '/(.*)', headers: [
  { key: 'Content-Security-Policy', value: "script-src 'unsafe-eval'" },
] }]; } };
`;
    const result = await run(
      { 'next.config.js': config, '/elsewhere/project/next.config.js': config },
      {
        projectRoot: '/elsewhere/project',
        files: ['/elsewhere/project/next.config.js'],
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/elsewhere/project/next.config.js']),
      },
    );

    expect(result.summary).not.toBe('No security header configuration changes in this PR.');
    expect(messages(result)).toContain("Content-Security-Policy allows eval() ('unsafe-eval')");
  });

  it('attributes a weak policy to a PR that only renames its header key', async () => {
    const config = `module.exports = { async headers() { return [{ source: '/(.*)', headers: [
  {
    key: 'Content-Security-Policy',
    value: "script-src 'unsafe-eval'",
  },
] }]; } };
`;
    const result = await run(
      { 'next.config.js': config },
      {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/test/next.config.js']),
        getDiff: () =>
          Promise.resolve(
            [
              'diff --git a/next.config.js b/next.config.js',
              '@@ -3,1 +3,1 @@',
              "-    key: 'Content-Security-Policy-Report-Only',",
              "+    key: 'Content-Security-Policy',",
            ].join('\n'),
          ),
      },
    );

    const evalIssue = result.issues.find((issue) => issue.message.includes('unsafe-eval'));
    expect(evalIssue?.isIntroducedByChange).toBe(true);
  });

  it('does not take a literal headers array for a Next.js headers handler', async () => {
    const result = await run({
      'next.config.js':
        "module.exports = { headers: [{ key: 'X-Frame-Options', value: 'DENY' }] };\n",
      'package.json': JSON.stringify({ dependencies: { next: '15.0.0' } }),
    });

    expect(messages(result)).toEqual(['Next.js project sends no security headers']);
  });

  it('merges helmet defaults into written directives only where that helmet version does', async () => {
    const app =
      "import helmet from 'helmet';\napp.use(helmet({ contentSecurityPolicy: { directives: { imgSrc: [\"'self'\"] } } }));\n";
    const helmet4 = await run({
      'src/app.ts': app,
      'package.json': JSON.stringify({ dependencies: { express: '4.0.0', helmet: '^4.6.0' } }),
    });
    const helmet4WithDefaults = await run({
      'src/app.ts': app.replace('directives:', 'useDefaults: true, directives:'),
      'package.json': JSON.stringify({ dependencies: { express: '4.0.0', helmet: '^4.6.0' } }),
    });
    const helmet7 = await run({
      'src/app.ts': app,
      'package.json': JSON.stringify({ dependencies: { express: '4.0.0', helmet: '^7.1.0' } }),
    });

    const unrestricted = 'Content-Security-Policy has no `script-src` or `default-src`';
    const isUnrestricted = (result: AspectResult): boolean =>
      messages(result).some((message) => message.startsWith(unrestricted));
    expect(isUnrestricted(helmet4)).toBe(true);
    expect(isUnrestricted(helmet4WithDefaults)).toBe(false);
    expect(isUnrestricted(helmet7)).toBe(false);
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

  it('does not accept a malformed nonce as a reason to ignore unsafe-inline', () => {
    expect(
      analyzeContentSecurityPolicy("script-src 'unsafe-inline' 'nonce-not@base64'"),
    ).toHaveLength(1);
  });

  it('checks script-src-elem and script-src-attr next to script-src', () => {
    expect(analyzeContentSecurityPolicy("script-src 'self'; script-src-elem *")).toEqual([
      expect.objectContaining({
        message: 'Content-Security-Policy allows scripts from any origin (*)',
      }),
    ]);
    expect(
      analyzeContentSecurityPolicy("script-src 'self'; script-src-attr 'unsafe-inline'"),
    ).toEqual([expect.objectContaining({ severity: 'high' })]);
  });

  it('treats a wildcard host as any origin but not a wildcard subdomain', () => {
    expect(analyzeContentSecurityPolicy('script-src https://*:443/js')).toHaveLength(1);
    expect(analyzeContentSecurityPolicy('script-src https://*.example.com')).toEqual([]);
  });

  it('reports an unrestricted context when only one specialized directive exists', () => {
    expect(analyzeContentSecurityPolicy("script-src-attr 'none'")).toEqual([
      expect.objectContaining({ severity: 'medium' }),
    ]);
  });

  it('checks eval against script-src only, and wildcards against elements only', () => {
    expect(
      analyzeContentSecurityPolicy(
        "script-src 'self' 'unsafe-eval'; script-src-elem 'self'; script-src-attr 'none'",
      ),
    ).toEqual([
      expect.objectContaining({ message: "Content-Security-Policy allows eval() ('unsafe-eval')" }),
    ]);
    expect(analyzeContentSecurityPolicy("script-src 'self'; script-src-attr *")).toEqual([]);
  });

  it('reports unrestricted eval when only the specialized directives exist', () => {
    expect(analyzeContentSecurityPolicy("script-src-elem 'self'; script-src-attr 'none'")).toEqual([
      expect.objectContaining({ severity: 'medium' }),
    ]);
  });

  it("ignores host and scheme sources under 'strict-dynamic' with a nonce", () => {
    expect(
      analyzeContentSecurityPolicy("script-src 'nonce-YWJjMTIz' 'strict-dynamic' https:"),
    ).toEqual([]);
  });
});

describe('analyzeStrictTransportSecurity', () => {
  it('accepts a max-age of at least 180 days and flags a missing one', () => {
    expect(analyzeStrictTransportSecurity('max-age=31536000; includeSubDomains')).toBeUndefined();
    expect(analyzeStrictTransportSecurity('includeSubDomains')?.message).toBe(
      'Strict-Transport-Security has no max-age',
    );
    expect(analyzeStrictTransportSecurity('max-age=31536000ms')?.message).toBe(
      'Strict-Transport-Security has no max-age',
    );
    expect(analyzeStrictTransportSecurity('not-max-age=31536000')?.message).toBe(
      'Strict-Transport-Security has no max-age',
    );
    expect(analyzeStrictTransportSecurity('includeSubDomains; max-age="31536000"')).toBeUndefined();
  });
});
