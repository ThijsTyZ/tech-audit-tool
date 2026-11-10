import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Project, ScriptKind, type Node, type SourceFile } from 'ts-morph';

function createInMemoryProject(options?: { readonly isLibExcluded?: boolean }): Project {
  return new Project({
    useInMemoryFileSystem: true,
    skipFileDependencyResolution: true,
    ...(options?.isLibExcluded === true ? { compilerOptions: { noLib: true } } : {}),
  });
}

/**
 * Shared, throwaway ts-morph `Project` used to parse individual file contents
 * in isolation (no real tsconfig/type-checking). `useInMemoryFileSystem`
 * keeps parsing self-contained — aspects call this with content already
 * fetched via `AuditContext.readFile`, never touching disk directly.
 */
const project = createInMemoryProject();

/**
 * Source text a shared parse cache holds by default before it stops caching new files. The
 * ASTs take a multiple of this in heap, so the budget bounds the memory a large repository
 * can pin for the length of a run.
 */
const defaultMaxCachedCharacters = 32 * 1024 * 1024;

/** Marks a parse that failed, so the failure is cached too. */
const failedParse = Symbol('failedParse');

/** Source files owned by a shared cache: callers must not dispose them. */
const sharedSourceFiles = new WeakSet<SourceFile>();

function scriptKindFor(filePath: string): ScriptKind {
  if (filePath.endsWith('.tsx')) return ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ScriptKind.JSX;
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs') || filePath.endsWith('.cjs')) {
    return ScriptKind.JS;
  }
  return ScriptKind.TS;
}

function createUniqueSourceFile(
  targetProject: Project,
  filePath: string,
  content: string,
  scriptKind: ScriptKind,
): SourceFile | undefined {
  // A fresh, unique in-memory path per call avoids collisions when the same
  // filePath is parsed more than once (e.g. across aspects, or re-runs). The
  // uuid is inserted before the extension (rather than appended after it) so
  // the path still ends in a real extension — the TS checker classifies a
  // file's script kind from its extension for some operations (e.g. resolving
  // a parameter's full type via `Node.getType()`) independently of the
  // explicit `scriptKind` passed to `createSourceFile`, and a non-standard
  // trailing extension like `.tmp` silently degrades those to `any`.
  const { dir, name, ext } = path.posix.parse(filePath);
  const uniquePath = path.posix.join(dir, `${name}.${randomUUID()}${ext}`);

  try {
    const sourceFile = targetProject.createSourceFile(uniquePath, content, {
      scriptKind,
      overwrite: true,
    });
    return sourceFile;
  } catch {
    return undefined;
  }
}

export interface ParseCacheStats {
  /** Parses answered from the cache. */
  readonly hits: number;
  /** Parses that ran and were stored for later callers. */
  readonly misses: number;
  /** Parses that ran without being stored, because the cache was full. */
  readonly uncached: number;
}

/**
 * Parsed files shared by everything that runs inside one audit run, so aspects analysing
 * the same file reuse one AST instead of each parsing it again.
 *
 * Every entry gets a project of its own, without the standard library (`noLib`). Some
 * ts-morph APIs (`isExported()`, for one) build a program and type checker behind the scenes
 * over every file of the project. With one file per project that program is built once and
 * then reused by every aspect, instead of being rebuilt over all cached files whenever one
 * is added; leaving out the library keeps hundreds of such programs small. Export and
 * symbol lookups only need the file itself, so their answers are unchanged, but type
 * answers that involve library types (`getType()`) would differ: no caller uses those.
 * Shared files are read-only by convention; no caller mutates an AST it parsed.
 */
class SharedParseCache {
  private isDisposed = false;
  /** Per script kind, because the same text parses differently as TS, TSX or JS. */
  private readonly entries = new Map<ScriptKind, Map<string, SourceFile | typeof failedParse>>();
  private cachedCharacters = 0;
  private hits = 0;
  private misses = 0;
  private uncached = 0;

  public constructor(private readonly maxCachedCharacters: number) {}

