import { describe, expect, it } from 'vitest';

import {
  analyzeNextjsFile,
  appRouterSegments,
  dynamicPageMetadataLayouts,
} from './nextjsPatternRules';
import { NextjsPatternsAspect } from './NextjsPatternsAspect';
import { createFakeAuditContext } from '../../testUtils/fakeAuditContext';
import { type AspectResult } from '../../types';

const aspect = new NextjsPatternsAspect();

const nextPackageJson = JSON.stringify({ dependencies: { next: '^15.0.0' } });

function run(fileContents: Readonly<Record<string, string>>): Promise<AspectResult> {
  return aspect.run(
    createFakeAuditContext({ fileContents: { 'package.json': nextPackageJson, ...fileContents } }),
  );
}

function messagesOf(relativePath: string, content: string): ReadonlyArray<string> {
  return analyzeNextjsFile(relativePath, content).map((finding) => finding.message);
}

const badClientComponent = `import { useState } from 'react';
'use client';

export function Counter() {
  const [count, setCount] = useState(0);
  return <button onClick={() => setCount(count + 1)}>{count}</button>;
}
`;

const badClientPage = `'use client';
import { readFileSync } from 'node:fs';
import { cookies } from 'next/headers';
import type { Stats } from 'node:fs';

export const metadata = { title: 'Dashboard' };

export default async function Dashboard() {
  const key = process.env.STRIPE_SECRET_KEY;
  const again = process.env.STRIPE_SECRET_KEY;
  const publicKey = process.env.NEXT_PUBLIC_STRIPE_KEY;
  const mode = process.env.NODE_ENV;
  return <img src="/logo.png" alt="Logo" />;
}
`;

const badServerPage = `export default async function Products() {
  const products = await fetch('https://api.example.com/products');
  const options = { headers: { accept: 'application/json' } };
  const prices = await fetch('https://api.example.com/prices', { headers: {} });
  const stock = await fetch('https://api.example.com/stock', options);
  return <ul>{String(products)}{String(prices)}{String(stock)}</ul>;
}
`;

const cleanServerPage = `import Image from 'next/image';

export const metadata = { title: 'Products' };

export default async function Products() {
  const products = await fetch('https://api.example.com/products', { cache: 'force-cache' });
  const prices = await fetch('https://api.example.com/prices', { next: { revalidate: 60 } });
  return <Image src="/hero.png" alt="Hero" width={800} height={400} />;
}
`;

const cleanClientComponent = `// A comment may precede the directive.
'use client';
import { useState } from 'react';
import type { Metadata } from 'next';

export function Counter(): JSX.Element {
  const [count, setCount] = useState(0);
  const key = process.env.NEXT_PUBLIC_ANALYTICS_KEY;
  return <button onClick={() => setCount(count + 1)}>{count}{key}</button>;
}
`;

