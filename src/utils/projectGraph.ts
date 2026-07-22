import path from 'node:path';
import { Project, ScriptKind, type ImportDeclaration, type SourceFile } from 'ts-morph';

import {
  type AuditContext,
  type ProjectGraph,
  type ProjectGraphExport,
  type ProjectGraphImport,
  type ProjectGraphModule,
} from '../types';
import { createGitignoreFilter, filterSourceFiles, toRelativePosixPath } from './fileFilters';

const graphExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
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
];

/** Resolves a relative import specifier to one of the project's known relative paths, if any. */
function resolveRelativeImport(
  fromFile: string,
  specifier: string,
  knownFiles: ReadonlySet<string>,
): string | undefined {
  const basePath = path.posix.join(path.posix.dirname(fromFile), specifier);
  if (knownFiles.has(basePath)) return basePath;

  for (const extension of resolvableExtensions) {
    const candidate = `${basePath}${extension}`;
    if (knownFiles.has(candidate)) return candidate;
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

function collectImports(
  sourceFile: SourceFile,
  relativePath: string,
  knownFiles: ReadonlySet<string>,
): { readonly imports: Array<ProjectGraphImport>; readonly unresolvedImports: Array<string> } {
  const imports: Array<ProjectGraphImport> = [];
  const unresolvedImports: Array<string> = [];

  for (const importDeclaration of sourceFile.getImportDeclarations()) {
    const specifier = importDeclaration.getModuleSpecifierValue();
    if (!specifier.startsWith('.')) continue;

    const resolvedPath = resolveRelativeImport(relativePath, specifier, knownFiles);
    if (resolvedPath === undefined) {
      unresolvedImports.push(specifier);
      continue;
    }

    imports.push({
      resolvedPath,
      specifier,
      importedNames: extractNamedImports(importDeclaration),
      line: importDeclaration.getStartLineNumber(),
    });
  }

  return { imports, unresolvedImports };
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

/**
 * Builds the shared import/export graph for a project from `context.files`,
 * reading each file's content via `context.readFile`. Uses a dedicated,
 * in-memory ts-morph `Project` (keyed by each file's real relative path, not
 * a mangled temp name) so ts-morph's own export/declaration resolution works
 * correctly; the project is discarded once the graph is built. Unparseable
 * files are skipped.
 */
export async function buildProjectGraph(context: AuditContext): Promise<ProjectGraph> {
  const gitignoreFilter = await createGitignoreFilter(context);
  const sourceFiles = await filterSourceFiles(context, gitignoreFilter, graphExtensions);

  const relativePaths = sourceFiles.map((file) => toRelativePosixPath(file, context.projectRoot));
  const knownFiles = new Set(relativePaths);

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

    const { imports, unresolvedImports } = collectImports(sourceFile, relativePath, knownFiles);
    modules.set(relativePath, {
      filePath: relativePath,
      imports,
      exports: collectExports(sourceFile),
      unresolvedImports,
    });
  }

  return {
    modules,
    circularDependencies: findCycles(modules),
  };
}
