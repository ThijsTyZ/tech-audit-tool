import { analyzeCaddyfile, type CaddySite } from './caddyCompression';
import {
  analyzeNginxConfigs,
  type NginxCompression,
  type NginxConfigFile,
} from './nginxCompression';
import {
  type ResourceEfficiencyFinding,
  analyzeResourceEfficiency,
} from './resourceEfficiencyRules';
import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { calculateDensityScore } from '../../utils/aspectScoring';
import {
  changeBaseCommit,
  createCommitReader,
  type FileReader,
  markIntroduced,
  readRenames,
} from '../../utils/changeAttribution';
import {
  assetIgnoredDirectories,
  createGitignoreFilter,
  filterSourceFiles,
  type GitignoreFilter,
  toRelativePosixPath,
} from '../../utils/fileFilters';
import { hasPullRequestDependencyChanges } from '../../utils/lockfiles';
import {
  getAllDependencyNames,
  type PackageJsonWithDependencies,
  readPackageJson,
} from '../../utils/packageDependencies';

const sourceExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

/** Directories whose files a web server typically serves as they are. */
const servedDirectoryNames: ReadonlySet<string> = new Set([
  'public',
  'static',
  'assets',
  'www',
  'wwwroot',
]);

/** Text-based assets that compress well (images are covered by the image-optimization aspect). */
const compressibleAssetExtensions: ReadonlyArray<string> = [
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.geojson',
  '.svg',
  '.xml',
  '.csv',
  '.txt',
  '.wasm',
];

const legacyFontExtensions: ReadonlyArray<string> = ['.ttf', '.otf', '.eot'];

/** A text asset this large is worth shipping precompressed (or splitting). */
export const largeAssetThresholdBytes = 500 * 1024;

/** Server frameworks that send responses uncompressed unless a compression middleware is added. */
const compressionMiddlewares: ReadonlyArray<{
  readonly framework: string;
  readonly middlewares: ReadonlyArray<string>;
}> = [
  { framework: 'express', middlewares: ['compression', 'shrink-ray-current'] },
  { framework: '@nestjs/platform-express', middlewares: ['compression', 'shrink-ray-current'] },
  { framework: 'fastify', middlewares: ['@fastify/compress', 'fastify-compress'] },
  { framework: '@nestjs/platform-fastify', middlewares: ['@fastify/compress', 'fastify-compress'] },
  { framework: 'koa', middlewares: ['koa-compress'] },
];

/** Hosting configs whose platform compresses responses itself. */
const compressingHostConfigs: ReadonlySet<string> = new Set(['vercel.json', 'netlify.toml']);

function pathParts(relativePath: string): ReadonlyArray<string> {
  return relativePath.toLowerCase().split('/');
}

function hasAnyExtension(relativePath: string, extensions: ReadonlyArray<string>): boolean {
  const lowerCasePath = relativePath.toLowerCase();
  return extensions.some((extension) => lowerCasePath.endsWith(extension));
}

function withoutExtension(relativePath: string): string {
  const dot = relativePath.lastIndexOf('.');
  return dot > relativePath.lastIndexOf('/') ? relativePath.slice(0, dot) : relativePath;
}

/** Whether a file is served as a static asset: under a public/static directory, not build output. */
function isServedAsset(relativePath: string, gitignoreFilter: GitignoreFilter): boolean {
  const parts = pathParts(relativePath);
  return (
    !gitignoreFilter.ignores(relativePath) &&
    !parts.some((part) => assetIgnoredDirectories.has(part)) &&
    parts.slice(0, -1).some((part) => servedDirectoryNames.has(part))
  );
}

function isNginxConfig(relativePath: string): boolean {
  const parts = pathParts(relativePath);
  const fileName = parts.at(-1) ?? '';
  return fileName === 'nginx.conf' || (fileName.endsWith('.conf') && parts.includes('nginx'));
}

function isCaddyfile(relativePath: string): boolean {
  return (pathParts(relativePath).at(-1) ?? '') === 'caddyfile';
}

