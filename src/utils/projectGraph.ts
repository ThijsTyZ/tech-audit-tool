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
  type ProjectGraphExternalImport,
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
interface PathAliasConfig {
  readonly baseUrl: string;
  readonly paths: ReadonlyMap<string, ReadonlyArray<string>>;
}

interface TsconfigShape {
  readonly compilerOptions?: {
    readonly baseUrl?: string;
    readonly paths?: Readonly<Record<string, ReadonlyArray<string>>>;
  };
}

/** Reads `tsconfig.json`'s `baseUrl`/`paths` (if any) to support resolving path-alias imports. */
async function loadPathAliasConfig(context: AuditContext): Promise<PathAliasConfig | undefined> {
  let content: string;
  try {
    content = await context.readFile('tsconfig.json');
  } catch {
    return undefined;
  }

  let config: TsconfigShape;
  try {
    config = JSON5.parse<TsconfigShape>(content);
  } catch {
    return undefined;
  }

  const paths = config.compilerOptions?.paths;
  if (paths === undefined) return undefined;

  return {
    baseUrl: config.compilerOptions?.baseUrl ?? '.',
    paths: new Map(Object.entries(paths)),
  };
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

/** Resolves a non-relative import specifier via `tsconfig.json`'s `paths` aliases, if configured. */
function resolveAliasImport(
  specifier: string,
  aliasConfig: PathAliasConfig,
  knownFiles: ReadonlySet<string>,
): string | undefined {
  for (const [pattern, targets] of aliasConfig.paths) {
    const isWildcard = pattern.endsWith('*');
    const prefix = isWildcard ? pattern.slice(0, -1) : pattern;
    if (isWildcard ? !specifier.startsWith(prefix) : specifier !== pattern) continue;

    const wildcardMatch = isWildcard ? specifier.slice(prefix.length) : '';
    for (const target of targets) {
      const resolvedTarget = target.endsWith('*')
        ? `${target.slice(0, -1)}${wildcardMatch}`
        : target;
      const basePath = path.posix.normalize(path.posix.join(aliasConfig.baseUrl, resolvedTarget));
      const resolved = resolveCandidatePath(basePath, knownFiles);
      if (resolved !== undefined) return resolved;
    }
  }
  return undefined;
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
function resolveSpecifier(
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
  readonly externalImports: Array<ProjectGraphExternalImport>;
}

function collectImports(
  sourceFile: SourceFile,
  relativePath: string,
  knownFiles: ReadonlySet<string>,
  aliasConfig: PathAliasConfig | undefined,
): CollectedImports {
  const imports: Array<ProjectGraphImport> = [];
  const unresolvedImports: Array<string> = [];
  const externalImports: Array<ProjectGraphExternalImport> = [];

  const recordUnresolved = (specifier: string, line: number): void => {
    if (specifier.startsWith('.')) {
      unresolvedImports.push(specifier);
    } else if (!specifier.startsWith('/')) {
      externalImports.push({ specifier, line });
    }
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

  return { imports, unresolvedImports, externalImports };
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

    const { imports, unresolvedImports, externalImports } = collectImports(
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
      externalImports,
    });
  }

  return {
    modules,
    circularDependencies: findCycles(modules),
  };
}