  /** The cached parse, or `undefined` when this content has to be parsed without the cache. */
  public parse(
    filePath: string,
    content: string,
    scriptKind: ScriptKind,
  ): { readonly sourceFile: SourceFile | undefined } | undefined {
    if (this.isDisposed) return undefined;

    let entriesForKind = this.entries.get(scriptKind);
    const cached = entriesForKind?.get(content);
    if (cached !== undefined) {
      this.hits += 1;
      return { sourceFile: cached === failedParse ? undefined : cached };
    }

    if (this.cachedCharacters + content.length > this.maxCachedCharacters) {
      this.uncached += 1;
      return undefined;
    }

    const sourceFile = createUniqueSourceFile(
      createInMemoryProject({ isLibExcluded: true }),
      filePath,
      content,
      scriptKind,
    );
    if (sourceFile !== undefined) sharedSourceFiles.add(sourceFile);
    if (entriesForKind === undefined) {
      entriesForKind = new Map();
      this.entries.set(scriptKind, entriesForKind);
    }
    entriesForKind.set(content, sourceFile ?? failedParse);
    this.cachedCharacters += content.length;
    this.misses += 1;
    return { sourceFile };
  }

  public getStats(): ParseCacheStats {
    return { hits: this.hits, misses: this.misses, uncached: this.uncached };
  }

  /**
   * Releases every cached AST. The references are dropped rather than each file removed from
   * its project: removal walks every wrapped node and costs more than the parses it saved,
   * while dropping lets the garbage collector reclaim them in bulk. Later parses (e.g. from a
   * timed-out aspect) bypass the cache.
   */
  public dispose(): void {
    this.isDisposed = true;
    this.entries.clear();
  }
}

const activeParseCache = new AsyncLocalStorage<SharedParseCache>();

export interface SharedParseCacheOptions {
  /** Source text to cache before new files are parsed uncached again. */
  readonly maxCachedCharacters?: number;
}

/**
 * Runs `work` with a parse cache that every `parseSourceFile` call inside it (including
 * calls in callbacks and timers it starts) shares. The cache, and every AST in it, is
 * released when `work` settles.
 */
export async function runWithSharedParseCache<T>(
  work: () => Promise<T>,
  options?: SharedParseCacheOptions,
): Promise<{ readonly result: T; readonly stats: ParseCacheStats }> {
  const cache = new SharedParseCache(options?.maxCachedCharacters ?? defaultMaxCachedCharacters);
  try {
    const result = await activeParseCache.run(cache, work);
    return { result, stats: cache.getStats() };
  } finally {
    cache.dispose();
  }
}

/**
 * Parses source text into a ts-morph `SourceFile` for AST-based analysis, or
 * returns `undefined` if the content fails to parse (e.g. a syntax error in
 * work-in-progress code). Outside a shared parse cache, each call creates its
 * own in-memory file so parse state never leaks between unrelated files.
 *
 * Inside `runWithSharedParseCache`, identical content of the same script kind
 * returns the same, shared `SourceFile`: treat it as read-only. Callers still
 * call `disposeSourceFile` when done; for a shared file that is a no-op.
 *
 * `filePath` only needs to carry the right extension for ts-morph to pick the
 * correct parser (TS vs TSX vs JS); it does not need to exist on disk.
 */
export function parseSourceFile(filePath: string, content: string): SourceFile | undefined {
  const scriptKind = scriptKindFor(filePath);
  const shared = activeParseCache.getStore()?.parse(filePath, content, scriptKind);
  if (shared !== undefined) return shared.sourceFile;
  return createUniqueSourceFile(project, filePath, content, scriptKind);
}

/**
 * Removes a `SourceFile` from the shared project once an aspect is done with
 * it, so long-running processes (e.g. auditing many files in one run) don't
 * accumulate unbounded in-memory ASTs. A file owned by a shared parse cache is
 * left alone: other aspects may still use it, and the cache releases it at the
 * end of the run.
 */
export function disposeSourceFile(sourceFile: SourceFile): void {
  if (sharedSourceFiles.has(sourceFile)) return;
  project.removeSourceFile(sourceFile);
}

/**
 * Returns the 1-based line number a node starts on, matching the convention
 * used throughout the codebase for `AuditIssue.line`.
 */
export function getNodeLine(node: Node): number {
  return node.getStartLineNumber();
}

/**
 * Returns the trimmed text of the line a node starts on, for use as an
 * `AuditIssue.snippet`. Falls back to the node's own trimmed text if the line
 * can't be resolved.
 */
export function getNodeLineText(node: Node): string {
  const sourceFile = node.getSourceFile();
  const lineNumber = getNodeLine(node);
  const lineText = sourceFile.getFullText().split('\n')[lineNumber - 1];
  return (lineText ?? node.getText()).trim();
}