async function readOptional(
  context: AuditContext,
  relativePath: string,
): Promise<string | undefined> {
  try {
    return await context.readFile(relativePath);
  } catch {
    return undefined;
  }
}

function toIssue(
  finding: ResourceEfficiencyFinding & { readonly isIntroducedByChange?: true },
  filePath: string,
): AuditIssue {
  return {
    severity: finding.severity,
    message: finding.message,
    filePath,
    line: finding.line,
    ...(finding.isIntroducedByChange === true ? { isIntroducedByChange: true } : {}),
    recommendation: finding.recommendation,
  };
}

/** The source findings of one file, the ones its change introduced marked as such. */
async function analyzeSourceFile(
  relativePath: string,
  content: string,
  readBase: FileReader | undefined,
): Promise<ReadonlyArray<AuditIssue>> {
  const findings = analyzeResourceEfficiency(relativePath, content);
  if (readBase === undefined) return findings.map((finding) => toIssue(finding, relativePath));
  const baseContent = await readBase(relativePath);
  const baseFindings =
    baseContent === undefined ? [] : analyzeResourceEfficiency(relativePath, baseContent);
  return markIntroduced(findings, baseFindings).map((finding) => toIssue(finding, relativePath));
}

/** The assets a WOFF2 font or a `.br`/`.gz` file is the companion of (`Brand.ttf` for `Brand.woff2`). */
function companionOriginals(companionPath: string): ReadonlyArray<string> {
  const lowerCasePath = companionPath.toLowerCase();
  const original = withoutExtension(companionPath);
  if (lowerCasePath.endsWith('.woff2')) {
    return legacyFontExtensions.map((extension) => `${original}${extension}`);
  }
  return lowerCasePath.endsWith('.br') || lowerCasePath.endsWith('.gz') ? [original] : [];
}

/**
 * The served assets a change affects without touching them: the fonts whose WOFF2 version and
 * the assets whose `.br`/`.gz` version it deleted. Their findings are introduced by the change.
 */
async function assetsLosingCompanions(
  context: AuditContext,
  changedAssets: ReadonlyArray<string>,
  allPaths: ReadonlySet<string>,
): Promise<ReadonlyArray<string>> {
  const affected: Array<string> = [];
  for (const relativePath of changedAssets) {
    if (await context.fileExists(relativePath)) continue;
    affected.push(...companionOriginals(relativePath).filter((original) => allPaths.has(original)));
  }
  return affected;
}

/** Static assets served in a heavy or uncompressed form: legacy fonts and large text assets. */
async function findHeavyAssets(
  context: AuditContext,
  candidates: ReadonlyArray<string>,
  allPaths: ReadonlySet<string>,
): Promise<ReadonlyArray<AuditIssue>> {
  const issues: Array<AuditIssue> = [];
  for (const relativePath of candidates) {
    if (hasAnyExtension(relativePath, legacyFontExtensions)) {
      if (allPaths.has(`${withoutExtension(relativePath)}.woff2`)) continue;
      // A PR's changed files include deleted ones, and removing a font is no finding.
      if (!(await context.fileExists(relativePath))) continue;
      issues.push({
        severity: 'low',
        message: 'Font served as TTF/OTF/EOT without a WOFF2 version',
        filePath: relativePath,
        recommendation:
          'Convert the font to WOFF2 (compressed, supported by all current browsers), which is typically 30–50% smaller, and subset it to the characters you use.',
      });
      continue;
    }
    if (!hasAnyExtension(relativePath, compressibleAssetExtensions)) continue;
    if (allPaths.has(`${relativePath}.br`) || allPaths.has(`${relativePath}.gz`)) continue;
    let sizeBytes: number;
    try {
      sizeBytes = await context.getFileSize(relativePath);
    } catch {
      continue;
    }
    if (sizeBytes < largeAssetThresholdBytes) continue;
    issues.push({
      severity: 'low',
      message: `Large static asset (${Math.round(sizeBytes / 1024).toString()} KB) without a precompressed .br or .gz version`,
      filePath: relativePath,
      recommendation:
        'Split or trim the asset, and serve it compressed: precompress it at build time (Brotli/gzip) or make sure the server compresses it on the fly.',
    });
  }
  return issues;
}