describe('NextjsPatternsAspect', () => {
  it('flags a directive below imports, where Next.js ignores it', () => {
    expect(analyzeNextjsFile('components/Counter.tsx', badClientComponent)).toEqual([
      expect.objectContaining({
        severity: 'medium',
        message: '"use client" is not at the top of the file, so Next.js ignores it',
        line: 2,
      }),
    ]);
  });

  it('flags metadata exports, async components, server-only imports and server env in client components', () => {
    const findings = analyzeNextjsFile('app/dashboard/page.tsx', badClientPage);
    expect(findings.map(({ severity, message, line }) => ({ severity, message, line }))).toEqual([
      {
        severity: 'high',
        message: 'Client component imports server-only module "node:fs"',
        line: 2,
      },
      {
        severity: 'high',
        message: 'Client component imports server-only module "next/headers"',
        line: 3,
      },
      {
        severity: 'high',
        message:
          'Client component exports "metadata", which Next.js only allows in server components',
        line: 6,
      },
      {
        severity: 'high',
        message: 'Client component is an async function, which React does not support',
        line: 8,
      },
      {
        severity: 'medium',
        message:
          'Client component reads process.env.STRIPE_SECRET_KEY, which is undefined in the browser',
        line: 9,
      },
      {
        severity: 'medium',
        message:
          'Client component reads process.env.STRIPE_SECRET_KEY, which is undefined in the browser',
        line: 10,
      },
      { severity: 'low', message: '<img> is used instead of next/image', line: 13 },
    ]);
  });

  it('flags server fetch calls in the App Router without a caching strategy', () => {
    const findings = analyzeNextjsFile('src/app/products/page.tsx', badServerPage);
    expect(findings.map((finding) => finding.line)).toEqual([2, 4]);
    expect(findings[0]?.message).toBe('fetch() on the server has no caching strategy');
  });

  it('does not flag fetch outside the App Router, in client modules or with a segment config', () => {
    expect(messagesOf('lib/products.ts', badServerPage)).toEqual([]);
    expect(messagesOf('app/products/page.tsx', `'use server';\n${badServerPage}`)).toEqual([]);
    expect(
      messagesOf('app/products/page.tsx', `export const revalidate = 60;\n${badServerPage}`),
    ).toEqual([]);
    expect(
      messagesOf(
        'app/products/page.tsx',
        `export const dynamic = 'force-dynamic';\n${badServerPage}`,
      ),
    ).toEqual([]);
  });

  it('does not flag clean server and client components', () => {
    expect(messagesOf('app/products/page.tsx', cleanServerPage)).toEqual([]);
    expect(messagesOf('components/Counter.tsx', cleanClientComponent)).toEqual([]);
  });

  it('accepts <img> in ImageResponse files and e-mail templates', () => {
    const imageMarkup = 'export default function Image() { return <img src="/a.png" alt="" />; }\n';
    expect(messagesOf('app/opengraph-image.tsx', imageMarkup)).toEqual([]);
    expect(messagesOf('app/icon.tsx', imageMarkup)).toEqual([]);
    expect(
      messagesOf(
        'emails/Welcome.tsx',
        `import { Html } from '@react-email/components';\n${imageMarkup}`,
      ),
    ).toEqual([]);
    expect(messagesOf('components/Avatar.tsx', imageMarkup)).toEqual([
      '<img> is used instead of next/image',
    ]);
  });

  it('finds the App Router segments and the layouts that can hold dynamic metadata', () => {
    expect(appRouterSegments('app/page.tsx')).toEqual(['page.tsx']);
    expect(appRouterSegments('src/app/blog/page.tsx')).toEqual(['blog', 'page.tsx']);
    expect(appRouterSegments('pages/index.tsx')).toBeUndefined();
    expect(dynamicPageMetadataLayouts('app/blog/page.tsx')).toBeUndefined();
    expect(dynamicPageMetadataLayouts('app/blog/[slug]/edit/page.tsx')).toEqual([
      'app/blog/[slug]/edit/layout.tsx',
      'app/blog/[slug]/edit/layout.jsx',
      'app/blog/[slug]/edit/layout.ts',
      'app/blog/[slug]/edit/layout.js',
      'app/blog/[slug]/layout.tsx',
      'app/blog/[slug]/layout.jsx',
      'app/blog/[slug]/layout.ts',
      'app/blog/[slug]/layout.js',
    ]);
  });

  it('flags a dynamic route page without generateMetadata in itself or its segment layout', async () => {
    const page = 'export default function Post() { return null; }\n';
    const missing = await run({ 'app/blog/[slug]/page.tsx': page });
    expect(missing.issues).toEqual([
      expect.objectContaining({
        severity: 'low',
        filePath: 'app/blog/[slug]/page.tsx',
        message:
          'Dynamic route app/blog/[slug] has no generateMetadata, so all its pages share one title',
      }),
    ]);

    const inPage = await run({
      'app/blog/[slug]/page.tsx': `export async function generateMetadata() { return {}; }\n${page}`,
    });
    const inLayout = await run({
      'app/blog/[slug]/page.tsx': page,
      'app/blog/[slug]/layout.tsx':
        'export const generateMetadata = async () => ({});\nexport default function L({ children }) { return children; }\n',
    });
    const reExported = await run({
      'app/blog/[slug]/page.tsx': `export { generateMetadata } from './metadata';\n${page}`,
    });
    expect(inPage.issues).toEqual([]);
    expect(inLayout.issues).toEqual([]);
    expect(reExported.issues).toEqual([]);
  });

  it('reports a clean project and scores issues by density', async () => {
    const clean = await run({
      'app/products/page.tsx': cleanServerPage,
      'components/Counter.tsx': cleanClientComponent,
    });
    expect(clean.issues).toEqual([]);
    expect(clean.score).toBe(100);
    expect(clean.summary).toBe('No Next.js pattern issues found.');

    const bad = await run({ 'app/dashboard/page.tsx': badClientPage });
    expect(bad.issues).toHaveLength(7);
    expect(bad.score).toBeLessThan(100);
    expect(bad.summary).toBe('Found 7 Next.js pattern issue(s).');

    const empty = await run({});
    expect(empty.summary).toBe('No Next.js source files found.');
  });

  it('only scans the changed files in PR mode', async () => {
    const context = createFakeAuditContext({
      fileContents: {
        'package.json': nextPackageJson,
        'components/Counter.tsx': badClientComponent,
        'components/Avatar.tsx': cleanClientComponent,
        '/test/components/Avatar.tsx': cleanClientComponent,
        '/test/components/Counter.tsx': badClientComponent,
      },
      overrides: {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/test/components/Avatar.tsx']),
      },
    });
    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });
});

