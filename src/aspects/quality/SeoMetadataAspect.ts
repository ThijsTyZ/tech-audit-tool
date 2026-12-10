import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { fileFilters, toRelativePosixPath } from '../../utils/fileFilters';
import { getAllDependencyNames, readPackageJson } from '../../utils/packageDependencies';

/**
 * A file that defines page metadata: an HTML entry point, a root layout (Next.js `app/layout`,
 * `pages/_document`), or a source file using a head API (`isMetadataApi`).
 */
interface MetadataSource {
  readonly filePath: string;
  readonly content: string;
  readonly isMetadataApi: boolean;
}

/**
 * A page-level metadata check. `markupPatterns` match HTML/JSX head tags in any source;
 * `apiPatterns` match object keys and calls, and only count inside a metadata API source, so an
 * inline `{ title, description }` data object never satisfies a check.
 */
interface MetadataCheck {
  readonly markupPatterns: ReadonlyArray<RegExp>;
  readonly apiPatterns: ReadonlyArray<RegExp>;
  readonly severity: Severity;
  readonly message: string;
  readonly details: string;
  readonly recommendation: string;
}

const severityPenalties: Readonly<Record<Severity, number>> = {
  critical: 30,
  high: 20,
  medium: 10,
  low: 5,
  info: 0,
};

// Build output, reports and generated sites hold HTML that is not the app's own entry point.
const generatedDirectories: ReadonlySet<string> = new Set([
  'node_modules',
  'coverage',
  'dist',
  'build',
  'out',
  'reports',
  'storybook-static',
  '.next',
  '.nuxt',
  '.output',
  '.svelte-kit',
]);

// `index.html` (Vite, Angular, CRA's public/) and SvelteKit's `src/app.html` template.
const entryHtmlNames: ReadonlySet<string> = new Set(['index.html', 'app.html']);

const sourceExtensions: ReadonlyArray<string> = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.vue',
  '.svelte',
  '.astro',
];

/**
 * A head/metadata API: the Next.js `metadata` export or `generateMetadata`, `next/head`,
 * Nuxt/Unhead `useHead`/`useSeoMeta`, the Nuxt config, react-helmet, `<svelte:head>`, an Astro
 * or JSX `<head>`, and Angular's `Meta`/`Title` services. Generic keys such as `title:` are only
 * trusted inside such a file.
 */
