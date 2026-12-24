import JSON5 from 'json5';
import path from 'node:path';
import {
  Project,
  ScriptKind,
  type ExportDeclaration,
  type ImportDeclaration,
  type SourceFile,
} from 'ts-morph';

import {
  type AuditContext,
  type ProjectGraph,
  type ProjectGraphExport,
  type ProjectGraphImportSite,
  type ProjectGraphImport,
  type ProjectGraphModule,
} from '../types';
import { createGitignoreFilter, filterSourceFiles, toRelativePosixPath } from './fileFilters';

/** Source-file extensions parsed into the project graph. */
export const graphExtensions: ReadonlyArray<string> = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];
const resolvableExtensions: ReadonlyArray<string> = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
  '/index.mjs',
  '/index.cjs',
];

/** `compilerOptions.baseUrl`/`paths` read from `tsconfig.json`, used to resolve alias imports. */
export interface PathAliasConfig {
  /** Project-relative POSIX directory the `paths` targets resolve against. */
  readonly baseUrl: string;
  readonly paths: ReadonlyMap<string, ReadonlyArray<string>>;
  /**
   * The explicit `baseUrl`, when one is set: TypeScript also resolves a bare specifier such as
   * `lib/value` against it when no `paths` pattern resolves it.
   */
  readonly bareSpecifierBase?: string;
}

/** The effective compiler options of the project's `tsconfig.json` or `jsconfig.json`. */
export interface EffectiveCompilerOptions {
  readonly pathAliases?: PathAliasConfig;
  /** `verbatimModuleSyntax`: imports are kept as written, so none is elided. */
  readonly isVerbatimModuleSyntax: boolean;
}

interface TsconfigShape {
  readonly extends?: string | ReadonlyArray<string>;
  readonly compilerOptions?: {
    readonly baseUrl?: string;
    readonly paths?: Readonly<Record<string, ReadonlyArray<string>>>;
    // eslint-disable-next-line @typescript-eslint/naming-convention -- tsconfig compiler option
    readonly verbatimModuleSyntax?: boolean;
  };
}

/** Compiler options gathered along an `extends` chain, with paths made project-relative. */
interface ResolvedOptions {
  readonly baseUrl?: string;
  readonly paths?: ReadonlyMap<string, ReadonlyArray<string>>;
  /** Directory of the config that defines `paths`: their base when no `baseUrl` is set. */
  readonly pathsDirectory?: string;
  readonly isVerbatimModuleSyntax?: boolean;
}

/** How deep an `extends` chain is followed before giving up on a cycle or a long chain. */
const maximumExtendsDepth = 5;

function extendsTargets(config: TsconfigShape): ReadonlyArray<string> {
  if (config.extends === undefined) return [];
  return typeof config.extends === 'string' ? [config.extends] : config.extends;
}

/**
 * Reads one config file and the local configs it `extends` (relative specifiers only; a
 * package such as `@tsconfig/next` is not in the project). Later configs override earlier
 * ones and the file itself overrides what it extends, as TypeScript does.
 */
async function readConfigChain(
  context: AuditContext,
  configPath: string,
  depth: number,
): Promise<ResolvedOptions | undefined> {
  if (depth > maximumExtendsDepth) return undefined;
  let config: TsconfigShape;
  try {
    config = JSON5.parse<TsconfigShape>(await context.readFile(configPath));
  } catch {
    return undefined;
  }

  const directory = path.posix.dirname(configPath);
  let inherited: ResolvedOptions = {};
  for (const target of extendsTargets(config)) {
    if (!target.startsWith('.')) continue;
    const targetPath = path.posix.join(directory, target);
    const parent = await readConfigChain(
      context,
      targetPath.endsWith('.json') ? targetPath : `${targetPath}.json`,
      depth + 1,
    );
    if (parent !== undefined) inherited = { ...inherited, ...parent };
  }

  const options = config.compilerOptions ?? {};
  return {
    ...inherited,
    ...(options.baseUrl === undefined
      ? {}
      : { baseUrl: path.posix.normalize(path.posix.join(directory, options.baseUrl)) }),
    ...(options.paths === undefined
      ? {}
      : { paths: new Map(Object.entries(options.paths)), pathsDirectory: directory }),
    ...(options.verbatimModuleSyntax === undefined
      ? {}
      : { isVerbatimModuleSyntax: options.verbatimModuleSyntax }),
  };
}

