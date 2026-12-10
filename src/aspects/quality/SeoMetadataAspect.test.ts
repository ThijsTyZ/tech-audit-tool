import { describe, expect, it } from 'vitest';

import { SeoMetadataAspect } from './SeoMetadataAspect';
import { createFakeAuditContext } from '../../testUtils/fakeAuditContext';
import { type AspectResult } from '../../types';

async function run(fileContents: Readonly<Record<string, string>>): Promise<AspectResult> {
  return new SeoMetadataAspect().run(createFakeAuditContext({ fileContents }));
}

function messagesOf(result: AspectResult): ReadonlyArray<string> {
  return result.issues.map((issue) => issue.message);
}

const viteApp = {
  'package.json': JSON.stringify({ dependencies: { react: '^19.0.0' } }),
  'src/main.tsx': "import { createRoot } from 'react-dom/client';\n",
};

const cleanIndexHtml = `<!doctype html>
<html lang="en">
  <head>
    <title>Acme Shop</title>
    <meta name="description" content="Everything for your home." />
    <link rel="canonical" href="https://shop.example.com/" />
    <meta property="og:title" content="Acme Shop" />
    <meta property="og:image" content="https://shop.example.com/og.png" />
    <meta name="twitter:card" content="summary_large_image" />
  </head>
  <body><div id="root"></div></body>
</html>
`;

const robotsTxt = 'User-agent: *\nAllow: /\nSitemap: https://shop.example.com/sitemap.xml\n';