/** A Caddyfile of the project with the sites it defines. */
interface CaddyConfig {
  readonly path: string;
  readonly sites: ReadonlyArray<CaddySite>;
  readonly hasTopLevelImport: boolean;
}

/** What the project's web server configs say about response compression. */
interface ProxyConfigs {
  readonly nginx: NginxCompression;
  readonly caddyfiles: ReadonlyArray<CaddyConfig>;
}

/** Reads and analyzes the project's nginx configs and Caddyfiles, through `readFile`. */
async function analyzeProxyConfigs(
  configPaths: ReadonlyArray<string>,
  readFile: FileReader,
): Promise<ProxyConfigs> {
  const nginxFiles: Array<NginxConfigFile> = [];
  const caddyfiles: Array<CaddyConfig> = [];
  for (const relativePath of configPaths) {
    const content = await readFile(relativePath);
    if (content === undefined) continue;
    if (isNginxConfig(relativePath)) {
      nginxFiles.push({ path: relativePath, content });
    } else {
      caddyfiles.push({ path: relativePath, ...analyzeCaddyfile(content) });
    }
  }
  return { nginx: analyzeNginxConfigs(nginxFiles), caddyfiles };
}

/** Whether a `firebase.json` configures Firebase Hosting, which compresses what it serves. */
async function isFirebaseHosting(
  context: AuditContext,
  allPaths: ReadonlyArray<string>,
): Promise<boolean> {
  if (!allPaths.includes('firebase.json')) return false;
  const content = await readOptional(context, 'firebase.json');
  try {
    const config: unknown = content === undefined ? undefined : JSON.parse(content);
    return typeof config === 'object' && config !== null && 'hosting' in config;
  } catch {
    return false;
  }
}

/**
 * Whether the project's reverse-proxy or hosting configs compress responses: a compressing
 * hosting platform, or web server configs of which no server is known to be uncompressed and
 * at least one shows compression (a compressed server, a Caddy import that may enable it, or an
 * nginx snippet switching it on for the servers it is included into).
 */
async function hasCompressingProxy(
  context: AuditContext,
  allPaths: ReadonlyArray<string>,
  proxies: ProxyConfigs,
): Promise<boolean> {
  if (allPaths.some((relativePath) => compressingHostConfigs.has(relativePath))) return true;
  if (await isFirebaseHosting(context, allPaths)) return true;
  const sites = proxies.caddyfiles.flatMap((caddyfile) => caddyfile.sites);
  const isAnyUncompressed =
    proxies.nginx.servers.some((server) => server.isCompressed === false) ||
    sites.some((site) => !site.isCompressed && !site.hasImport);
  const isAnyCompressed =
    proxies.nginx.isSnippetCompressing ||
    proxies.nginx.servers.some((server) => server.isCompressed === true) ||
    sites.some((site) => site.isCompressed || site.hasImport) ||
    proxies.caddyfiles.some(
      (caddyfile) => caddyfile.sites.length === 0 && caddyfile.hasTopLevelImport,
    );
  return !isAnyUncompressed && isAnyCompressed;
}

