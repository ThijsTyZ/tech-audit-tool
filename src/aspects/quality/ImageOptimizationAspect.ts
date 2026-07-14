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
  fileFilters,
  filterSourceFiles,
  type GitignoreFilter,
  ignoredDirectories,
  toRelativePosixPath,
} from '../../utils/fileFilters';
import { buildLineIndex, getLineNumber } from '../../utils/lineIndex';
import { getAllDependencyNames, readPackageJson } from '../../utils/packageDependencies';
import { type AddedDiffLine, extractAddedLines } from '../../utils/unifiedDiff';

// SVG is vector and excluded from the size check; WebP/AVIF are the modern formats
// this aspect recommends, so they participate in the size check only.
const rasterImageExtensions: ReadonlyArray<string> = [
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.bmp',
  '.tif',
  '.tiff',
];
const modernImageExtensions: ReadonlyArray<string> = ['.webp', '.avif'];
const markupExtensions: ReadonlyArray<string> = [
  '.html',
  '.htm',
  '.tsx',
  '.jsx',
  '.vue',
  '.svelte',
  '.astro',
];

// Common web performance budgets flag individual images above roughly 200 KB.
const largeAssetThresholdBytes = 200 * 1024;

// Below this many raster images the "no modern formats" signal is too weak:
// a lone favicon or Open Graph image is fine as PNG/JPEG.
const minimumRasterImagesForFormatCheck = 3;

// Image assets legitimately live in directories the source-file filters skip
// (most notably public/), so the asset scan only excludes build output and
// vendor directories.
const assetIgnoredDirectories = new Set(
  ignoredDirectories.filter((directory) => directory !== 'public'),
);

const imageTagPattern = /<img\b([^>]*?)\/?>/gis;
const loadingAttributePattern = /(?:^|\s)loading\s*=/i;
const fetchPriorityAttributePattern = /(?:^|\s)fetchpriority\s*=/i;
// Matches data: URIs in quoted HTML attributes as well as JSX expression
// values, where the quote or backtick is wrapped in braces.
const dataUriSourcePattern = /\bsrc\s*=\s*(?:\{\s*)?["'`]data:/i;

// Signals that the project already offers modern formats: explicit webp/avif
// references in markup such as picture sources or Nuxt image components, or a
// framework/library that converts images at build or request time.
const modernFormatReferencePattern = /\.(?:webp|avif)\b|image\/(?:webp|avif)/i;
const nuxtImageComponentPattern = /<(?:NuxtImg|NuxtPicture|nuxt-img|nuxt-picture)\b/;
const imageOptimizerDependencies = new Set([
  'next',
  'astro',
  '@astrojs/image',
  '@nuxt/image',
  'gatsby-plugin-image',
  'vite-imagetools',
  'sharp',
]);
const imageOptimizerDependencyPrefixes: ReadonlyArray<string> = ['imagemin', '@unpic/'];

interface ImageTagFinding {
  readonly matchIndex: number;
  readonly snippet: string;
}

function hasAnyExtension(file: string, extensions: ReadonlyArray<string>): boolean {
  const lowerCaseFile = file.toLowerCase();
  return extensions.some((extension) => lowerCaseFile.endsWith(extension));
}

function filterImageAssets(
  context: AuditContext,
  gitignoreFilter: GitignoreFilter,
  baseFiles: ReadonlyArray<string>,
  extensions: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return baseFiles.filter((file) => {
    const relativePosixPath = toRelativePosixPath(file, context.projectRoot);
    if (gitignoreFilter.ignores(relativePosixPath) || !hasAnyExtension(file, extensions)) {
      return false;
    }
    const pathParts = relativePosixPath.toLowerCase().split('/');
    return !pathParts.some((part) => assetIgnoredDirectories.has(part));
  });
}

async function findLargeImageAssets(
  context: AuditContext,
  imageFiles: ReadonlyArray<string>,
): Promise<ReadonlyArray<AuditIssue>> {
  const issues: Array<AuditIssue> = [];
  for (const file of imageFiles) {
    try {
      const sizeBytes = await context.getFileSize(file);
      if (sizeBytes >= largeAssetThresholdBytes) {
        issues.push({
          severity: 'medium',
          message: `Large image asset (${Math.round(sizeBytes / 1024).toString()} KB)`,
          filePath: toRelativePosixPath(file, context.projectRoot),
          recommendation:
            'Compress or resize the image, serve responsive sizes via srcset/sizes, and prefer a modern format (WebP/AVIF) to reduce transfer size.',
        });
      }
    } catch {
      // Ignore files that cannot be stat-ed (e.g. deleted in this PR)
    }
  }
  return issues;
}

function findImageTagsWithoutLoadingAttribute(content: string): ReadonlyArray<ImageTagFinding> {
  const findings: Array<ImageTagFinding> = [];
  imageTagPattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = imageTagPattern.exec(content)) !== null) {
    const attributes = match[1] ?? '';
    const isDeliberateLoadingChoice =
      loadingAttributePattern.test(attributes) || fetchPriorityAttributePattern.test(attributes);
    if (isDeliberateLoadingChoice || dataUriSourcePattern.test(attributes)) {
      continue;
    }
    findings.push({ matchIndex: match.index, snippet: match[0].trim().slice(0, 120) });
  }
  return findings;
}

