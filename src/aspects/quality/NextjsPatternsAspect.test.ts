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

function run(fileContents: Readonly<Record<string, string>>): Promise<AspectResult> {
  return aspect.run(createFakeAuditContext({ fileContents }));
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
    expect(bad.issues).toHaveLength(6);
    expect(bad.score).toBeLessThan(100);
    expect(bad.summary).toBe('Found 6 Next.js pattern issue(s).');

    const empty = await run({});
    expect(empty.summary).toBe('No Next.js source files found.');
  });

  it('only scans the changed files in PR mode', async () => {
    const context = createFakeAuditContext({
      fileContents: {
        'components/Counter.tsx': badClientComponent,
        'components/Avatar.tsx': cleanClientComponent,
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
