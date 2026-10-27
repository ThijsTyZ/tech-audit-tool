import { readFileSync } from 'node:fs';
import { defineConfig, type DefaultTheme } from 'vitepress';

// Written by `npm run docs:generate` (src/bin/generateDocumentation.ts) from the aspect registry.
const aspectSidebar = JSON.parse(
  readFileSync(new URL('aspectSidebar.generated.json', import.meta.url), 'utf8'),
) as Array<DefaultTheme.SidebarItem>;

const repositoryUrl = 'https://github.com/ThijsTyZ/tech-audit-tool';

export default defineConfig({
  title: 'Tech Audit Tool',
  description:
    'Code quality, security, architecture and process audits for frontend and Node.js projects',
  // GitHub Pages serves the project site under /<repository>/; override for other hosts.
  base: process.env['DOCS_BASE'] ?? '/tech-audit-tool/',
  cleanUrls: true,
  lastUpdated: true,
  // Hand-written aspect extensions are merged into the generated pages, not served on their own.
  srcExclude: ['extensions/**', 'README.md'],
  themeConfig: {
    nav: [
      { text: 'Guide', link: '/guide/getting-started' },
      { text: 'Aspects', link: '/aspects/' },
    ],
    sidebar: {
      '/guide/': [
        {
          text: 'Guide',
          items: [
            { text: 'Getting started', link: '/guide/getting-started' },
            { text: 'CI integration', link: '/guide/ci-integration' },
            { text: 'Configuration reference', link: '/guide/configuration' },
            { text: 'AI providers', link: '/guide/ai-providers' },
            { text: 'Policy as code', link: '/guide/policy-as-code' },
            { text: 'Scoring', link: '/guide/scoring' },
          ],
        },
      ],
      '/aspects/': aspectSidebar,
    },
    socialLinks: [{ icon: 'github', link: repositoryUrl }],
    editLink: {
      pattern: `${repositoryUrl}/edit/main/docs/:path`,
    },
    search: { provider: 'local' },
  },
});