function createLazyLoadingIssue(
  finding: ImageTagFinding,
  filePath: string,
  line: number,
): AuditIssue {
  return {
    severity: 'low',
    message: '<img> without loading attribute',
    filePath,
    line,
    snippet: finding.snippet,
    recommendation:
      'Add loading="lazy" to below-the-fold images so they do not compete with critical resources. Mark the LCP/hero image explicitly with loading="eager" or fetchpriority="high".',
  };
}

function analyzeMarkupSource(content: string, filePath: string): ReadonlyArray<AuditIssue> {
  const lineIndex = buildLineIndex(content);
  return findImageTagsWithoutLoadingAttribute(content).map((finding) =>
    createLazyLoadingIssue(finding, filePath, getLineNumber(lineIndex, finding.matchIndex)),
  );
}

/**
 * Groups added diff lines into blocks that are contiguous in the new version
 * of the file, so multi-line analysis cannot match across unrelated hunks.
 */
function groupContiguousAddedLines(
  addedLines: ReadonlyArray<AddedDiffLine>,
): ReadonlyArray<ReadonlyArray<AddedDiffLine>> {
  const blocks: Array<Array<AddedDiffLine>> = [];
  let currentBlock: Array<AddedDiffLine> = [];
  let previousLineNumber: number | undefined;
  for (const addedLine of addedLines) {
    if (previousLineNumber !== undefined && addedLine.lineNumber !== previousLineNumber + 1) {
      blocks.push(currentBlock);
      currentBlock = [];
    }
    currentBlock.push(addedLine);
    previousLineNumber = addedLine.lineNumber;
  }
  if (currentBlock.length > 0) {
    blocks.push(currentBlock);
  }
  return blocks;
}

/**
 * Analyzes each contiguous block of added diff lines joined into one text, so
 * multi-line `<img>` tags are still detected without matching across
 * unrelated hunks, and maps each finding back to its real line number in the
 * new version of the file.
 */
function analyzeMarkupAddedLines(
  addedLines: ReadonlyArray<AddedDiffLine>,
  filePath: string,
): ReadonlyArray<AuditIssue> {
  return groupContiguousAddedLines(addedLines).flatMap((block) => {
    const blockContent = block.map((addedLine) => addedLine.content).join('\n');
    const blockLineIndex = buildLineIndex(blockContent);
    return findImageTagsWithoutLoadingAttribute(blockContent).map((finding) => {
      const blockLineOffset = getLineNumber(blockLineIndex, finding.matchIndex);
      const fileLineNumber = block[blockLineOffset - 1]?.lineNumber ?? blockLineOffset;
      return createLazyLoadingIssue(finding, filePath, fileLineNumber);
    });
  });
}

function hasModernFormatSignal(content: string): boolean {
  return modernFormatReferencePattern.test(content) || nuxtImageComponentPattern.test(content);
}

/**
 * The modern-format signal is a project-level property, so it is evaluated
 * against the full contents of all project markup files — also in PR mode,
 * where issue detection is limited to added lines but existing markup may
 * already offer WebP/AVIF.
 */