describe('SeoMetadataAspect', () => {
  it('passes a Vite app with complete metadata, robots.txt and sitemap', async () => {
    const result = await run({
      ...viteApp,
      'index.html': cleanIndexHtml,
      'public/robots.txt': robotsTxt,
      'public/sitemap.xml': '<urlset></urlset>',
    });

    expect(result.issues).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.details).toContain('- index.html');
  });

  it('reports every missing tag on a bare index.html', async () => {
    const result = await run({
      ...viteApp,
      'index.html':
        '<!doctype html>\n<html>\n<head><title></title></head>\n<body></body>\n</html>\n',
    });

    expect(messagesOf(result)).toEqual([
      'No page title found',
      'No meta description found',
      'The <html> element has no lang attribute',
      'No canonical URL defined',
      'No Open Graph tags found',
      'No Twitter card tags found',
      'No robots.txt found',
      'No sitemap found',
    ]);
    expect(result.issues[0]).toMatchObject({ severity: 'high', filePath: 'index.html' });
    expect(result.score).toBe(100 - 20 - 10 - 10 - 5 * 5);
  });

  it('reads Next.js metadata exports and app router conventions', async () => {
    const result = await run({
      'package.json': JSON.stringify({ dependencies: { next: '^15.0.0', react: '^19.0.0' } }),
      'app/layout.tsx': `import { type Metadata } from 'next';

export const metadata: Metadata = {
  title: { default: 'Acme', template: '%s | Acme' },
  description: 'Everything for your home.',
  alternates: { canonical: 'https://acme.example.com' },
  openGraph: { images: ['/og.png'] },
  twitter: { card: 'summary_large_image' },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}
`,
      'app/robots.ts': 'export default function robots() { return { rules: [] }; }\n',
      'app/sitemap.ts': 'export default function sitemap() { return []; }\n',
    });

    expect(result.issues).toEqual([]);
  });

  it('reads Nuxt config head and useSeoMeta, and accepts sitemap modules', async () => {
    const result = await run({
      'package.json': JSON.stringify({
        dependencies: { nuxt: '^3.0.0', '@nuxtjs/sitemap': '^7.0.0' },
      }),
      'nuxt.config.ts': `export default defineNuxtConfig({
  app: { head: { htmlAttrs: { lang: 'en' }, link: [{ rel: 'canonical', href: 'https://acme.example.com' }] } },
});
`,
      'pages/index.vue': `<script setup lang="ts">
useSeoMeta({ title: 'Acme', description: 'Home', ogTitle: 'Acme', twitterCard: 'summary' });
</script>
`,
      'public/robots.txt': robotsTxt,
    });

    expect(result.issues).toEqual([]);
  });

  it('ignores title and description keys outside a metadata API', async () => {
    const result = await run({
      'package.json': JSON.stringify({ dependencies: { next: '^15.0.0' } }),
      'app/layout.tsx':
        'export default function RootLayout() {\n  return <html lang="en"><body /></html>;\n}\n',
      'src/products.ts': "export const product = { title: 'Lamp', description: 'A lamp' };\n",
    });

    expect(messagesOf(result)).toContain('No page title found');
    expect(messagesOf(result)).toContain('No meta description found');
  });

  it('flags noindex directives and a robots.txt that blocks every crawler', async () => {
    const result = await run({
      ...viteApp,
      'index.html': cleanIndexHtml.replace(
        '  </head>',
        '    <meta name="robots" content="noindex, nofollow" />\n  </head>',
      ),
      'public/robots.txt':
        'User-agent: Googlebot\nAllow: /\n\nUser-agent: *\nDisallow: / # staging\n',
      'public/sitemap.xml': '<urlset></urlset>',
    });

    expect(result.issues).toEqual([
      expect.objectContaining({
        severity: 'medium',
        message: 'Pages are marked noindex',
        filePath: 'index.html',
        line: 10,
      }),
      expect.objectContaining({
        severity: 'medium',
        message: 'robots.txt blocks all crawlers',
        filePath: 'public/robots.txt',
      }),
    ]);
  });

  it('does not flag a robots.txt that only blocks some paths or crawlers', async () => {
    const result = await run({
      ...viteApp,
      'index.html': cleanIndexHtml,
      'public/robots.txt': 'User-agent: BadBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin\n',
      'public/sitemap.xml': '<urlset></urlset>',
    });

    expect(result.issues).toEqual([]);
  });

  it('detects noindex in either attribute order and in Nuxt and Next.js head APIs', async () => {
    const result = await run({
      'package.json': JSON.stringify({ dependencies: { nuxt: '^3.0.0', next: '^15.0.0' } }),
      'index.html': cleanIndexHtml.replace(
        '  </head>',
        '    <meta content="noindex" name="robots" />\n  </head>',
      ),
      'pages/index.vue':
        "<script setup>\nuseHead({ meta: [{ content: 'noindex', name: 'robots' }] });\n</script>\n",
      'pages/about.vue':
        "<script setup>\nuseSeoMeta({ robots: 'noindex, nofollow' });\n</script>\n",
      'app/page.tsx': "export const metadata = { robots: 'noindex' };\n",
      'public/robots.txt': robotsTxt,
      'public/sitemap.xml': '<urlset></urlset>',
    });

    expect(
      result.issues
        .filter((issue) => issue.message === 'Pages are marked noindex')
        .map((issue) => [issue.filePath, issue.line]),
    ).toEqual([
      ['index.html', 10],
      ['pages/index.vue', 2],
      ['pages/about.vue', 2],
      ['app/page.tsx', 1],
    ]);
  });

  it('ignores robots.txt and sitemap files outside served directories', async () => {
    const result = await run({
      ...viteApp,
      'index.html': cleanIndexHtml,
      'tests/fixtures/robots.txt': 'User-agent: *\nDisallow: /\n',
      'tests/fixtures/public/sitemap.xml': '<urlset></urlset>',
      'docs/sitemap.xml': '<urlset></urlset>',
    });

    expect(messagesOf(result)).toEqual(['No robots.txt found', 'No sitemap found']);
  });

  it('reads <html lang> from a Next.js root layout without a metadata export', async () => {
    const result = await run({
      'package.json': JSON.stringify({ dependencies: { next: '^15.0.0' } }),
      'src/app/layout.tsx':
        'export default function RootLayout({ children }) {\n  return <html lang="en"><body>{children}</body></html>;\n}\n',
      'src/app/page.tsx': "export const metadata = { title: 'Acme', description: 'Home' };\n",
    });

    expect(messagesOf(result)).not.toContain('The <html> element has no lang attribute');
    expect(messagesOf(result)).not.toContain('No page title found');
  });

  it('does not let data objects in an HTML entry point stand in for head tags', async () => {
    const result = await run({
      ...viteApp,
      'index.html':
        "<html lang=\"en\">\n<head></head>\n<body><script>const product = { title: 'Lamp', description: 'A lamp' };</script></body>\n</html>\n",
    });

    expect(messagesOf(result)).toContain('No page title found');
    expect(messagesOf(result)).toContain('No meta description found');
  });

  it('recognises generateMetadata arrow exports and Angular addTags', async () => {
    const result = await run({
      'package.json': JSON.stringify({
        dependencies: { next: '^15.0.0', '@angular/core': '^19.0.0' },
      }),
      'app/layout.tsx':
        'export default function RootLayout({ children }) {\n  return <html lang="en"><body>{children}</body></html>;\n}\n',
      'app/page.tsx':
        "export const generateMetadata = async () => ({ title: 'Home', robots: 'noindex' });\n",
      'src/app/seo.service.ts': `export class SeoService {
  public apply(): void {
    this.meta.addTags([
      { name: 'description', content: 'Home' },
      { property: 'og:title', content: 'Home' },
      { name: 'twitter:card', content: 'summary' },
    ]);
  }
}
`,
      'public/robots.txt': robotsTxt,
      'public/sitemap.xml': '<urlset></urlset>',
    });

    expect(result.issues.map((issue) => [issue.message, issue.filePath])).toEqual([
      ['No canonical URL defined', 'app/layout.tsx'],
      ['Pages are marked noindex', 'app/page.tsx'],
    ]);
  });

  it('only counts head tags, not form controls with the same attribute', async () => {
    const result = await run({
      ...viteApp,
      'index.html': cleanIndexHtml
        .replace('    <meta name="description" content="Everything for your home." />\n', '')
        .replace('<div id="root"></div>', '<textarea name="description"></textarea>'),
      'public/robots.txt': robotsTxt,
      'public/sitemap.xml': '<urlset></urlset>',
    });

    expect(messagesOf(result)).toEqual(['No meta description found']);
  });

  it('ignores HTML entry points under test directories', async () => {
    const result = await run({
      'package.json': JSON.stringify({ dependencies: { react: '^19.0.0' } }),
      'src/Button.tsx': 'export function Button() { return <button />; }\n',
      'tests/fixtures/index.html':
        '<html><head><meta name="robots" content="noindex" /></head></html>',
    });

    expect(result.issues).toEqual([]);
    expect(result.summary).toContain('not applicable');
  });

  it('skips projects without a web app entry point, and generated HTML', async () => {
    const result = await run({
      'package.json': JSON.stringify({ dependencies: { react: '^19.0.0' } }),
      'src/Button.tsx': 'export function Button() { return <button />; }\n',
      'coverage/index.html': '<html><head></head></html>',
    });

    expect(result.score).toBe(100);
    expect(result.issues).toEqual([]);
    expect(result.summary).toContain('not applicable');
  });
});