/** A Node server framework in package.json without a compression middleware next to it. */
async function findMissingCompressionMiddleware(
  context: AuditContext,
  packageJson: PackageJsonWithDependencies | undefined,
  allPaths: ReadonlyArray<string>,
  proxies: ProxyConfigs,
): Promise<ReadonlyArray<AuditIssue>> {
  if (packageJson === undefined) return [];
  const dependencies = new Set(getAllDependencyNames(packageJson));
  const uncompressed = compressionMiddlewares.find(
    ({ framework, middlewares }) =>
      dependencies.has(framework) &&
      !middlewares.some((middleware) => dependencies.has(middleware)),
  );
  if (uncompressed === undefined || (await hasCompressingProxy(context, allPaths, proxies)))
    return [];
  return [
    {
      severity: 'medium',
      message: `${uncompressed.framework} server without a compression middleware (${uncompressed.middlewares.join(' or ')}), so responses are sent uncompressed`,
      filePath: 'package.json',
      recommendation: `Add ${uncompressed.middlewares[0] ?? 'a compression middleware'} (or compress in a reverse proxy such as nginx with \`gzip on;\`), so text responses are sent gzip- or Brotli-compressed.`,
    },
  ];
}

/** The servers and sites of the project's web server configs that do not compress responses. */
function uncompressedServers(proxies: ProxyConfigs): ReadonlyArray<AuditIssue> {
  const nginxIssues = proxies.nginx.servers
    .filter((server) => server.isCompressed === false)
    .map((server): AuditIssue => ({
      severity: 'medium',
      message: 'nginx server does not enable gzip or Brotli compression',
      filePath: server.path,
      line: server.line,
      recommendation:
        'Add `gzip on;` with `gzip_types` for text, CSS, JavaScript, JSON and SVG (or `brotli on;` with the Brotli module) to the server or its `http` block.',
    }));
  const caddyIssues = proxies.caddyfiles.flatMap((caddyfile) =>
    caddyfile.sites
      .filter((site) => !site.isCompressed && !site.hasImport)
      .map((site): AuditIssue => ({
        severity: 'medium',
        message: `Caddy site ${site.address} does not enable response compression`,
        filePath: caddyfile.path,
        line: site.line,
        recommendation: 'Add `encode zstd gzip` to the site block so responses are compressed.',
      })),
  );
  return [...nginxIssues, ...caddyIssues];
}

/**
 * Web server configs that serve responses without enabling compression: the servers of the
 * configs in scope and, against a base, the servers a change made uncompressed elsewhere
 * (removing `gzip on;` from an including `nginx.conf` affects an unchanged `conf.d` server).
 * The configs are judged together, so a server inherits compression from the config
 * including it; introduced findings are marked, as a server's own line stays unchanged.
 */
function findUncompressedServerConfigs(
  proxies: ProxyConfigs,
  scopePaths: ReadonlySet<string>,
  base:
    { readonly proxies: ProxyConfigs; readonly renames: ReadonlyMap<string, string> } | undefined,
): ReadonlyArray<AuditIssue> {
  const issues = uncompressedServers(proxies);
  const isInScope = (issue: AuditIssue): boolean =>
    issue.filePath !== undefined && scopePaths.has(issue.filePath);
  if (base === undefined) return issues.filter((issue) => isInScope(issue));
  const baseIssues = uncompressedServers(base.proxies);
  return [...new Set(issues.map((issue) => issue.filePath))]
    .flatMap((filePath) => {
      const basePath =
        filePath === undefined ? undefined : (base.renames.get(filePath) ?? filePath);
      return markIntroduced(
        issues.filter((issue) => issue.filePath === filePath),
        baseIssues.filter((issue) => issue.filePath === basePath),
      );
    })
    .filter((issue) => isInScope(issue) || issue.isIntroducedByChange === true);
}

/**
 * Green software / resource efficiency: wasteful patterns that cost money and energy without
 * benefiting users — short polling, effects and components that refetch on every render,
 * servers without response compression, and heavy static assets (legacy fonts, large
 * uncompressed text assets). Large images are left to the image-optimization aspect and chatty
 * API files to performance-anti-patterns.
 */
export class ResourceEfficiencyAspect implements AuditAspect {
  public readonly id = 'resource-efficiency' as AspectId;
  public readonly name = 'Resource Efficiency';