async function hasModernFormatReferenceInProjectMarkup(
  context: AuditContext,
  gitignoreFilter: GitignoreFilter,
): Promise<boolean> {
  const projectMarkupFiles = context.files.filter((file) => {
    const relativePosixPath = toRelativePosixPath(file, context.projectRoot);
    return (
      !gitignoreFilter.ignores(relativePosixPath) &&
      hasAnyExtension(file, markupExtensions) &&
      fileFilters.isSourceFile(file, ['public'])
    );
  });
  for (const file of projectMarkupFiles) {
    try {
      if (hasModernFormatSignal(await context.readFile(file))) {
        return true;
      }
    } catch {
      // Ignore read errors
    }
  }
  return false;
}

async function hasImageOptimizerDependency(context: AuditContext): Promise<boolean> {
  const packageJson = await readPackageJson(context);
  if (packageJson === undefined) {
    return false;
  }
  return getAllDependencyNames(packageJson).some(
    (dependencyName) =>
      imageOptimizerDependencies.has(dependencyName) ||
      imageOptimizerDependencyPrefixes.some((prefix) => dependencyName.startsWith(prefix)),
  );
}

export class ImageOptimizationAspect implements AuditAspect {
  public readonly id = 'image-optimization' as AspectId;
  public readonly name = 'Image / Asset Optimization';

  public async run(context: AuditContext): Promise<AspectResult> {
    const allIssues: Array<AuditIssue> = [];
    const gitignoreFilter = await createGitignoreFilter(context);

    const markupFiles = await filterSourceFiles(context, gitignoreFilter, markupExtensions, [
      'public',
    ]);

    for (const file of markupFiles) {
      try {
        const relativePath = toRelativePosixPath(file, context.projectRoot);
        if (context.isPullRequestMode) {
          const addedLines = extractAddedLines(await context.getDiff(file));
          allIssues.push(...analyzeMarkupAddedLines(addedLines, relativePath));
        } else {
          const content = await context.readFile(file);
          allIssues.push(...analyzeMarkupSource(content, relativePath));
        }
      } catch {
        // Ignore read errors
      }
    }

    const baseAssetFiles = context.isPullRequestMode
      ? await context.getChangedFiles()
      : context.files;
    const rasterImages = filterImageAssets(
      context,
      gitignoreFilter,
      baseAssetFiles,
      rasterImageExtensions,
    );
    const modernImages = filterImageAssets(
      context,
      gitignoreFilter,
      baseAssetFiles,
      modernImageExtensions,
    );

    allIssues.push(...(await findLargeImageAssets(context, [...rasterImages, ...modernImages])));

    // The repo-wide modern-format presence is always evaluated against all project
    // files, so a PR adding raster images to a WebP-serving project passes.
    const repoModernImages = filterImageAssets(
      context,
      gitignoreFilter,
      context.files,
      modernImageExtensions,
    );
    const isModernFormatMissing =
      rasterImages.length >= minimumRasterImagesForFormatCheck &&
      repoModernImages.length === 0 &&
      !(await hasImageOptimizerDependency(context)) &&
      !(await hasModernFormatReferenceInProjectMarkup(context, gitignoreFilter));
    if (isModernFormatMissing) {
      allIssues.push({
        severity: 'low',
        message: `No modern image formats (WebP/AVIF) offered for ${rasterImages.length.toString()} raster image(s)`,
        recommendation:
          'Serve WebP/AVIF alongside PNG/JPEG via <picture> with <source type="image/webp">, a build-time conversion step, or an image-optimizing component/CDN (e.g. next/image, @nuxt/image).',
      });
    }

    const scannedFileCount = markupFiles.length + rasterImages.length + modernImages.length;
    const score = calculateDensityScore(allIssues, scannedFileCount);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        allIssues.length > 0
          ? `Found ${allIssues.length.toString()} image optimization issue(s).`
          : 'No image optimization issues detected.',
      details: `Scanned ${markupFiles.length.toString()} markup file(s) and ${(rasterImages.length + modernImages.length).toString()} image asset(s) for large files, <img> tags without a loading attribute, and missing modern formats (WebP/AVIF).`,
      issues: allIssues,
    };
  }
}