/**
 * Reads the effective compiler options of `tsconfig.json`, or of `jsconfig.json` in a
 * JavaScript project, following local `extends` chains.
 */
export async function loadCompilerOptions(
  context: AuditContext,
): Promise<EffectiveCompilerOptions> {
  const resolved =
    (await readConfigChain(context, 'tsconfig.json', 0)) ??
    (await readConfigChain(context, 'jsconfig.json', 0));
  const isVerbatimModuleSyntax = resolved?.isVerbatimModuleSyntax === true;
  if (resolved?.paths === undefined && resolved?.baseUrl === undefined) {
    return { isVerbatimModuleSyntax };
  }
  return {
    isVerbatimModuleSyntax,
    pathAliases: {
      baseUrl: resolved.baseUrl ?? resolved.pathsDirectory ?? '.',
      paths: resolved.paths ?? new Map(),
      ...(resolved.baseUrl === undefined ? {} : { bareSpecifierBase: resolved.baseUrl }),
    },
  };
}

/** Reads the `baseUrl`/`paths` (if any) that resolve path-alias imports; see `loadCompilerOptions`. */
export async function loadPathAliasConfig(
  context: AuditContext,
): Promise<PathAliasConfig | undefined> {
  const options = await loadCompilerOptions(context);
  return options.pathAliases;
}

function resolveCandidatePath(
  basePath: string,
  knownFiles: ReadonlySet<string>,
): string | undefined {
  if (knownFiles.has(basePath)) return basePath;

  for (const extension of resolvableExtensions) {
    const candidate = `${basePath}${extension}`;
    if (knownFiles.has(candidate)) return candidate;
  }
  return undefined;
}

/** Resolves a relative import specifier to one of the project's known relative paths, if any. */
function resolveRelativeImport(
  fromFile: string,
  specifier: string,
  knownFiles: ReadonlySet<string>,
): string | undefined {
  const basePath = path.posix.join(path.posix.dirname(fromFile), specifier);
  return resolveCandidatePath(basePath, knownFiles);
}

/** The text a `paths` pattern's single `*` stands for in a specifier, if the pattern matches. */
function wildcardMatch(pattern: string, specifier: string): string | undefined {
  const starIndex = pattern.indexOf('*');
  const prefix = pattern.slice(0, starIndex);
  const suffix = pattern.slice(starIndex + 1);
  const isMatch =
    specifier.length >= prefix.length + suffix.length &&
    specifier.startsWith(prefix) &&
    specifier.endsWith(suffix);
  return isMatch ? specifier.slice(prefix.length, specifier.length - suffix.length) : undefined;
}

/**
 * The `paths` entry TypeScript applies to a specifier, with the text its `*` matched: an exact
 * pattern first, else the matching wildcard pattern with the longest prefix.
 */
function matchPathPattern(
  specifier: string,
  paths: ReadonlyMap<string, ReadonlyArray<string>>,
): { readonly targets: ReadonlyArray<string>; readonly matched: string } | undefined {
  const exactTargets = paths.get(specifier);
  if (exactTargets !== undefined && !specifier.includes('*')) {
    return { targets: exactTargets, matched: '' };
  }
  let best: { targets: ReadonlyArray<string>; matched: string; prefixLength: number } | undefined;
  for (const [pattern, targets] of paths) {
    if (pattern.split('*').length !== 2) continue;
    const matched = wildcardMatch(pattern, specifier);
    const prefixLength = pattern.indexOf('*');
    if (matched !== undefined && (best === undefined || prefixLength > best.prefixLength)) {
      best = { targets, matched, prefixLength };
    }
  }
  return best;
}

/**
 * Resolves a non-relative import specifier via `tsconfig.json`'s `paths` aliases, then against
 * an explicit `baseUrl`, the way TypeScript's module resolution does.
 */
