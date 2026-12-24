import path from 'node:path';

import {
  analyzeNextjsFile,
  clientDirectiveLine,
  dynamicPageMetadataLayouts,
  enclosingLayoutPaths,
  exportsGenerateMetadata,
  exportsSegmentCachingConfig,
  isAppRouterEntryFile,
  isRouterPath,
  type ModuleImportFacts,
  moduleImportFacts,
  type NextjsAnalysisOptions,
  type NextjsFinding,
  nextConfigEnvironmentKeys,
} from './nextjsPatternRules';
import {
  type AspectCacheInput,
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import {
  createGitignoreFilter,
  fileFilters,
  type GitignoreFilter,
  ignoredDirectories,
  toRelativePosixPath,
} from '../../utils/fileFilters';
import { getAllDependencyNames, readPackageJson } from '../../utils/packageDependencies';
import { graphExtensions, loadCompilerOptions, resolveSpecifier } from '../../utils/projectGraph';
import {
  type DiffHunk,
  extractChangedLineRangesByFile,
  extractHunksByFile,
  type LineRange,
  revertHunks,
} from '../../utils/unifiedDiff';

const severityPenalties: Readonly<Record<AuditIssue['severity'], number>> = {
  critical: 15,
  high: 10,
  medium: 5,
  low: 2,
  info: 0,
};

const sourceExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.js', '.jsx', '.mjs'];
/**
 * Also reported, but only when a client component pulls them in: a CommonJS helper is never a
 * Next.js entry, yet one in the client bundle runs in the browser.
 */
const reachedOnlyExtensions: ReadonlyArray<string> = ['.cjs'];
const reportedExtensions: ReadonlyArray<string> = [...sourceExtensions, ...reachedOnlyExtensions];

const nextConfigFiles: ReadonlyArray<string> = [
  'next.config.js',
  'next.config.mjs',
  'next.config.cjs',
  'next.config.ts',
  'next.config.mts',
];

/**
 * Tooling folder names (`docs`, `config`, `scripts`, ...) that are ordinary route segments
 * inside the App or Pages Router, such as `app/docs/[slug]/page.tsx`.
 */
const routeSegmentDirectories: ReadonlyArray<string> = ignoredDirectories.filter(
  (directory) => directory !== 'node_modules' && !directory.startsWith('.'),
);

async function readOptional(context: AuditContext, relativePath: string): Promise<string> {
  try {
    return await context.readFile(relativePath);
  } catch {
    return '';
  }
}

/** What a layout exports, read once per run however many files share it. */
interface LayoutExports {
  readonly hasCachingConfig: boolean;
  readonly hasGenerateMetadata: boolean;
}

/**
 * Reads and parses each layout at most once per run (missing ones included), since every file
 * of a segment probes the same ancestor layouts and a staged read starts a `git show`.
 */
function createLayoutInspector(
  context: AuditContext,
): (layoutPath: string) => Promise<LayoutExports> {
  const inspected = new Map<string, Promise<LayoutExports>>();
  const inspect = async (layoutPath: string): Promise<LayoutExports> => {
    const content = await readOptional(context, layoutPath);
    if (content === '') return { hasCachingConfig: false, hasGenerateMetadata: false };
    return {
      hasCachingConfig: exportsSegmentCachingConfig(layoutPath, content),
      hasGenerateMetadata: exportsGenerateMetadata(layoutPath, content),
    };
  };
  return (layoutPath) => {
    let result = inspected.get(layoutPath);
    if (result === undefined) {
      result = inspect(layoutPath);
      inspected.set(layoutPath, result);
    }
    return result;
  };
}

type LayoutInspector = ReturnType<typeof createLayoutInspector>;

/** How the change under review touched one file. */
interface FileChange {
  readonly ranges: ReadonlyArray<LineRange>;
  readonly hunks: ReadonlyArray<DiffHunk>;
}

/** The file changes of the change under review, keyed by project-relative POSIX path. */
async function loadFileChanges(context: AuditContext): Promise<ReadonlyMap<string, FileChange>> {
  let diffText: string;
  try {
    diffText = await context.getDiff();
  } catch {
    return new Map();
  }
  const gitRoot = context.monorepoRoot ?? context.projectRoot;
  const hunksByFile = extractHunksByFile(diffText);
  const fileChanges = new Map<string, FileChange>();
  for (const [diffPath, ranges] of extractChangedLineRangesByFile(diffText)) {
    fileChanges.set(toRelativePosixPath(path.resolve(gitRoot, diffPath), context.projectRoot), {
      ranges,
      hunks: hunksByFile.get(diffPath) ?? [],
    });
  }
  return fileChanges;
}

/**
 * Marks the client-boundary findings as introduced when the change added the `"use client"`
 * directive: they sit on lines it did not touch, but exist because of the new directive. A
 * directive line that changed while the previous version already had one (a quote or
 * semicolon edit, a moved directive) introduces no boundary and keeps line-based classification.
 */
function markClientBoundaryIntroduced(
  findings: ReadonlyArray<NextjsFinding>,
  relativePath: string,
  content: string,
  change: FileChange | undefined,
): ReadonlyArray<NextjsFinding & { readonly isIntroducedByChange?: true }> {
  if (change === undefined || !findings.some((finding) => finding.isClientBoundary === true)) {
    return findings;
  }
  const directiveLine = clientDirectiveLine(relativePath, content);
  const isDirectiveChanged =
    directiveLine !== undefined &&
    change.ranges.some((range) => directiveLine >= range.start && directiveLine <= range.end);
  if (!isDirectiveChanged) return findings;
  const previousContent = revertHunks(content, change.hunks);
  if (clientDirectiveLine(relativePath, previousContent) !== undefined) return findings;
  return findings.map((finding) =>
    finding.isClientBoundary === true ? { ...finding, isIntroducedByChange: true } : finding,
  );
}

/** Whether a file is a source file the aspect reads, keeping route segments named like tooling. */
function isScannedFile(
  context: AuditContext,
  ignoreFilter: GitignoreFilter,
  file: string,
  extensions: ReadonlyArray<string> = sourceExtensions,
): boolean {
  const relativePath = toRelativePosixPath(file, context.projectRoot);
  return (
    !ignoreFilter.ignores(relativePath) &&
    extensions.some((extension) => file.endsWith(extension)) &&
    fileFilters.isSourceFile(file, routeSegmentDirectories) &&
    (isRouterPath(relativePath) || fileFilters.isSourceFile(file))
  );
}

/**
 * Whether the reachability walk may pass through a file: any project JavaScript or TypeScript
 * module that is not ignored, including the tooling folders (`config/`, `scripts/`, ...) the
 * scan leaves out, since an import chain from a client component may cross them.
 */
function isTraversableFile(
  context: AuditContext,
  ignoreFilter: GitignoreFilter,
  file: string,
): boolean {
  const relativePath = toRelativePosixPath(file, context.projectRoot);
  return (
    !ignoreFilter.ignores(relativePath) &&
    graphExtensions.some((extension) => file.endsWith(extension)) &&
    !relativePath.split('/').includes('node_modules')
  );
}

/**
 * Reads project files by project-relative path, whichever form (relative or absolute) a caller
 * holds. Contents are kept only for the files the scan reports on; the rest of the project is
 * read once for the reachability walk and kept only as compact import facts.
 */
function createProjectReader(
  context: AuditContext,
  retainedPaths: ReadonlySet<string>,
): (relativePath: string) => Promise<string | undefined> {
  const retained = new Map<string, Promise<string | undefined>>();
  const read = async (relativePath: string): Promise<string | undefined> => {
    try {
      return await context.readFile(relativePath);
    } catch {
      return undefined;
    }
  };
  return (relativePath) => {
    if (!retainedPaths.has(relativePath)) return read(relativePath);
    let content = retained.get(relativePath);
    if (content === undefined) {
      content = read(relativePath);
      retained.set(relativePath, content);
    }
    return content;
  };
}

type ProjectReader = ReturnType<typeof createProjectReader>;

/** The project's import graph as the reachability walks need it, built lazily per module. */
interface ImportGraph {
  /** The facts of a module; pass `content` when it was already read, to skip a second read. */
  readonly factsOf: (relativePath: string, content?: string) => Promise<ModuleImportFacts>;
  readonly resolve: (fromPath: string, specifier: string) => string | undefined;
  /** `verbatimModuleSyntax` from the effective tsconfig: imports are kept as written. */
  readonly isVerbatimModuleSyntax: boolean;
}

async function createImportGraph(
  context: AuditContext,
  traversablePaths: ReadonlySet<string>,
  read: ProjectReader,
): Promise<ImportGraph> {
  const compilerOptions = await loadCompilerOptions(context);
  const factsByPath = new Map<string, ModuleImportFacts>();
  return {
    factsOf: async (relativePath: string, knownContent?: string): Promise<ModuleImportFacts> => {
      let facts = factsByPath.get(relativePath);
      if (facts === undefined) {
        const content = knownContent ?? (await read(relativePath)) ?? '';
        facts = moduleImportFacts(relativePath, content, compilerOptions.isVerbatimModuleSyntax);
        factsByPath.set(relativePath, facts);
      }
      return facts;
    },
    resolve: (fromPath, specifier) =>
      resolveSpecifier(fromPath, specifier, traversablePaths, compilerOptions.pathAliases),
    isVerbatimModuleSyntax: compilerOptions.isVerbatimModuleSyntax,
  };
}

/** Where the modules a `"use client"` module pulls in also run. */
interface ModuleReach {
  /** Each module in the client bundle (without a directive of its own) and its client entry. */
  readonly clientEntries: ReadonlyMap<string, string>;
  /** The `"use client"` modules the client bundles start from, scanned or reached. */
  readonly clientRoots: ReadonlySet<string>;
  /** Modules an App Router entry (page, layout, route handler, ...) reaches on the server. */
  readonly serverModules: ReadonlySet<string>;
}

/** A module a walk reached, the side it runs on and the root it runs under there. */
interface WalkItem {
  readonly modulePath: string;
  readonly side: 'client' | 'server';
  readonly root: string;
}

/**
 * Where an import from a reached module leads: a `"use client"` module starts a client bundle
 * of its own and a `"use server"` module runs on the server, whoever imports it; any other
 * module runs where its importer runs.
 */
function nextWalkItem(target: string, facts: ModuleImportFacts, from: WalkItem): WalkItem {
  if (facts.directives.includes('use client')) {
    return { modulePath: target, side: 'client', root: target };
  }
  if (facts.directives.includes('use server')) {
    return { modulePath: target, side: 'server', root: target };
  }
  return { modulePath: target, side: from.side, root: from.root };
}

/**
 * Walks run-time imports from the client and server roots together, so that a boundary only
 * one side reaches (a `"use client"` bridge a page imports, a Server Action module a client
 * component imports) becomes a root of the other side, even when the scan leaves it out.
 */
async function walkModuleReach(
  graph: ImportGraph,
  clientRoots: ReadonlyArray<string>,
  serverRoots: ReadonlyArray<string>,
): Promise<ModuleReach> {
  const clientRootSet = new Set(clientRoots);
  const clientEntries = new Map<string, string>();
  const serverModules = new Set(serverRoots);
  const isVisited = (item: WalkItem): boolean =>
    item.side === 'server'
      ? serverModules.has(item.modulePath)
      : clientRootSet.has(item.modulePath) || clientEntries.has(item.modulePath);
  const queue: Array<WalkItem> = [
    ...clientRoots.map((root): WalkItem => ({ modulePath: root, side: 'client', root })),
    ...serverRoots.map((root): WalkItem => ({ modulePath: root, side: 'server', root })),
  ];
  // A for-of over the array also visits the items pushed while it runs.
  for (const item of queue) {
    const facts = await graph.factsOf(item.modulePath);
    for (const specifier of facts.runtimeSpecifiers) {
      const target = graph.resolve(item.modulePath, specifier);
      if (target === undefined) continue;
      const next = nextWalkItem(target, await graph.factsOf(target), item);
      if (isVisited(next)) continue;
      if (next.side === 'server') {
        serverModules.add(target);
      } else if (next.root === target) {
        clientRootSet.add(target);
      } else {
        clientEntries.set(target, next.root);
      }
      queue.push(next);
    }
  }
  return { clientEntries, clientRoots: clientRootSet, serverModules };
}

/**
 * Maps the client bundle and the server side of the App Router. The walk starts at the scanned
 * modules: those that declare `"use client"` start the client side, and the App Router special
 * files and Server Action modules the server side. The walks cover the whole project, since in
 * PR mode a changed helper is often imported by an unchanged component.
 */
async function findModuleReach(
  graph: ImportGraph,
  entryCandidates: ReadonlyArray<string>,
  read: ProjectReader,
): Promise<ModuleReach> {
  const clientRoots: Array<string> = [];
  const serverRoots: Array<string> = [];
  for (const relativePath of entryCandidates) {
    // Every candidate is read once and kept as facts, so the walk never reads it again.
    const content = await read(relativePath);
    if (content === undefined) continue;
    const isServerEntry = isAppRouterEntryFile(relativePath);
    const { directives } = await graph.factsOf(relativePath, content);
    if (directives.includes('use client')) {
      clientRoots.push(relativePath);
    } else if (isServerEntry || directives.includes('use server')) {
      serverRoots.push(relativePath);
    }
  }
  return walkModuleReach(graph, clientRoots, serverRoots);
}

/** The variables `next.config` exposes to the browser through `env`. */
async function readExposedEnvironmentVariables(
  context: AuditContext,
): Promise<ReadonlySet<string>> {
  const keys = new Set<string>();
  for (const configFile of nextConfigFiles) {
    const content = await readOptional(context, configFile);
    if (content !== '') {
      for (const key of nextConfigEnvironmentKeys(configFile, content)) keys.add(key);
    }
  }
  return keys;
}

/** Whether a layout above an App Router file sets the segment's caching. */
async function isSegmentCachingConfigured(
  inspectLayout: LayoutInspector,
  relativePath: string,
): Promise<boolean> {
  for (const layout of enclosingLayoutPaths(relativePath)) {
    const exports = await inspectLayout(layout);
    if (exports.hasCachingConfig) return true;
  }
  return false;
}

/**
 * A dynamic route page (`app/blog/[slug]/page.tsx`) without `generateMetadata` in itself or in
 * a layout between it and its dynamic segment: every route then shares one title.
 */
async function findMissingDynamicMetadata(
  inspectLayout: LayoutInspector,
  relativePath: string,
  content: string,
): Promise<NextjsFinding | undefined> {
  const layouts = dynamicPageMetadataLayouts(relativePath);
  if (layouts === undefined || exportsGenerateMetadata(relativePath, content)) return undefined;
  for (const layout of layouts) {
    const exports = await inspectLayout(layout);
    if (exports.hasGenerateMetadata) return undefined;
  }
  const route = path.posix.dirname(relativePath);
  return {
    severity: 'low',
    message: `Dynamic route ${route} has no generateMetadata, so all its pages share one title`,
    recommendation:
      'Export `generateMetadata` from the page (or its dynamic segment layout) and derive the title and description from the route params.',
  };
}

function toIssue(
  finding: NextjsFinding & { readonly isIntroducedByChange?: true },
  filePath: string,
): AuditIssue {
  return {
    severity: finding.severity,
    message: finding.message,
    filePath,
    ...(finding.line === undefined ? {} : { line: finding.line }),
    ...(finding.isIntroducedByChange === true ? { isIntroducedByChange: true } : {}),
    recommendation: finding.recommendation,
  };
}

/** Density score: severity penalties normalized against the number of scanned files. */
function densityScore(issues: ReadonlyArray<AuditIssue>, fileCount: number): number {
  const penalty = issues.reduce((sum, issue) => sum + severityPenalties[issue.severity], 0);
  const normalized = Math.min(penalty, penalty / (Math.max(1, fileCount) / 10));
  return Math.max(0, Math.round(100 - normalized));
}

/**
 * Next.js-specific patterns: `"use client"`/`"use server"` directives Next.js ignores, client
 * components that export metadata, are async, import server-only modules or read server
 * environment variables, `<img>` instead of `next/image`, server `fetch` calls without a
 * caching strategy, and dynamic routes without `generateMetadata`. Runs only for projects
 * that depend on `next`, whichever way the aspect was selected.
 */
export class NextjsPatternsAspect implements AuditAspect {
  public readonly id = 'nextjs-patterns' as AspectId;
  /** Path aliases come from the tsconfig chain, which may extend a config outside the project. */
  public readonly cacheInputs: ReadonlyArray<AspectCacheInput> = ['compiler-config'];
  public readonly name = 'Next.js Patterns';

  public async run(context: AuditContext): Promise<AspectResult> {
    const packageJson = await readPackageJson(context);
    const isNextProject =
      packageJson !== undefined && getAllDependencyNames(packageJson).includes('next');
    if (!isNextProject) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'Not a Next.js project; skipped.',
        details: 'package.json does not depend on next, so the Next.js checks do not apply.',
        issues: [],
      };
    }

    const ignoreFilter = await createGitignoreFilter(context);
    const toRelative = (file: string): string => toRelativePosixPath(file, context.projectRoot);
    const projectPaths = context.files
      .filter((file) => isScannedFile(context, ignoreFilter, file))
      .map((file) => toRelative(file));
    const traversablePaths = new Set(
      context.files
        .filter((file) => isTraversableFile(context, ignoreFilter, file))
        .map((file) => toRelative(file)),
    );
    const changedFiles = context.isPullRequestMode ? await context.getChangedFiles() : undefined;
    const candidates = (changedFiles ?? context.files)
      .filter((file) => isScannedFile(context, ignoreFilter, file, reportedExtensions))
      .map((file) => toRelative(file));
    // A full audit scans the whole inventory, so retaining its text would pin every source file
    // for the run; it rereads each file for the scan instead. A PR keeps only its changed files.
    const read = createProjectReader(
      context,
      new Set(changedFiles === undefined ? [] : candidates),
    );
    const graph = await createImportGraph(context, traversablePaths, read);
    // With nothing to report on (a docs-only PR), mapping the project's imports is wasted work.
    const { clientEntries, clientRoots, serverModules }: ModuleReach =
      candidates.length === 0
        ? { clientEntries: new Map(), clientRoots: new Set(), serverModules: new Set() }
        : await findModuleReach(graph, projectPaths, read);
    const files = candidates.filter(
      (relativePath) =>
        !reachedOnlyExtensions.some((extension) => relativePath.endsWith(extension)) ||
        clientEntries.has(relativePath) ||
        clientRoots.has(relativePath),
    );
    const exposedEnvironmentVariables = await readExposedEnvironmentVariables(context);
    const inspectLayout = createLayoutInspector(context);
    const fileChanges = context.isPullRequestMode
      ? await loadFileChanges(context)
      : new Map<string, FileChange>();
    const issues: Array<AuditIssue> = [];

    for (const relativePath of files) {
      const content = await read(relativePath);
      if (content === undefined) continue;
      const clientEntry = clientEntries.get(relativePath);
      const options: NextjsAnalysisOptions = {
        exposedEnvironmentVariables,
        isSegmentCachingConfigured: await isSegmentCachingConfigured(inspectLayout, relativePath),
        ...(clientEntry === undefined
          ? {}
          : { clientEntry, isServerReachable: serverModules.has(relativePath) }),
        isVerbatimModuleSyntax: graph.isVerbatimModuleSyntax,
      };
      const findings = [...analyzeNextjsFile(relativePath, content, options)];
      const missingMetadata = await findMissingDynamicMetadata(
        inspectLayout,
        relativePath,
        content,
      );
      if (missingMetadata !== undefined) findings.push(missingMetadata);
      const marked = context.isPullRequestMode
        ? markClientBoundaryIntroduced(
            findings,
            relativePath,
            content,
            fileChanges.get(relativePath),
          )
        : findings;
      issues.push(...marked.map((finding) => toIssue(finding, relativePath)));
    }

    let summary = context.isPullRequestMode
      ? 'No Next.js source changes in this PR.'
      : 'No Next.js source files found.';
    if (issues.length > 0) {
      summary = `Found ${issues.length.toString()} Next.js pattern issue(s).`;
    } else if (files.length > 0) {
      summary = 'No Next.js pattern issues found.';
    }
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: densityScore(issues, files.length),
      summary,
      details: `Scanned ${files.length.toString()} source file(s) for misplaced directives, client components with metadata exports, async components, server-only imports or server environment variables, <img> instead of next/image, uncached server fetches and dynamic routes without generateMetadata.`,
      issues,
    };
  }
}