  public async run(context: AuditContext): Promise<AspectResult> {
    const gitignoreFilter = await createGitignoreFilter(context);
    const toRelative = (file: string): string => toRelativePosixPath(file, context.projectRoot);
    const allPaths = context.files.map((file) => toRelative(file));
    const allPathSet = new Set(allPaths);
    const changedFiles = context.isPullRequestMode ? await context.getChangedFiles() : undefined;
    const scopePaths = changedFiles?.map((file) => toRelative(file)) ?? allPaths;

    const changedPaths = new Set(scopePaths);
    const baseCommit = await changeBaseCommit(context);
    const readBase = baseCommit === undefined ? undefined : createCommitReader(context, baseCommit);
    const renames = readBase === undefined ? new Map<string, string>() : await readRenames(context);

    const issues: Array<AuditIssue> = [];
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);
    for (const file of sourceFiles) {
      const relativePath = toRelative(file);
      const content = await readOptional(context, relativePath);
      if (content === undefined) continue;
      const isChanged = readBase !== undefined && changedPaths.has(relativePath);
      const basePath = renames.get(relativePath) ?? relativePath;
      const readSourceBase: FileReader | undefined = isChanged
        ? async (): Promise<string | undefined> => readBase(basePath)
        : undefined;
      issues.push(...(await analyzeSourceFile(relativePath, content, readSourceBase)));
    }

    const assetPaths = scopePaths.filter((relativePath) =>
      isServedAsset(relativePath, gitignoreFilter),
    );
    issues.push(...(await findHeavyAssets(context, assetPaths, allPathSet)));
    if (context.isPullRequestMode) {
      const affectedAssets = await assetsLosingCompanions(context, assetPaths, allPathSet);
      const unchangedAffected = affectedAssets.filter((asset) => !changedPaths.has(asset));
      const affectedIssues = await findHeavyAssets(context, unchangedAffected, allPathSet);
      issues.push(...affectedIssues.map((issue) => ({ ...issue, isIntroducedByChange: true })));
    }

    const isConfig = (relativePath: string): boolean =>
      !gitignoreFilter.ignores(relativePath) &&
      (isNginxConfig(relativePath) || isCaddyfile(relativePath));
    const allConfigPaths = allPaths.filter((relativePath) => isConfig(relativePath));
    const configPaths = scopePaths.filter((relativePath) => isConfig(relativePath));
    const proxies = await analyzeProxyConfigs(allConfigPaths, async (relativePath) =>
      readOptional(context, relativePath),
    );
    // Without a changed config, the base configs are the current ones.
    const baseProxies =
      readBase === undefined || configPaths.length === 0
        ? undefined
        : await analyzeProxyConfigs(
            [
              ...new Set([
                ...allConfigPaths.map((relativePath) => renames.get(relativePath) ?? relativePath),
                ...configPaths,
              ]),
            ],
            readBase,
          );
    issues.push(
      ...findUncompressedServerConfigs(
        proxies,
        new Set(configPaths),
        baseProxies === undefined ? undefined : { proxies: baseProxies, renames },
      ),
    );

    const packageJson = await readPackageJson(context);
    const missingMiddleware = await findMissingCompressionMiddleware(
      context,
      packageJson,
      allPaths,
      proxies,
    );
    if (!context.isPullRequestMode || (await hasPullRequestDependencyChanges(context))) {
      issues.push(...missingMiddleware);
    } else if (
      baseProxies !== undefined &&
      missingMiddleware.length > 0 &&
      (await hasCompressingProxy(context, allPaths, baseProxies))
    ) {
      // A config change took away the proxy compression the server relied on.
      issues.push(...missingMiddleware.map((issue) => ({ ...issue, isIntroducedByChange: true })));
    }

    const scannedCount = sourceFiles.length + assetPaths.length + configPaths.length;
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: calculateDensityScore(issues, scannedCount),
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} resource efficiency issue(s).`
          : 'No resource efficiency issues found.',
      details: `Scanned ${sourceFiles.length.toString()} source file(s), ${assetPaths.length.toString()} static asset(s) and ${configPaths.length.toString()} web server config(s) for short polling, refetching on every render, missing response compression and heavy static assets.`,
      issues,
    };
  }
}