function resolveAliasImport(
  specifier: string,
  aliasConfig: PathAliasConfig,
  knownFiles: ReadonlySet<string>,
): string | undefined {
  const match = matchPathPattern(specifier, aliasConfig.paths);
  for (const target of match?.targets ?? []) {
    const resolvedTarget = target.replace('*', match?.matched ?? '');
    const basePath = path.posix.normalize(path.posix.join(aliasConfig.baseUrl, resolvedTarget));
    const resolved = resolveCandidatePath(basePath, knownFiles);
    if (resolved !== undefined) return resolved;
  }
  if (aliasConfig.bareSpecifierBase === undefined) return undefined;
  const basePath = path.posix.normalize(path.posix.join(aliasConfig.bareSpecifierBase, specifier));
  return resolveCandidatePath(basePath, knownFiles);
}

function extractNamedImports(importDeclaration: ImportDeclaration): ReadonlyArray<string> {
  const names: Array<string> = [];
  for (const namedImport of importDeclaration.getNamedImports()) {
    names.push(namedImport.getName());
  }
  const defaultImport = importDeclaration.getDefaultImport();
  if (defaultImport) names.push('default');
  const namespaceImport = importDeclaration.getNamespaceImport();
  if (namespaceImport) names.push('*');
  return names;
}

function extractNamedExports(exportDeclaration: ExportDeclaration): ReadonlyArray<string> {
  const names: Array<string> = [];
  for (const namedExport of exportDeclaration.getNamedExports()) {
    names.push(namedExport.getName());
  }
  if (exportDeclaration.isNamespaceExport()) names.push('*');
  return names;
}

/** Resolves a module specifier (relative or, if `aliasConfig` is set, a `tsconfig.json` path alias). */
export function resolveSpecifier(
  relativePath: string,
  specifier: string,
  knownFiles: ReadonlySet<string>,
  aliasConfig: PathAliasConfig | undefined,
): string | undefined {
  if (specifier.startsWith('.')) return resolveRelativeImport(relativePath, specifier, knownFiles);
  if (aliasConfig === undefined) return undefined;
  return resolveAliasImport(specifier, aliasConfig, knownFiles);
}

interface CollectedImports {
  readonly imports: Array<ProjectGraphImport>;
  readonly unresolvedImports: Array<string>;
  readonly nonProjectImports: Array<ProjectGraphImportSite>;
}

function collectImports(
  sourceFile: SourceFile,
  relativePath: string,
  knownFiles: ReadonlySet<string>,
  aliasConfig: PathAliasConfig | undefined,
): CollectedImports {
  const imports: Array<ProjectGraphImport> = [];
  const unresolvedImports: Array<string> = [];
  const nonProjectImports: Array<ProjectGraphImportSite> = [];

  const recordUnresolved = (specifier: string, line: number): void => {
    if (specifier.startsWith('.')) unresolvedImports.push(specifier);
    nonProjectImports.push({ specifier, line });
  };

  for (const importDeclaration of sourceFile.getImportDeclarations()) {
    const specifier = importDeclaration.getModuleSpecifierValue();
    const resolvedPath = resolveSpecifier(relativePath, specifier, knownFiles, aliasConfig);
    if (resolvedPath === undefined) {
      recordUnresolved(specifier, importDeclaration.getStartLineNumber());
      continue;
    }

    imports.push({
      resolvedPath,
      specifier,
      importedNames: extractNamedImports(importDeclaration),
      line: importDeclaration.getStartLineNumber(),
    });
  }

  // Re-exports (`export { foo } from './bar'`, `export * from './bar'`) still
  // depend on the source module, so they count as dependency edges too —
  // otherwise cycles that pass through a barrel file go undetected.
  for (const exportDeclaration of sourceFile.getExportDeclarations()) {
    const specifier = exportDeclaration.getModuleSpecifierValue();
    if (specifier === undefined) continue;

    const resolvedPath = resolveSpecifier(relativePath, specifier, knownFiles, aliasConfig);
    if (resolvedPath === undefined) {
      recordUnresolved(specifier, exportDeclaration.getStartLineNumber());
      continue;
    }

    imports.push({
      resolvedPath,
      specifier,
      importedNames: extractNamedExports(exportDeclaration),
      line: exportDeclaration.getStartLineNumber(),
    });
  }

  return { imports, unresolvedImports, nonProjectImports };
}