const metadataApiPatterns: ReadonlyArray<RegExp> = [
  /export\s+(?:const|let)\s+(?:metadata|generateMetadata)\b/u,
  /export\s+(?:async\s+)?function\s+generateMetadata\b/u,
  /from\s+['"]next\/head['"]|react-helmet/u,
  /\buse(?:Server)?(?:Head|SeoMeta)\s*\(|\bdefineNuxtConfig\s*\(/u,
  /<svelte:head>|<head>/u,
  /\.(?:addTags?|updateTag|setTitle)\s*\(/u,
];

const metadataChecks: ReadonlyArray<MetadataCheck> = [
  {
    markupPatterns: [/<title\b[^>]*>\s*[^<\s]/u],
    apiPatterns: [/\btitle(?:Template)?\s*:|\.setTitle\s*\(|<Title\b/u],
    severity: 'high',
    message: 'No page title found',
    details:
      'Neither an HTML `<title>` nor a title in a metadata API was found. The title is the headline of every search result and browser tab.',
    recommendation:
      'Add a descriptive `<title>` to the HTML entry point, or set `title` in the framework metadata (Next.js `metadata`, Nuxt `useSeoMeta`/`app.head`).',
  },
  {
    markupPatterns: [/<meta\b[^>]*\bname\s*=\s*["']description["']/iu],
    apiPatterns: [/\bname\s*:\s*["']description["']/u, /\bdescription\s*:/u],
    severity: 'medium',
    message: 'No meta description found',
    details:
      'Without a meta description, search engines pick an arbitrary text snippet from the page for the result.',
    recommendation:
      'Add `<meta name="description" content="…">`, or set `description` in the framework metadata.',
  },
  {
    markupPatterns: [/<html\b[^>]*\slang\s*=\s*(?:["']\s*[^"'\s]|\{)/iu],
    apiPatterns: [/htmlAttrs\s*:\s*\{[^}]*\blang\b/u],
    severity: 'medium',
    message: 'The <html> element has no lang attribute',
    details:
      'Search engines and screen readers use the document language to index and pronounce the content correctly.',
    recommendation:
      'Set the language on the root element, e.g. `<html lang="en">`, or `app.head.htmlAttrs.lang` in Nuxt.',
  },
  {
    markupPatterns: [/<link\b[^>]*\brel\s*=\s*["']canonical["']/iu],
    apiPatterns: [/\brel\s*:\s*["']canonical["']/u, /\bcanonical\s*:/u],
    severity: 'low',
    message: 'No canonical URL defined',
    details:
      'Without a canonical link, URL variants (query strings, trailing slashes, http/https) can be indexed as duplicate pages.',
    recommendation:
      'Add `<link rel="canonical" href="…">`, or `alternates.canonical` in the Next.js metadata.',
  },
  {
    markupPatterns: [/<meta\b[^>]*\bproperty\s*=\s*["']og:/iu],
    apiPatterns: [/\bproperty\s*:\s*["']og:/u, /\bopenGraph\s*:|\bog[A-Z]\w*\s*:/u],
    severity: 'low',
    message: 'No Open Graph tags found',
    details:
      'Without Open Graph tags (`og:title`, `og:description`, `og:image`), links shared on social media and chat apps get no proper preview.',
    recommendation:
      'Add `og:title`, `og:description` and `og:image` meta tags, or `openGraph` in the Next.js metadata (`ogTitle` etc. in `useSeoMeta`).',
  },
  {
    markupPatterns: [/<meta\b[^>]*\bname\s*=\s*["']twitter:/iu],
    apiPatterns: [/\bname\s*:\s*["']twitter:/u, /\btwitter\s*:\s*\{|\btwitter[A-Z]\w*\s*:/u],
    severity: 'low',
    message: 'No Twitter card tags found',
    details:
      'Without `twitter:card`, X/Twitter shows shared links as a small summary instead of a large preview card.',
    recommendation:
      'Add `<meta name="twitter:card" content="summary_large_image">`, or `twitter` in the Next.js metadata.',
  },
];

// Root markup that sets `<html lang>` even when it uses no metadata API.
const rootMarkupPattern = /(?:^|\/)(?:app\/layout|pages\/_document)\.\w+$/u;

/** A robots meta tag with a noindex content, in either attribute order. */
const metaTagPattern = /<meta\b[^>]*>/giu;
const robotsNamePattern = /\bname\s*=\s*["']robots["']/iu;
const noindexContentPattern = /\bcontent\s*=\s*["'][^"']*noindex/iu;
/** A Nuxt/Unhead `meta` entry object naming robots with a noindex content, in either key order. */
const headObjectPattern = /\{[^{}]*\}/gu;
const robotsNameKeyPattern = /\bname\s*:\s*["']robots["']/u;
const noindexContentKeyPattern = /\bcontent\s*:\s*["'`][^"'`]*noindex/u;
/** A `robots` key set to a noindex string (useSeoMeta, Next.js) or to an object with index false. */
const robotsDirectivePatterns: ReadonlyArray<RegExp> = [
  /\brobots\s*:\s*["'`][^"'`]*noindex/u,
  /\brobots\s*:\s*\{[^}]*\bindex\s*:\s*false/u,
];

interface NoindexMatch {
  readonly index: number;
  readonly text: string;
}

function findNoindex(source: MetadataSource): NoindexMatch | undefined {
  for (const tag of source.content.matchAll(metaTagPattern)) {
    if (robotsNamePattern.test(tag[0]) && noindexContentPattern.test(tag[0])) {
      return { index: tag.index, text: tag[0] };
    }
  }
  if (!source.isMetadataApi) return undefined;
  for (const object of source.content.matchAll(headObjectPattern)) {
    if (robotsNameKeyPattern.test(object[0]) && noindexContentKeyPattern.test(object[0])) {
      return { index: object.index, text: object[0] };
    }
  }
  for (const pattern of robotsDirectivePatterns) {
    const match = pattern.exec(source.content);
    if (match !== null) return { index: match.index, text: match[0] };
  }
  return undefined;
}

// Packages and file conventions that generate robots.txt or a sitemap at build time.
const robotsDependencies: ReadonlyArray<string> = [
  'next-sitemap',
  '@nuxtjs/robots',
  'nuxt-simple-robots',
  '@nuxtjs/seo',
];
const sitemapDependencies: ReadonlyArray<string> = [
  'next-sitemap',
  '@nuxtjs/sitemap',
  'nuxt-simple-sitemap',
  '@nuxtjs/seo',
  '@astrojs/sitemap',
  'vite-plugin-sitemap',
  'svelte-sitemap',
  'sitemap',
];
// Directories whose files are served as-is (and the project root): Vite/Next.js/Nuxt `public/`,
// SvelteKit/Nuxt 2 `static/`, and Angular's `src/` assets.
const servedDirectories: ReadonlySet<string> = new Set(['', 'public', 'static', 'src', 'www']);
// Test data is never served, so a fixture's HTML, robots.txt or sitemap must not count.
const testDirectories: ReadonlySet<string> = new Set([
  'test',
  'tests',
  '__tests__',
  'fixtures',
  '__fixtures__',
  'e2e',
  'cypress',
  '__mocks__',
  'mocks',
]);
const robotsRoutePattern = /(?:^|\/)app\/robots\.(?:ts|js)$/u;
const sitemapRoutePattern =
  /(?:^|\/)app\/sitemap\.(?:ts|js|xml)$|(?:^|\/)pages\/sitemap[\w-]*\.xml\.(?:ts|js)$/u;
const sitemapFilePattern = /^sitemap[\w-]*\.xml$/u;

function isTestPath(filePath: string): boolean {
  return filePath.split('/').some((segment) => testDirectories.has(segment.toLowerCase()));
}

/** Whether a file sits directly in a served directory or in the project root. */
function isServedFile(filePath: string): boolean {
  return servedDirectories.has(
    path.posix.basename(path.posix.dirname(filePath)).replace(/^\.$/u, ''),
  );
}

function isRobotsFile(filePath: string): boolean {
  return (
    robotsRoutePattern.test(filePath) ||
    (path.posix.basename(filePath) === 'robots.txt' && isServedFile(filePath))
  );
}

function isSitemapFile(filePath: string): boolean {
  return (
    sitemapRoutePattern.test(filePath) ||
    (sitemapFilePattern.test(path.posix.basename(filePath)) && isServedFile(filePath))
  );
}

function isGenerated(filePath: string): boolean {
  return filePath.split('/').some((segment) => generatedDirectories.has(segment.toLowerCase()));
}

function lineOf(content: string, index: number): number {
  return content.slice(0, index).split('\n').length;
}

/** Whether a robots.txt disallows the whole site for every crawler (`User-agent: *` + `Disallow: /`). */
function disallowsEverything(robotsTxt: string): boolean {
  let groupAgents: Array<string> = [];
  let isReadingAgents = false;
  for (const rawLine of robotsTxt.split('\n')) {
    const commentStart = rawLine.indexOf('#');
    const line = (commentStart === -1 ? rawLine : rawLine.slice(0, commentStart)).trim();
    const separator = line.indexOf(':');
    if (separator === -1) continue;
    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (field === 'user-agent') {
      groupAgents = isReadingAgents ? [...groupAgents, value] : [value];
      isReadingAgents = true;
      continue;
    }
    isReadingAgents = false;
    if (field === 'disallow' && value === '/' && groupAgents.includes('*')) return true;
  }
  return false;
}

async function readSources(
  context: AuditContext,
  filePaths: ReadonlyArray<string>,
  isMetadataApi: boolean,
): Promise<Array<MetadataSource>> {
  const sources: Array<MetadataSource> = [];
  for (const filePath of filePaths) {
    try {
      sources.push({ filePath, content: await context.readFile(filePath), isMetadataApi });
    } catch {
      // An unreadable file contributes no metadata.
    }
  }
  return sources;
}

/** The file a missing page-level tag should be added to: the HTML entry or the root layout. */
function primaryFileOf(sources: ReadonlyArray<MetadataSource>): string | undefined {
  const preferences: ReadonlyArray<RegExp> = [
    /(?:^|\/)index\.html$/u,
    /(?:^|\/)app\.html$/u,
    /(?:^|\/)app\/layout\.\w+$/u,
    /(?:^|\/)pages\/_document\.\w+$/u,
    /(?:^|\/)nuxt\.config\.\w+$/u,
  ];
  for (const preference of preferences) {
    const match = sources.find((source) => preference.test(source.filePath));
    if (match !== undefined) return match.filePath;
  }
  return sources[0]?.filePath;
}

/** robots.txt and sitemap presence, and a robots.txt that blocks every crawler. */
async function checkCrawlerFiles(
  context: AuditContext,
  files: ReadonlyArray<string>,
  dependencyNames: ReadonlyArray<string>,
): Promise<Array<AuditIssue>> {
  const issues: Array<AuditIssue> = [];
  const robotsFiles = files.filter((filePath) => isRobotsFile(filePath));
  const hasRobots =
    robotsFiles.length > 0 ||
    robotsDependencies.some((dependency) => dependencyNames.includes(dependency));
  if (!hasRobots) {
    issues.push({
      severity: 'low',
      message: 'No robots.txt found',
      details:
        'A robots.txt tells crawlers what to index and where the sitemap is; without it, crawlers fall back to their defaults.',
      recommendation:
        'Add a `robots.txt` to the public/static directory (or `app/robots.ts` in Next.js) that references the sitemap.',
    });
  }

  const hasSitemap =
    files.some((filePath) => isSitemapFile(filePath)) ||
    sitemapDependencies.some((dependency) => dependencyNames.includes(dependency));
  if (!hasSitemap) {
    issues.push({
      severity: 'low',
      message: 'No sitemap found',
      details: 'A sitemap helps search engines discover every page, including ones with few links.',
      recommendation:
        'Generate a `sitemap.xml` (e.g. `app/sitemap.ts` in Next.js, `@nuxtjs/sitemap`, `@astrojs/sitemap`) and reference it from robots.txt.',
    });
  }

  for (const filePath of robotsFiles.filter((robotsFile) => robotsFile.endsWith('.txt'))) {
    let content: string;
    try {
      content = await context.readFile(filePath);
    } catch {
      continue;
    }
    if (disallowsEverything(content)) {
      issues.push({
        severity: 'medium',
        message: 'robots.txt blocks all crawlers',
        details:
          '`User-agent: *` with `Disallow: /` keeps the whole site out of search engines. That is right for a staging site, but not for production.',
        recommendation:
          'Allow crawling in production (`Disallow:` with an empty value), and serve the blocking robots.txt only from staging.',
        filePath,
      });
    }
  }
  return issues;
}

export class SeoMetadataAspect implements AuditAspect {
  public readonly id = 'seo-metadata' as AspectId;
  public readonly name = 'SEO & Web Metadata';

  public async run(context: AuditContext): Promise<AspectResult> {
    const files = context.files
      .map((filePath) => toRelativePosixPath(filePath, context.projectRoot))
      .filter((filePath) => !isGenerated(filePath) && !isTestPath(filePath));
    const packageJson = await readPackageJson(context);
    const dependencyNames = packageJson === undefined ? [] : getAllDependencyNames(packageJson);

    const entryHtmlFiles = files.filter((filePath) =>
      entryHtmlNames.has(path.posix.basename(filePath)),
    );
    const candidateSourceFiles = files.filter(
      (filePath) =>
        sourceExtensions.some((extension) => filePath.endsWith(extension)) &&
        fileFilters.isSourceFile(filePath, ['config', 'configs']),
    );
    const entrySources = await readSources(context, entryHtmlFiles, false);
    const candidateSources = await readSources(context, candidateSourceFiles, true);
    const sources = [
      ...entrySources,
      ...candidateSources
        .map((source) => ({
          ...source,
          isMetadataApi: metadataApiPatterns.some((pattern) => pattern.test(source.content)),
        }))
        .filter((source) => source.isMetadataApi || rootMarkupPattern.test(source.filePath)),
    ];

    const isWebApp =
      sources.length > 0 || dependencyNames.includes('next') || dependencyNames.includes('nuxt');
    if (!isWebApp) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No web app entry point found; SEO metadata is not applicable.',
        details:
          'No HTML entry point (index.html, app.html), Next.js or Nuxt app, or head metadata API was found. Skipping analysis.',
        issues: [],
      };
    }

    const primaryFile = primaryFileOf(sources);
    const issues: Array<AuditIssue> = metadataChecks
      .filter(
        (check) =>
          !sources.some((source) =>
            [...check.markupPatterns, ...(source.isMetadataApi ? check.apiPatterns : [])].some(
              (pattern) => pattern.test(source.content),
            ),
          ),
      )
      .map((check) => ({
        severity: check.severity,
        message: check.message,
        details: check.details,
        recommendation: check.recommendation,
        ...(primaryFile === undefined ? {} : { filePath: primaryFile }),
      }));

    for (const source of sources) {
      const match = findNoindex(source);
      if (match === undefined) continue;
      issues.push({
        severity: 'medium',
        message: 'Pages are marked noindex',
        details:
          'A robots `noindex` directive keeps these pages out of search results. That is right for a staging site, but not for production.',
        recommendation:
          'Remove the noindex directive for production builds, or set it only from an environment-specific configuration.',
        filePath: source.filePath,
        line: lineOf(source.content, match.index),
        snippet: match.text,
      });
    }

    issues.push(...(await checkCrawlerFiles(context, files, dependencyNames)));

    const penalty = issues.reduce((total, issue) => total + severityPenalties[issue.severity], 0);
    const inspected = sources.map((source) => `- ${source.filePath}`).join('\n');
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, 100 - penalty),
      summary:
        issues.length === 0
          ? 'Page metadata, robots.txt and sitemap are in place.'
          : `${issues.length} SEO metadata issue(s) found.`,
      details:
        sources.length === 0
          ? 'No file with page metadata was found.'
          : `Metadata sources inspected:\n${inspected}`,
      issues,
    };
  }
}