describe('NextjsPatternsAspect review follow-ups', () => {
  it('skips projects without a next dependency, however the aspect was selected', async () => {
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: {
          'package.json': JSON.stringify({ dependencies: { react: '^19.0.0' } }),
          'components/Avatar.tsx': '<img src="/a.png" alt="" />;\n',
        },
      }),
    );
    expect(result.issues).toEqual([]);
    expect(result.summary).toBe('Not a Next.js project; skipped.');
  });

  it('scans route segments named like tooling folders, but not those folders elsewhere', async () => {
    const markup = 'export default function Page() { return <img src="/a.png" alt="" />; }\n';
    const result = await run({
      'app/docs/[slug]/page.tsx': `export async function generateMetadata() { return {}; }\n${markup}`,
      'src/app/config/page.jsx': markup,
      'scripts/preview.tsx': markup,
      'docs/Example.tsx': markup,
    });
    expect(result.issues.map((issue) => issue.filePath)).toEqual([
      'app/docs/[slug]/page.tsx',
      'src/app/config/page.jsx',
    ]);
  });

  it('flags re-exported and aliased metadata in client components', () => {
    expect(
      messagesOf('app/a/page.tsx', `'use client';\nexport { metadata } from './metadata';\n`),
    ).toEqual([
      'Client component exports "metadata", which Next.js only allows in server components',
    ]);
    expect(
      messagesOf(
        'app/a/page.tsx',
        `'use client';\nconst buildMetadata = () => ({});\nexport { buildMetadata as generateMetadata };\nexport type { Metadata } from 'next';\n`,
      ),
    ).toEqual([
      'Client component exports "generateMetadata", which Next.js only allows in server components',
    ]);
  });

  it('flags async default exports written as arrows or through a local binding', () => {
    const asyncMessage = 'Client component is an async function, which React does not support';
    expect(
      messagesOf('app/a/page.tsx', `'use client';\nexport default async () => null;\n`),
    ).toEqual([asyncMessage]);
    expect(
      messagesOf(
        'app/a/page.tsx',
        `'use client';\nconst Page = async () => null;\nexport default Page;\n`,
      ),
    ).toEqual([asyncMessage]);
    expect(
      messagesOf(
        'app/a/page.tsx',
        `'use client';\nasync function Page() { return null; }\nexport { Page as default };\n`,
      ),
    ).toEqual([asyncMessage]);
    expect(
      messagesOf(
        'app/a/page.tsx',
        `'use client';\nconst Page = () => null;\nexport default Page;\n`,
      ),
    ).toEqual([]);
  });

  it('allows type-only import specifiers and flags require() and import() of server modules', () => {
    expect(
      messagesOf('components/A.tsx', `'use client';\nimport { type Stats } from 'node:fs';\n`),
    ).toEqual([]);
    expect(
      messagesOf(
        'components/A.tsx',
        `'use client';\nimport { type Stats, statSync } from 'node:fs';\n`,
      ),
    ).toEqual(['Client component imports server-only module "node:fs"']);
    expect(
      messagesOf(
        'components/A.tsx',
        `'use client';\nconst fs = require('fs');\nconst load = () => import('node:fs');\n`,
      ),
    ).toEqual([
      'Client component imports server-only module "fs"',
      'Client component imports server-only module "node:fs"',
    ]);
  });

  it('accepts variables next.config exposes through env', async () => {
    const result = await run({
      'next.config.mjs': "export default { env: { BUILD_LABEL: 'dev', 'RELEASE': '1' } };\n",
      'components/Label.tsx':
        "'use client';\nexport function Label() { return <span>{process.env.BUILD_LABEL}{process.env.RELEASE}{process.env.SECRET}</span>; }\n",
    });
    expect(result.issues.map((issue) => issue.message)).toEqual([
      'Client component reads process.env.SECRET, which is undefined in the browser',
    ]);
  });

  it('flags <img> in JavaScript files with JSX', () => {
    expect(
      messagesOf(
        'app/page.js',
        'export default function Page() { return <img src="/a.png" />; }\n',
      ),
    ).toEqual(['<img> is used instead of next/image']);
  });

  it('accepts caching set by an enclosing layout', async () => {
    const page = "export default async function Page() { await fetch('https://a.example'); }\n";
    const configured = await run({
      'app/layout.tsx': "export const dynamic = 'force-dynamic';\n",
      'app/shop/page.tsx': page,
    });
    const unconfigured = await run({
      'app/layout.tsx': 'export default function Root() { return null; }\n',
      'app/shop/page.tsx': page,
    });
    expect(configured.issues).toEqual([]);
    expect(unconfigured.issues.map((issue) => issue.message)).toEqual([
      'fetch() on the server has no caching strategy',
    ]);
  });

  it('only exempts fetches inside a real "use cache" scope', () => {
    const content = `// TODO: use cache
async function cached() {
  'use cache';
  return fetch('https://a.example');
}
async function live() {
  return fetch('https://b.example');
}
export default async function Page() { return [await cached(), await live()]; }
`;
    expect(analyzeNextjsFile('app/page.tsx', content).map((finding) => finding.line)).toEqual([7]);
    expect(messagesOf('app/page.tsx', `'use cache';\n${content}`)).toEqual([]);
  });

  it('reads generateMetadata from runtime exports, not comments or other aliases', async () => {
    const page = 'export default function Post() { return null; }\n';
    const commented = await run({
      'app/blog/[slug]/page.tsx': `// export async function generateMetadata() {}\n${page}`,
    });
    const aliasedAway = await run({
      'app/blog/[slug]/page.tsx': `function generateMetadata() { return {}; }\nexport { generateMetadata as helper };\n${page}`,
    });
    const secondBinding = await run({
      'app/blog/[slug]/page.tsx': `export const revalidate = 60, generateMetadata = async () => ({});\n${page}`,
    });
    expect(commented.issues).toHaveLength(1);
    expect(aliasedAway.issues).toHaveLength(1);
    expect(secondBinding.issues).toEqual([]);
  });
});

/** Runs the aspect in PR mode on `components/Panel.tsx` with the given content and diff. */
function runPanelWithDiff(content: string, diff: string): Promise<AspectResult> {
  return aspect.run(
    createFakeAuditContext({
      fileContents: {
        'package.json': nextPackageJson,
        'components/Panel.tsx': content,
        '/test/components/Panel.tsx': content,
      },
      overrides: {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/test/components/Panel.tsx']),
        getDiff: () => Promise.resolve(diff),
      },
    }),
  );
}

