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
  createGitignoreFilter,
  filterSourceFiles,
  type GitignoreFilter,
  ignoredDirectories,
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

/**
 * Asset scans skip build output and vendor directories, but not public/, which the source
 * filters skip and which is where served assets live.
 */
const assetIgnoredDirectories: ReadonlySet<string> = new Set(
  ignoredDirectories.filter((directory) => directory !== 'public'),
);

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
const compressingHostConfigs: ReadonlySet<string> = new Set([
  'vercel.json',
  'netlify.toml',
  'firebase.json',
]);

/** The directive lines of a server config: trimmed, whitespace collapsed, comments dropped. */
function directiveLines(content: string): ReadonlyArray<string> {
  return content
    .split('\n')
    .map((line) => (line.split('#', 1)[0] ?? '').trim().replaceAll(/\s+/gu, ' '))
    .filter((line) => line !== '');
}

function enablesNginxCompression(content: string): boolean {
  return directiveLines(content).some(
    (line) => line.startsWith('gzip on') || line.startsWith('brotli on'),
  );
}

function enablesCaddyCompression(content: string): boolean {
  return directiveLines(content).some((line) => line === 'encode' || line.startsWith('encode '));
}

/** The 1-based line of the first nginx `server {` block, if the config has one. */
function nginxServerLine(content: string): number | undefined {
  const index = content
    .split('\n')
    .findIndex((line) => line.trim().replaceAll(/\s+/gu, ' ').startsWith('server {'));
  return index === -1 ? undefined : index + 1;
}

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

function toIssue(finding: ResourceEfficiencyFinding, filePath: string): AuditIssue {
  return {
    severity: finding.severity,
    message: finding.message,
    filePath,
    line: finding.line,
    recommendation: finding.recommendation,
  };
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

/** Whether a reverse-proxy or hosting config in the project already compresses responses. */
async function hasCompressingProxy(
  context: AuditContext,
  allPaths: ReadonlyArray<string>,
): Promise<boolean> {
  if (allPaths.some((relativePath) => compressingHostConfigs.has(relativePath))) return true;
  for (const relativePath of allPaths) {
    const isNginx = isNginxConfig(relativePath);
    if (!isNginx && !isCaddyfile(relativePath)) continue;
    const content = await readOptional(context, relativePath);
    if (content === undefined) continue;
    if (isNginx ? enablesNginxCompression(content) : enablesCaddyCompression(content)) return true;
  }
  return false;
}

/** A Node server framework in package.json without a compression middleware next to it. */
async function findMissingCompressionMiddleware(
  context: AuditContext,
  packageJson: PackageJsonWithDependencies | undefined,
  allPaths: ReadonlyArray<string>,
): Promise<ReadonlyArray<AuditIssue>> {
  if (packageJson === undefined) return [];
  const dependencies = new Set(getAllDependencyNames(packageJson));
  const uncompressed = compressionMiddlewares.find(
    ({ framework, middlewares }) =>
      dependencies.has(framework) &&
      !middlewares.some((middleware) => dependencies.has(middleware)),
  );
  if (uncompressed === undefined || (await hasCompressingProxy(context, allPaths))) return [];
  return [
    {
      severity: 'medium',
      message: `${uncompressed.framework} server without a compression middleware (${uncompressed.middlewares.join(' or ')}), so responses are sent uncompressed`,
      filePath: 'package.json',
      recommendation: `Add ${uncompressed.middlewares[0] ?? 'a compression middleware'} (or compress in a reverse proxy such as nginx with \`gzip on;\`), so text responses are sent gzip- or Brotli-compressed.`,
    },
  ];
}

/** Web server configs that serve responses without enabling compression. */
async function findUncompressedServerConfigs(
  context: AuditContext,
  configPaths: ReadonlyArray<string>,
): Promise<ReadonlyArray<AuditIssue>> {
  const issues: Array<AuditIssue> = [];
  for (const relativePath of configPaths) {
    const content = await readOptional(context, relativePath);
    if (content === undefined) continue;
    if (isNginxConfig(relativePath)) {
      const serverLine = nginxServerLine(content);
      // An included file may hold the gzip settings, so only self-contained configs are judged.
      const hasInclude = directiveLines(content).some((line) => line.startsWith('include '));
      if (serverLine === undefined || hasInclude || enablesNginxCompression(content)) continue;
      issues.push({
        severity: 'medium',
        message: 'nginx server does not enable gzip or Brotli compression',
        filePath: relativePath,
        line: serverLine,
        recommendation:
          'Add `gzip on;` with `gzip_types` for text, CSS, JavaScript, JSON and SVG (or `brotli on;` with the Brotli module).',
      });
    } else if (content.trim() !== '' && !enablesCaddyCompression(content)) {
      issues.push({
        severity: 'medium',
        message: 'Caddyfile does not enable response compression',
        filePath: relativePath,
        recommendation: 'Add `encode zstd gzip` to the site block so responses are compressed.',
      });
    }
  }
  return issues;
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

    const issues: Array<AuditIssue> = [];
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);
    for (const file of sourceFiles) {
      const relativePath = toRelative(file);
      const content = await readOptional(context, relativePath);
      if (content === undefined) continue;
      issues.push(
        ...analyzeResourceEfficiency(relativePath, content).map((finding) =>
          toIssue(finding, relativePath),
        ),
      );
    }

    const assetPaths = scopePaths.filter((relativePath) =>
      isServedAsset(relativePath, gitignoreFilter),
    );
    issues.push(...(await findHeavyAssets(context, assetPaths, allPathSet)));

    const configPaths = scopePaths.filter(
      (relativePath) =>
        !gitignoreFilter.ignores(relativePath) &&
        (isNginxConfig(relativePath) || isCaddyfile(relativePath)),
    );
    issues.push(...(await findUncompressedServerConfigs(context, configPaths)));

    const isDependencyCheckInScope =
      !context.isPullRequestMode || (await hasPullRequestDependencyChanges(context));
    if (isDependencyCheckInScope) {
      const packageJson = await readPackageJson(context);
      issues.push(...(await findMissingCompressionMiddleware(context, packageJson, allPaths)));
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