function collectExports(sourceFile: SourceFile): ReadonlyArray<ProjectGraphExport> {
  const exportEntries: Array<ProjectGraphExport> = [];
  const seen = new Set<string>();

  const addExport = (name: string, line: number): void => {
    if (seen.has(name)) return;
    seen.add(name);
    exportEntries.push({ name, line });
  };

  // getExportedDeclarations keys are the exported names themselves; re-exports
  // (`export { foo } from './bar'`) resolve to a declaration in the *source*
  // module, not this one, so they're naturally excluded here.
  for (const [name, declarations] of sourceFile.getExportedDeclarations()) {
    const [firstDeclaration] = declarations;
    if (firstDeclaration === undefined) continue;
    if (firstDeclaration.getSourceFile() !== sourceFile) continue;
    addExport(name, firstDeclaration.getStartLineNumber());
  }

  return exportEntries;
}

function scriptKindFor(filePath: string): ScriptKind {
  if (filePath.endsWith('.tsx')) return ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ScriptKind.JSX;
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs') || filePath.endsWith('.cjs')) {
    return ScriptKind.JS;
  }
  return ScriptKind.TS;
}

function findCycles(
  modules: ReadonlyMap<string, ProjectGraphModule>,
): ReadonlyArray<ReadonlyArray<string>> {
  const cycles: Array<ReadonlyArray<string>> = [];
  const visited = new Set<string>();
  const stack: Array<string> = [];
  const stackSet = new Set<string>();

  const visit = (filePath: string): void => {
    if (stackSet.has(filePath)) {
      const cycleStart = stack.indexOf(filePath);
      cycles.push([...stack.slice(cycleStart), filePath]);
      return;
    }
    if (visited.has(filePath)) return;

    visited.add(filePath);
    stack.push(filePath);
    stackSet.add(filePath);

    const module = modules.get(filePath);
    if (module) {
      for (const importEntry of module.imports) {
        visit(importEntry.resolvedPath);
      }
    }

    stack.pop();
    stackSet.delete(filePath);
  };

  for (const filePath of modules.keys()) {
    visit(filePath);
  }

  return cycles;
}

export interface ProjectGraphOptions {
  /**
   * Extra project-relative POSIX paths that imports may resolve to without becoming modules of
   * the graph themselves. In PR mode the graph only parses the changed files, so an import of an
   * unchanged file stays unresolved unless the full project inventory is passed here.
   */
  readonly resolvableFiles?: ReadonlyArray<string>;
}

/**
 * Builds the shared import/export graph for a project from `context.files`,
 * reading each file's content via `context.readFile`. Uses a dedicated,
 * in-memory ts-morph `Project` (keyed by each file's real relative path, not
 * a mangled temp name) so ts-morph's own export/declaration resolution works
 * correctly; the project is discarded once the graph is built. Unparseable
 * files are skipped.
 */
export async function buildProjectGraph(
  context: AuditContext,
  options: ProjectGraphOptions = {},
): Promise<ProjectGraph> {
  const gitignoreFilter = await createGitignoreFilter(context);
  const sourceFiles = await filterSourceFiles(context, gitignoreFilter, graphExtensions);

  const relativePaths = sourceFiles.map((file) => toRelativePosixPath(file, context.projectRoot));
  const knownFiles = new Set([...relativePaths, ...(options.resolvableFiles ?? [])]);
  const aliasConfig = await loadPathAliasConfig(context);

  const project = new Project({
    useInMemoryFileSystem: true,
    skipFileDependencyResolution: true,
  });

  const modules = new Map<string, ProjectGraphModule>();

  for (const [index, filePath] of sourceFiles.entries()) {
    const relativePath = relativePaths[index];
    if (relativePath === undefined) continue;

    let content: string;
    try {
      content = await context.readFile(filePath);
    } catch {
      continue;
    }

    let sourceFile: SourceFile;
    try {
      sourceFile = project.createSourceFile(`/${relativePath}`, content, {
        scriptKind: scriptKindFor(relativePath),
        overwrite: true,
      });
    } catch {
      continue;
    }

    const { imports, unresolvedImports, nonProjectImports } = collectImports(
      sourceFile,
      relativePath,
      knownFiles,
      aliasConfig,
    );
    modules.set(relativePath, {
      filePath: relativePath,
      imports,
      exports: collectExports(sourceFile),
      unresolvedImports,
      nonProjectImports,
    });
  }

  return {
    modules,
    circularDependencies: findCycles(modules),
  };
}