describe('NextjsPatternsAspect second review follow-ups', () => {
  it('marks client-boundary findings as introduced when the PR added "use client"', async () => {
    const component = `'use client';
import { readFileSync } from 'node:fs';
export default function Panel() { return <img src="/a.png" alt="" />; }
`;
    const diffAddingDirective = [
      'diff --git a/components/Panel.tsx b/components/Panel.tsx',
      '--- a/components/Panel.tsx',
      '+++ b/components/Panel.tsx',
      '@@ -0,0 +1,1 @@',
      "+'use client';",
      '',
    ].join('\n');

    const added = await runPanelWithDiff(component, diffAddingDirective);
    expect(
      added.issues.map(({ message, isIntroducedByChange }) => ({ message, isIntroducedByChange })),
    ).toEqual([
      {
        message: 'Client component imports server-only module "node:fs"',
        isIntroducedByChange: true,
      },
      { message: '<img> is used instead of next/image', isIntroducedByChange: undefined },
    ]);
    const unchanged = await runPanelWithDiff(component, '');
    expect(unchanged.issues.every((issue) => issue.isIntroducedByChange === undefined)).toBe(true);
  });

  it('only reads env from the exported configuration', async () => {
    const component =
      "'use client';\nexport function A() { return <span>{process.env.SECRET}{process.env.LABEL}</span>; }\n";
    const result = await run({
      'next.config.mjs': `const serverOptions = { env: { SECRET: 'x' } };
const nextConfig = { env: { LABEL: 'y' }, nested: { env: { SECRET: 'z' } } };
export default withBundleAnalyzer(nextConfig satisfies object);
`,
      'components/A.tsx': component,
    });
    expect(result.issues.map((issue) => issue.message)).toEqual([
      'Client component reads process.env.SECRET, which is undefined in the browser',
    ]);
    const commonJs = await run({
      'next.config.js': "module.exports = { env: { SECRET: 'x', LABEL: 'y' } };\n",
      'components/A.tsx': component,
    });
    expect(commonJs.issues).toEqual([]);
  });

  it('does not apply layout segment config to Route Handlers', async () => {
    const result = await run({
      'app/layout.tsx': "export const dynamic = 'force-dynamic';\n",
      'app/api/products/route.ts':
        "export async function GET() { return fetch('https://a.example'); }\n",
      'app/shop/page.tsx':
        "export default async function P() { await fetch('https://b.example'); }\n",
    });
    expect(result.issues.map((issue) => issue.filePath)).toEqual(['app/api/products/route.ts']);
  });

  it('reads each layout once per run, however many files share it', async () => {
    const reads: Array<string> = [];
    const files: Record<string, string> = { 'package.json': nextPackageJson };
    for (const name of ['a', 'b', 'c']) {
      files[`app/shop/item/${name}.tsx`] = 'export const x = 1;\n';
    }
    const context = createFakeAuditContext({ fileContents: files });
    const readFile = context.readFile.bind(context);
    const counted = {
      ...context,
      readFile: (file: string): Promise<string> => {
        reads.push(file);
        return readFile(file);
      },
    };
    await aspect.run(counted);
    const layoutReads = reads.filter((file) => file.includes('layout.'));
    expect(layoutReads).toHaveLength(new Set(layoutReads).size);
    expect(layoutReads).toHaveLength(12);
  });

  it('flags value re-exports of server-only modules, but not type re-exports', () => {
    expect(
      messagesOf(
        'components/A.tsx',
        "'use client';\nexport { readFileSync } from 'node:fs';\nexport * from 'server-only';\nexport type { Stats } from 'node:fs';\nexport { type Dirent } from 'fs';\n",
      ),
    ).toEqual([
      'Client component imports server-only module "node:fs"',
      'Client component imports server-only module "server-only"',
    ]);
  });

  it('flags bracket reads of server environment variables', () => {
    expect(
      messagesOf(
        'components/A.tsx',
        "'use client';\nconst a = process.env['STRIPE_SECRET_KEY'];\nconst b = process.env['NEXT_PUBLIC_KEY'];\n",
      ),
    ).toEqual([
      'Client component reads process.env.STRIPE_SECRET_KEY, which is undefined in the browser',
    ]);
  });

  it('exempts fetches inside inline Server Actions only', () => {
    const content = `export default async function Page() {
  async function save() {
    'use server';
    await fetch('https://a.example', { method: 'POST' });
  }
  await fetch('https://b.example');
  return save;
}
`;
    expect(analyzeNextjsFile('app/page.tsx', content).map((finding) => finding.line)).toEqual([6]);
  });
});

describe('NextjsPatternsAspect third review follow-ups', () => {
  const component = `'use client';
import { readFileSync } from 'node:fs';
export default function Panel() { return null; }
`;

  it('keeps line-based classification when the PR only restyles an existing directive', async () => {
    const quoteEdit = await runPanelWithDiff(
      component,
      [
        'diff --git a/components/Panel.tsx b/components/Panel.tsx',
        '--- a/components/Panel.tsx',
        '+++ b/components/Panel.tsx',
        '@@ -1,2 +1,2 @@',
        '-"use client"',
        "+'use client';",
        " import { readFileSync } from 'node:fs';",
        '',
      ].join('\n'),
    );
    expect(quoteEdit.issues.map((issue) => issue.isIntroducedByChange)).toEqual([undefined]);

    const replacedOtherDirective = await runPanelWithDiff(
      component,
      [
        'diff --git a/components/Panel.tsx b/components/Panel.tsx',
        '--- a/components/Panel.tsx',
        '+++ b/components/Panel.tsx',
        '@@ -1,2 +1,2 @@',
        "-'use strict';",
        "+'use client';",
        " import { readFileSync } from 'node:fs';",
        '',
      ].join('\n'),
    );
    expect(replacedOtherDirective.issues.map((issue) => issue.isIntroducedByChange)).toEqual([
      true,
    ]);
  });

  it('reads env from function configurations', async () => {
    const reader =
      "'use client';\nexport function A() { return <span>{process.env.BUILD_LABEL}</span>; }\n";
    const configs = [
      "export default () => ({ env: { BUILD_LABEL: 'dev' } });\n",
      "export default async function config(phase) { if (phase) {} return { env: { BUILD_LABEL: 'dev' } }; }\n",
      "function config() { return { env: { BUILD_LABEL: 'dev' } }; }\nmodule.exports = config;\n",
      "const config = async () => ({ env: { BUILD_LABEL: 'dev' } });\nexport default config;\n",
    ];
    for (const config of configs) {
      const result = await run({ 'next.config.mjs': config, 'components/A.tsx': reader });
      expect(result.issues, config).toEqual([]);
    }
  });
});

describe('NextjsPatternsAspect client reachability through imports', () => {
  const panel = `'use client';
import { loadConfig } from '../lib/config';
import { formatPrice } from '@/lib/format';
import type { Settings } from '../lib/types';
import { saveOrder } from '../app/actions';
export function Panel() {
  return <form action={saveOrder}>{loadConfig()}{formatPrice(1)}</form>;
}
`;
  const projectFiles: Readonly<Record<string, string>> = {
    'tsconfig.json': JSON.stringify({
      compilerOptions: { baseUrl: '.', paths: { '@/*': ['./*'] } },
    }),
    'components/Panel.tsx': panel,
    'lib/config.ts': `import { readFileSync } from 'node:fs';
export function loadConfig() { return readFileSync('a', 'utf8') + process.env.SECRET; }
`,
    'lib/format.ts': `import { currency } from './currency';
export default async function loadRates() { return fetch('https://rates.example'); }
export function formatPrice(value: number) { return currency + value; }
`,
    'lib/currency.ts': "export const currency = process.env.CURRENCY_SECRET ?? 'EUR';\n",
    'lib/types.ts':
      "import { readFileSync } from 'node:fs';\nexport type Settings = ReturnType<typeof readFileSync>;\n",
    'app/actions.ts': `'use server';
import { readFileSync } from 'node:fs';
import { storeOrder } from '../lib/orderStore';
export async function saveOrder() { return storeOrder(readFileSync('orders')); }
`,
    // Only a Server Action imports it: the "use server" cutoff keeps it out of the client bundle.
    'lib/orderStore.ts':
      'export function storeOrder(order: unknown) { return [order, process.env.ORDER_SECRET]; }\n',
    'app/shop/page.tsx': `import { loadConfig } from '../../lib/config';
export default async function Shop() { await fetch('https://shop.example'); return loadConfig(); }
`,
  };

  it('applies the import-safe client checks to modules a client component pulls in', async () => {
    const result = await run(projectFiles);
    expect(result.issues.map(({ filePath, message }) => ({ filePath, message }))).toEqual([
      {
        filePath: 'lib/config.ts',
        message:
          'Module imported into the client bundle by components/Panel.tsx imports server-only module "node:fs"',
      },
      {
        filePath: 'lib/config.ts',
        message:
          'Module imported into the client bundle by components/Panel.tsx reads process.env.SECRET, which is undefined in the browser',
      },
      {
        filePath: 'lib/currency.ts',
        message:
          'Module imported into the client bundle by components/Panel.tsx reads process.env.CURRENCY_SECRET, which is undefined in the browser',
      },
      { filePath: 'app/shop/page.tsx', message: 'fetch() on the server has no caching strategy' },
    ]);
  });

  it('does not treat a client-reachable module under app/ as a server fetch module', async () => {
    const result = await run({
      'app/shop/Cart.tsx':
        "'use client';\nimport { loadCart } from './cartApi';\nexport function Cart() { loadCart(); return null; }\n",
      'app/shop/cartApi.ts': "export function loadCart() { return fetch('/api/cart'); }\n",
    });
    expect(result.issues).toEqual([]);
  });

  it('follows unchanged client components to a helper the PR changed', async () => {
    const helper = "import 'server-only';\nexport const x = 1;\n";
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: {
          'package.json': nextPackageJson,
          'components/Badge.tsx':
            "'use client';\nimport { x } from '../lib/helper';\nexport const Badge = () => x;\n",
          'lib/helper.ts': helper,
          '/test/lib/helper.ts': helper,
        },
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/lib/helper.ts']),
        },
      }),
    );
    expect(result.issues.map(({ filePath, message }) => ({ filePath, message }))).toEqual([
      {
        filePath: 'lib/helper.ts',
        message:
          'Module imported into the client bundle by components/Badge.tsx imports server-only module "server-only"',
      },
    ]);
  });
});

describe('NextjsPatternsAspect client reachability review follow-ups', () => {
  const clientImporting = (specifier: string): string =>
    `'use client';\nimport { value } from '${specifier}';\nexport const Widget = () => value;\n`;
  const secretHelper = 'export const value = process.env.SECRET;\n';
  const secretMessage =
    'Module imported into the client bundle by components/Widget.tsx reads process.env.SECRET, which is undefined in the browser';

  it('reads each file once, whichever path form the inventory and the diff use', async () => {
    const reads: Array<string> = [];
    const files: Record<string, string> = {
      'package.json': nextPackageJson,
      'components/Widget.tsx': clientImporting('../lib/value'),
      'lib/value.ts': secretHelper,
      'app/page.tsx': 'export default function Page() { return null; }\n',
    };
    const context = createFakeAuditContext({
      fileContents: files,
      overrides: {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/test/lib/value.ts']),
      },
    });
    const readFile = context.readFile.bind(context);
    const result = await aspect.run({
      ...context,
      readFile: (file: string): Promise<string> => {
        reads.push(file);
        return readFile(file);
      },
    });
    expect(result.issues.map((issue) => issue.message)).toEqual([secretMessage]);
    const sourceReads = reads.filter((file) => /^(?:app|components|lib)\//u.test(file));
    expect(sourceReads.toSorted((left, right) => left.localeCompare(right))).toEqual([
      'app/page.tsx',
      'components/Widget.tsx',
      'lib/value.ts',
    ]);
  });

  it('resolves aliases from an extended tsconfig and from jsconfig.json', async () => {
    const extended = await run({
      'tsconfig.json': JSON.stringify({ extends: './tsconfig.base' }),
      'tsconfig.base.json': JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
      'components/Widget.tsx': clientImporting('@/lib/value'),
      'src/lib/value.ts': secretHelper,
    });
    expect(extended.issues.map((issue) => issue.message)).toEqual([secretMessage]);
    const javaScript = await run({
      'jsconfig.json': JSON.stringify({
        compilerOptions: { baseUrl: 'src', paths: { '~/*': ['*'] } },
      }),
      'components/Widget.tsx': clientImporting('~/lib/value'),
      'src/lib/value.js': secretHelper,
    });
    expect(javaScript.issues.map((issue) => issue.message)).toEqual([secretMessage]);
  });

  it('walks through modules the scan leaves out, such as config/ and .cjs files', async () => {
    const result = await run({
      'components/Widget.tsx': clientImporting('../src/config/bridge'),
      'src/config/bridge.ts': "export { value } from './legacy.cjs';\n",
      'src/config/legacy.cjs': "module.exports = require('../../lib/value');\n",
      'lib/value.ts': secretHelper,
      'src/config/client.test.tsx': "'use client';\nimport 'server-only';\n",
    });
    expect(result.issues.map(({ filePath, message }) => ({ filePath, message }))).toEqual([
      { filePath: 'lib/value.ts', message: secretMessage },
    ]);
  });

  it('keeps the server fetch check for a helper both the client and a server page import', async () => {
    const result = await run({
      'app/shop/Cart.tsx':
        "'use client';\nimport { loadCart } from './cartApi';\nexport function Cart() { loadCart(); return null; }\n",
      'app/shop/cartApi.ts':
        "export function loadCart() { return fetch('https://cart.example'); }\n",
      'app/shop/page.tsx':
        "import { loadCart } from './cartApi';\nexport default async function Page() { await loadCart(); return null; }\n",
    });
    expect(result.issues.map(({ filePath, message }) => ({ filePath, message }))).toEqual([
      { filePath: 'app/shop/cartApi.ts', message: 'fetch() on the server has no caching strategy' },
    ]);
  });

  it('does not follow imports TypeScript elides, unless verbatimModuleSyntax keeps them', async () => {
    const files = {
      'components/Widget.tsx': `'use client';
import { Session } from '../lib/auth';
import '../lib/polyfill';
export function Widget(props: { session: Session }) { return props.session ? null : null; }
`,
      'lib/auth.ts':
        "import { cookies } from 'next/headers';\nexport interface Session { id: string }\nexport const read = cookies;\n",
      'lib/polyfill.ts': 'export const flag = process.env.SECRET;\n',
    };
    const elided = await run(files);
    expect(elided.issues.map((issue) => issue.filePath)).toEqual(['lib/polyfill.ts']);
    const verbatim = await run({
      ...files,
      'tsconfig.json': JSON.stringify({ compilerOptions: { verbatimModuleSyntax: true } }),
    });
    expect(verbatim.issues.map((issue) => issue.filePath)).toEqual([
      'lib/auth.ts',
      'lib/polyfill.ts',
    ]);
  });

  it('opts out of sampling, since a sample can drop the client entry of a helper', () => {
    expect((aspect as { readonly canBeSampled?: boolean }).canBeSampled).toBeUndefined();
  });
});

describe('NextjsPatternsAspect client reachability second review follow-ups', () => {
  const issuesOf = (
    result: AspectResult,
  ): ReadonlyArray<{ filePath: string | undefined; message: string }> =>
    result.issues.map(({ filePath, message }) => ({ filePath, message }));

  it('restarts the client walk at a "use client" module the scan leaves out', async () => {
    const result = await run({
      'components/Shell.tsx':
        "'use client';\nimport { Bridge } from '../src/config/bridge';\nexport const Shell = () => Bridge;\n",
      'src/config/bridge.ts':
        "'use client';\nimport { value } from '../../lib/value';\nexport const Bridge = value;\n",
      'lib/value.ts': 'export const value = process.env.SECRET;\n',
    });
    expect(issuesOf(result)).toEqual([
      {
        filePath: 'lib/value.ts',
        message:
          'Module imported into the client bundle by src/config/bridge.ts reads process.env.SECRET, which is undefined in the browser',
      },
    ]);
  });

  it('treats Server Action modules as server roots for shared helpers', async () => {
    const result = await run({
      'app/shop/Cart.tsx':
        "'use client';\nimport { loadCart } from './cartApi';\nexport function Cart() { loadCart(); return null; }\n",
      'app/shop/actions.ts':
        "'use server';\nimport { loadCart } from './cartApi';\nexport async function refresh() { return loadCart(); }\n",
      'app/shop/cartApi.ts':
        "export function loadCart() { return fetch('https://cart.example'); }\n",
    });
    expect(issuesOf(result)).toEqual([
      { filePath: 'app/shop/cartApi.ts', message: 'fetch() on the server has no caching strategy' },
    ]);
  });

  it('skips the project walk when a PR changes no file it reports on', async () => {
    const reads: Array<string> = [];
    const context = createFakeAuditContext({
      fileContents: {
        'package.json': nextPackageJson,
        'README.md': '# Docs\n',
        'components/Widget.tsx': "'use client';\nexport const Widget = () => null;\n",
      },
      overrides: {
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(['/test/README.md']),
      },
    });
    const readFile = context.readFile.bind(context);
    await aspect.run({
      ...context,
      readFile: (file: string): Promise<string> => {
        reads.push(file);
        return readFile(file);
      },
    });
    expect(reads).not.toContain('components/Widget.tsx');
  });

  it('does not count type-only exports, property names or shadowed names as value uses', async () => {
    const auth =
      "import { cookies } from 'next/headers';\nexport interface Session { id: string }\nexport const read = cookies;\n";
    const shapes = [
      "import { Session } from '../lib/auth';\nexport type { Session };\n",
      "import { Session } from '../lib/auth';\nexport { type Session };\n",
      "import { Session } from '../lib/auth';\nexport const pick = (props: { Session: number }): number => props.Session;\nexport const named = { Session: 1 };\n",
      "import { Session } from '../lib/auth';\nexport function local(Session: number): number { return Session; }\nexport const typed: Session | undefined = undefined;\n",
    ];
    for (const shape of shapes) {
      const result = await run({
        'components/Widget.tsx': `'use client';\n${shape}`,
        'lib/auth.ts': auth,
      });
      expect(result.issues, shape).toEqual([]);
    }
  });

  it('only flags the imports a reached helper keeps after emit', async () => {
    const result = await run({
      'components/Widget.tsx':
        "'use client';\nimport { size } from '../lib/size';\nimport { Stats } from 'node:fs';\nexport const Widget = () => size;\n",
      'lib/size.ts':
        "import { Stats } from 'node:fs';\nexport const size = (stats?: Stats): number => stats?.size ?? 0;\n",
    });
    expect(issuesOf(result)).toEqual([
      {
        filePath: 'components/Widget.tsx',
        message: 'Client component imports server-only module "node:fs"',
      },
    ]);
  });

  it('keeps the side-effect edge of an inline type import under verbatimModuleSyntax', async () => {
    const files = {
      'components/Widget.tsx':
        "'use client';\nimport { type Session } from '../lib/auth';\nexport const Widget = (props: { session?: Session }) => props.session;\n",
      'lib/auth.ts': "import 'server-only';\nexport interface Session { id: string }\n",
    };
    const elided = await run(files);
    expect(elided.issues).toEqual([]);
    const verbatim = await run({
      ...files,
      'tsconfig.json': JSON.stringify({ compilerOptions: { verbatimModuleSyntax: true } }),
    });
    expect(verbatim.issues.map((issue) => issue.filePath)).toEqual(['lib/auth.ts']);
  });
});

describe('NextjsPatternsAspect client reachability third review follow-ups', () => {
  const issuesOf = (
    result: AspectResult,
  ): ReadonlyArray<{ filePath: string | undefined; message: string }> =>
    result.issues.map(({ filePath, message }) => ({ filePath, message }));
  const secretValue = 'export const value = process.env.SECRET;\n';

  it('finds a "use client" bridge the scan leaves out when only a page imports it', async () => {
    const result = await run({
      'app/page.tsx':
        "import { Bridge } from '../src/config/bridge';\nexport default function Page() { return <Bridge />; }\n",
      'src/config/bridge.tsx':
        "'use client';\nimport { value } from '../../lib/value';\nexport const Bridge = () => <span>{value}</span>;\n",
      'lib/value.ts': secretValue,
    });
    expect(issuesOf(result)).toEqual([
      {
        filePath: 'lib/value.ts',
        message:
          'Module imported into the client bundle by src/config/bridge.tsx reads process.env.SECRET, which is undefined in the browser',
      },
    ]);
  });

  it('treats a Server Action module only a client component reaches as a server root', async () => {
    const result = await run({
      'components/Form.tsx':
        "'use client';\nimport { save } from '../src/config/actions';\nimport { load } from '../app/lib/load';\nexport const Form = () => <form action={save}>{String(load)}</form>;\n",
      'src/config/actions.ts':
        "'use server';\nimport { load } from '../../app/lib/load';\nexport async function save() { return load(); }\n",
      'app/lib/load.ts': "export function load() { return fetch('https://api.example'); }\n",
    });
    expect(issuesOf(result)).toEqual([
      { filePath: 'app/lib/load.ts', message: 'fetch() on the server has no caching strategy' },
    ]);
  });

  it('does not count intrinsic JSX tags or attribute names as uses of an import', async () => {
    const helper =
      "import 'server-only';\nexport type input = string;\nexport type label = string;\nexport const Field = () => null;\n";
    const usesOnlyTags = await run({
      'components/Form.tsx':
        "'use client';\nimport { input, label } from '../lib/field';\nexport const Form = (props: { value: input }) => <input label={props.value} />;\n",
      'lib/field.ts': helper,
    });
    expect(usesOnlyTags.issues).toEqual([]);
    const usesComponent = await run({
      'components/Form.tsx':
        "'use client';\nimport { Field } from '../lib/field';\nexport const Form = () => <Field />;\n",
      'lib/field.ts': helper,
    });
    expect(usesComponent.issues.map((issue) => issue.filePath)).toEqual(['lib/field.ts']);
    const usesMemberTag = await run({
      'components/Form.tsx':
        "'use client';\nimport * as fields from '../lib/field';\nexport const Form = () => <fields.Field />;\n",
      'lib/field.ts': helper,
    });
    expect(usesMemberTag.issues.map((issue) => issue.filePath)).toEqual(['lib/field.ts']);
  });

  it('honours enum, hoisted var and computed-name scoping when deciding import elision', async () => {
    const helper = "import 'server-only';\nexport type Status = string;\nexport const key = 'k';\n";
    const component = (body: string, imports: string): string =>
      `'use client';\nimport { ${imports} } from '../lib/status';\n${body}\nexport const View = () => null;\n`;
    const shadowedByEnum = await run({
      'components/View.tsx': component(
        'export function local(): number { enum Status { Ready } return Status.Ready; }',
        'Status',
      ),
      'lib/status.ts': helper,
    });
    expect(shadowedByEnum.issues).toEqual([]);
    const shadowedByVariable = await run({
      'components/View.tsx': component(
        'export function local(): unknown { if (Math.random()) { var Status = 1; } return Status; }',
        'Status',
      ),
      'lib/status.ts': helper,
    });
    expect(shadowedByVariable.issues).toEqual([]);
    const computedName = await run({
      'components/View.tsx': component(
        'export const handlers = { [key](key: string): string { return key; } };',
        'key',
      ),
      'lib/status.ts': helper,
    });
    expect(computedName.issues.map((issue) => issue.filePath)).toEqual(['lib/status.ts']);
  });

  it('resolves an alias a monorepo root config defines back into the project', async () => {
    const result = await aspect.run(
      createFakeAuditContext({
        fileContents: {
          'package.json': nextPackageJson,
          'tsconfig.json': JSON.stringify({ extends: '../../tsconfig.base.json' }),
          '../../tsconfig.base.json': JSON.stringify({
            compilerOptions: { baseUrl: '.', paths: { '@web/*': ['apps/web/src/*'] } },
          }),
          'components/Widget.tsx':
            "'use client';\nimport { value } from '@web/value';\nexport const Widget = () => value;\n",
          'src/value.ts': secretValue,
        },
        files: ['package.json', 'tsconfig.json', 'components/Widget.tsx', 'src/value.ts'],
        projectRoot: '/repo/apps/web',
      }),
    );
    expect(result.issues.map((issue) => issue.filePath)).toEqual(['src/value.ts']);
  });
});

describe('NextjsPatternsAspect client reachability fourth review follow-ups', () => {
  const helper = "import 'server-only';\nexport type value = string;\nexport const value = 1;\n";

  it('follows a directory require with a trailing slash to its index module', async () => {
    const result = await run({
      'components/Widget.jsx':
        "'use client';\nconst { value } = require('../lib/');\nexport const Widget = () => value;\n",
      'lib/index.js': 'exports.value = process.env.SECRET;\n',
    });
    expect(result.issues.map((issue) => issue.filePath)).toEqual(['lib/index.js']);
  });

  it('reports a client-reachable CommonJS helper, in a full audit and in PR mode', async () => {
    const files = {
      'package.json': nextPackageJson,
      'components/Widget.jsx':
        "'use client';\nconst { read } = require('../lib/helper.cjs');\nexport const Widget = () => read;\n",
      'lib/helper.cjs': "const fs = require('node:fs');\nexports.read = fs.readFileSync;\n",
      'lib/unrelated.cjs': "const fs = require('node:fs');\nexports.read = fs.readFileSync;\n",
    };
    const fullAudit = await aspect.run(createFakeAuditContext({ fileContents: files }));
    expect(fullAudit.issues.map((issue) => issue.filePath)).toEqual(['lib/helper.cjs']);
    const pullRequest = await aspect.run(
      createFakeAuditContext({
        fileContents: { ...files, '/test/lib/helper.cjs': files['lib/helper.cjs'] },
        overrides: {
          isPullRequestMode: true,
          getChangedFiles: () => Promise.resolve(['/test/lib/helper.cjs']),
        },
      }),
    );
    expect(pullRequest.issues.map((issue) => issue.filePath)).toEqual(['lib/helper.cjs']);
  });

  it('treats switch clauses as one scope and parameter defaults as outside the body', async () => {
    const component = (body: string): string =>
      `'use client';\nimport { value } from '../lib/value';\n${body}\nexport const View = () => null;\n`;
    const switchShadowed = await run({
      'components/View.tsx': component(
        'export function pick(mode: number): unknown { switch (mode) { case 0: const value = 1; case 1: return value; } return 0; }',
      ),
      'lib/value.ts': helper,
    });
    expect(switchShadowed.issues).toEqual([]);
    const parameterDefault = await run({
      'components/View.tsx': component(
        'export function load(option = value): unknown { var value = 1; return [option, value]; }',
      ),
      'lib/value.ts': helper,
    });
    expect(parameterDefault.issues.map((issue) => issue.filePath)).toEqual(['lib/value.ts']);
  });
});

describe('NextjsPatternsAspect client reachability fifth review follow-ups', () => {
  it('reports a reached CommonJS module that declares "use client" itself', async () => {
    const result = await run({
      'components/Widget.jsx':
        "'use client';\nconst { read } = require('../lib/bridge.cjs');\nexport const Widget = () => read;\n",
      'lib/bridge.cjs':
        "'use client';\nconst fs = require('node:fs');\nexports.read = fs.readFileSync;\n",
      'lib/unrelated.cjs':
        "'use client';\nconst fs = require('node:fs');\nexports.read = fs.readFileSync;\n",
    });
    expect(result.issues.map((issue) => issue.filePath)).toEqual(['lib/bridge.cjs']);
  });

  it('resolves a trailing-slash specifier to the directory index, not a sibling file', async () => {
    const result = await run({
      'components/Widget.jsx':
        "'use client';\nconst { value } = require('../lib/');\nexport const Widget = () => value;\n",
      'lib.js': 'exports.value = 1;\n',
      'lib/index.js': 'exports.value = process.env.SECRET;\n',
    });
    expect(result.issues.map((issue) => issue.filePath)).toEqual(['lib/index.js']);
  });
});
