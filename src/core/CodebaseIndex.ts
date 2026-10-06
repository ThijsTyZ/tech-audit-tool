import {
  Node,
  SyntaxKind,
  type CallExpression,
  type FunctionDeclaration,
  type SourceFile,
  type VariableDeclaration,
} from 'ts-morph';

import { type AuditContext, type ProjectGraph } from '../types';
import { disposeSourceFile, parseSourceFile } from '../utils/astParser';

/** A network/API call site found in a module. */
export interface ApiCallFact {
  readonly callee: string;
  readonly line: number;
  /** Name of the enclosing function or component, if any. */
  readonly enclosingFunction?: string;
  /**
   * Whether a failure of this call is handled: wrapped in a `try` with a `catch`,
   * chained with a catch handler or a two-argument then, or — for data-fetching hooks —
   * reading `error`/`isError` from the result or passing an `onError` option.
   */
  readonly isErrorHandled: boolean;
}

/** Structural facts about one module, derived from the project graph and its AST. */
export interface ModuleFacts {
  readonly filePath: string;
  readonly lineCount: number;
  readonly exports: ReadonlyArray<string>;
  /** Project-relative paths this module imports (resolved graph edges). */
  readonly internalImports: ReadonlyArray<string>;
  /** Package specifiers this module imports (anything not resolved to a project file). */
  readonly packageImports: ReadonlyArray<string>;
  /** Project-relative paths of modules that import this one. */
  readonly importedBy: ReadonlyArray<string>;
  /** Exported names that no other module imports. */
  readonly unusedExports: ReadonlyArray<string>;
  /** React-style components (PascalCase functions that return JSX). */
  readonly components: ReadonlyArray<string>;
  /** Custom hooks declared in the module (`useXxx` functions). */
  readonly hooks: ReadonlyArray<string>;
  readonly apiCalls: ReadonlyArray<ApiCallFact>;
}

/** Queryable structural index of a codebase. */
export interface CodebaseIndex {
  readonly modules: ReadonlyArray<ModuleFacts>;
  readonly circularDependencies: ReadonlyArray<ReadonlyArray<string>>;
}

const httpMethodNames: ReadonlySet<string> = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'head',
  'options',
  'request',
]);

/** Clients called directly (`fetch(url)`, `axios(config)`) or via an HTTP method (`axios.get`). */
const httpClientNames: ReadonlySet<string> = new Set(['fetch', 'axios', 'ky', 'got', '$fetch']);

/** Data-fetching hooks whose error state is exposed on the returned object. */
const dataFetchingHookNames: ReadonlySet<string> = new Set([
  'useQuery',
  'useInfiniteQuery',
  'useSuspenseQuery',
  'useMutation',
  'useSWR',
  'useSWRMutation',
  'useFetch',
]);

/** Result properties whose reading means the hook's failure state is handled. */
const errorStatePropertyNames: ReadonlySet<string> = new Set(['error', 'isError']);

const promiseCombinatorNames: ReadonlySet<string> = new Set(['all', 'allSettled', 'any', 'race']);

function isPascalCase(name: string): boolean {
  return /^[A-Z][A-Za-z0-9]*$/.test(name);
}

function isHookName(name: string): boolean {
  return /^use[A-Z0-9]/.test(name);
}

/** Returns the callee name when `call` is an HTTP/API call we recognize, e.g. `axios.get`. */
function getApiCallee(call: CallExpression): string | undefined {
  const expression = call.getExpression();
  if (Node.isIdentifier(expression)) {
    const name = expression.getText();
    if (httpClientNames.has(name) || dataFetchingHookNames.has(name)) return name;
    return undefined;
  }

  if (Node.isPropertyAccessExpression(expression)) {
    const target = expression.getExpression();
    const methodName = expression.getName();
    const targetName = Node.isIdentifier(target) ? target.getText() : undefined;
    if (targetName === undefined) return undefined;
    if (targetName === 'window' && methodName === 'fetch') return 'fetch';
    if (httpClientNames.has(targetName) && httpMethodNames.has(methodName)) {
      return `${targetName}.${methodName}`;
    }
  }
  return undefined;
}

/** Whether `node` is a promise combined by `Promise.all(...)` and friends, e.g. `[fetch(a)]`. */
function isPromiseCombinatorArgument(node: Node): boolean {
  const call = node.getParent();
  if (!Node.isCallExpression(call) || !call.getArguments().includes(node)) return false;
  const expression = call.getExpression();
  return (
    Node.isPropertyAccessExpression(expression) &&
    expression.getExpression().getText() === 'Promise' &&
    promiseCombinatorNames.has(expression.getName())
  );
}

/**
 * Whether the promise returned by `call` is awaited, directly or through a promise chain
 * (`await fetch(url).then(...)`) or a combinator (`await Promise.all([fetch(url)])`).
 * Only then can a surrounding `try/catch` observe its rejection.
 */
function isAwaited(call: CallExpression): boolean {
  let current: Node = call;
  for (;;) {
    const parent = current.getParent();
    if (parent === undefined) return false;
    if (Node.isAwaitExpression(parent)) return true;

    if (Node.isParenthesizedExpression(parent) || Node.isArrayLiteralExpression(parent)) {
      current = parent;
    } else if (Node.isPropertyAccessExpression(parent) && parent.getExpression() === current) {
      const chainedCall = parent.getParent();
      if (!Node.isCallExpression(chainedCall)) return false;
      current = chainedCall;
    } else if (isPromiseCombinatorArgument(current)) {
      current = parent;
    } else {
      return false;
    }
  }
}

function isInsideTryWithCatch(node: Node): boolean {
  for (const ancestor of node.getAncestors()) {
    if (Node.isTryStatement(ancestor)) {
      const catchClause = ancestor.getCatchClause();
      const tryBlock = ancestor.getTryBlock();
      const isInTryBlock = tryBlock.getPos() <= node.getPos() && node.getEnd() <= tryBlock.getEnd();
      if (catchClause !== undefined && isInTryBlock) return true;
    }
    // A rejection never crosses a function boundary synchronously.
    if (Node.isFunctionLikeDeclaration(ancestor)) return false;
  }
  return false;
}

/** Walks up the promise chain built on the call, looking for a rejection handler. */
function hasChainedRejectionHandler(call: CallExpression): boolean {
  let current: Node = call;
  for (;;) {
    const parent = current.getParent();
    if (parent === undefined) return false;

    if (Node.isAwaitExpression(parent) || Node.isParenthesizedExpression(parent)) {
      current = parent;
      continue;
    }
    if (!Node.isPropertyAccessExpression(parent) || parent.getExpression() !== current) {
      return false;
    }

    const chainedCall = parent.getParent();
    if (!Node.isCallExpression(chainedCall)) return false;

    const methodName = parent.getName();
    if (methodName === 'catch') return true;
    if (methodName === 'then' && chainedCall.getArguments().length >= 2) return true;
    current = chainedCall;
  }
}

function objectLiteralHasErrorHandler(node: Node | undefined): boolean {
  if (!Node.isObjectLiteralExpression(node)) return false;
  return node
    .getProperties()
    .some((property) =>
      Node.isPropertyAssignment(property) || Node.isMethodDeclaration(property)
        ? property.getName() === 'onError'
        : Node.isShorthandPropertyAssignment(property) && property.getName() === 'onError',
    );
}

/** A data-fetching hook's error is handled when its error state is read or `onError` is set. */
function isHookErrorHandled(call: CallExpression): boolean {
  if (call.getArguments().some((argument) => objectLiteralHasErrorHandler(argument))) return true;

  const parent = call.getParent();
  if (Node.isVariableDeclaration(parent)) {
    const nameNode = parent.getNameNode();
    if (Node.isObjectBindingPattern(nameNode)) {
      return nameNode.getElements().some((element) => {
        const propertyName = element.getPropertyNameNode()?.getText() ?? element.getName();
        return errorStatePropertyNames.has(propertyName);
      });
    }
    if (Node.isIdentifier(nameNode)) {
      // Result kept in a variable: handled if its error state is read anywhere in the file.
      const variableName = nameNode.getText();
      return call
        .getSourceFile()
        .getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)
        .some(
          (access) =>
            access.getExpression().getText() === variableName &&
            errorStatePropertyNames.has(access.getName()),
        );
    }
  }
  return false;
}

function getEnclosingFunctionName(node: Node): string | undefined {
  for (const ancestor of node.getAncestors()) {
    if (Node.isFunctionDeclaration(ancestor) || Node.isMethodDeclaration(ancestor)) {
      const name = ancestor.getName();
      if (name !== undefined) return name;
    }
    if (Node.isArrowFunction(ancestor) || Node.isFunctionExpression(ancestor)) {
      const holder = ancestor.getParent();
      if (Node.isVariableDeclaration(holder)) return holder.getName();
    }
  }
  return undefined;
}

function collectApiCalls(sourceFile: SourceFile): ReadonlyArray<ApiCallFact> {
  const apiCalls: Array<ApiCallFact> = [];
  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = getApiCallee(call);
    if (callee === undefined) continue;

    const isHook = dataFetchingHookNames.has(callee);
    const isErrorHandled = isHook
      ? isHookErrorHandled(call)
      : (isAwaited(call) && isInsideTryWithCatch(call)) || hasChainedRejectionHandler(call);
    const enclosingFunction = getEnclosingFunctionName(call);

    apiCalls.push({
      callee,
      line: call.getStartLineNumber(),
      isErrorHandled,
      ...(enclosingFunction === undefined ? {} : { enclosingFunction }),
    });
  }
  return apiCalls;
}

function containsJsx(node: Node): boolean {
  return (
    node.getFirstDescendant(
      (descendant) =>
        Node.isJsxElement(descendant) ||
        Node.isJsxSelfClosingElement(descendant) ||
        Node.isJsxFragment(descendant),
    ) !== undefined
  );
}

function getFunctionLikeDeclarations(
  sourceFile: SourceFile,
): ReadonlyArray<{ readonly name: string; readonly body: Node }> {
  const declarations: Array<{ readonly name: string; readonly body: Node }> = [];
  const addFunction = (declaration: FunctionDeclaration): void => {
    const name = declaration.getName();
    if (name !== undefined) declarations.push({ name, body: declaration });
  };
  const addVariable = (declaration: VariableDeclaration): void => {
    const initializer = declaration.getInitializer();
    if (Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer)) {
      declarations.push({ name: declaration.getName(), body: initializer });
      return;
    }
    // Wrapped components, e.g. memo or forwardRef around an inline function.
    if (Node.isCallExpression(initializer)) {
      const [firstArgument] = initializer.getArguments();
      if (Node.isArrowFunction(firstArgument) || Node.isFunctionExpression(firstArgument)) {
        declarations.push({ name: declaration.getName(), body: firstArgument });
      }
    }
  };

  for (const declaration of sourceFile.getFunctions()) addFunction(declaration);
  for (const declaration of sourceFile.getVariableDeclarations()) addVariable(declaration);
  return declarations;
}

/** Non-relative specifiers, minus those the graph resolved to project files (path aliases). */
function collectPackageImports(
  sourceFile: SourceFile,
  resolvedSpecifiers: ReadonlySet<string>,
): ReadonlyArray<string> {
  const packages = new Set<string>();
  for (const importDeclaration of sourceFile.getImportDeclarations()) {
    const specifier = importDeclaration.getModuleSpecifierValue();
    if (!specifier.startsWith('.') && !resolvedSpecifiers.has(specifier)) packages.add(specifier);
  }
  return [...packages];
}

function buildImportedByMap(graph: ProjectGraph): ReadonlyMap<string, ReadonlyArray<string>> {
  const importedBy = new Map<string, Array<string>>();
  for (const module of graph.modules.values()) {
    for (const importEntry of module.imports) {
      const importers = importedBy.get(importEntry.resolvedPath) ?? [];
      if (!importers.includes(module.filePath)) importers.push(module.filePath);
      importedBy.set(importEntry.resolvedPath, importers);
    }
  }
  return importedBy;
}

/** Names each module has imported from it; `*` means "everything may be used". */
function buildUsedNamesMap(graph: ProjectGraph): ReadonlyMap<string, ReadonlySet<string>> {
  const usedNames = new Map<string, Set<string>>();
  for (const module of graph.modules.values()) {
    for (const importEntry of module.imports) {
      const names = usedNames.get(importEntry.resolvedPath) ?? new Set<string>();
      for (const name of importEntry.importedNames) names.add(name);
      usedNames.set(importEntry.resolvedPath, names);
    }
  }
  return usedNames;
}

/**
 * Builds a structural index of the project: the shared project graph (imports,
 * exports, dependents, cycles) enriched with per-module AST facts — components,
 * hooks, and API calls with whether their failures are handled. Deterministic,
 * so AI answers can be grounded in (and cite) real facts instead of guesses.
 */
export async function buildCodebaseIndex(context: AuditContext): Promise<CodebaseIndex> {
  const graph = await context.getProjectGraph();
  const importedByMap = buildImportedByMap(graph);
  const usedNamesMap = buildUsedNamesMap(graph);
  const modules: Array<ModuleFacts> = [];

  for (const graphModule of graph.modules.values()) {
    const { filePath } = graphModule;
    let content: string;
    try {
      content = await context.readFile(filePath);
    } catch {
      continue;
    }

    const sourceFile = parseSourceFile(filePath, content);
    if (sourceFile === undefined) continue;

    try {
      const functions = getFunctionLikeDeclarations(sourceFile);
      const usedNames = usedNamesMap.get(filePath) ?? new Set<string>();
      const exportNames = graphModule.exports.map((entry) => entry.name);

      modules.push({
        filePath,
        lineCount: content.split('\n').length,
        exports: exportNames,
        internalImports: [...new Set(graphModule.imports.map((entry) => entry.resolvedPath))],
        packageImports: collectPackageImports(
          sourceFile,
          new Set(graphModule.imports.map((entry) => entry.specifier)),
        ),
        importedBy: importedByMap.get(filePath) ?? [],
        unusedExports: usedNames.has('*') ? [] : exportNames.filter((name) => !usedNames.has(name)),
        components: functions
          .filter((entry) => isPascalCase(entry.name) && containsJsx(entry.body))
          .map((entry) => entry.name),
        hooks: functions.filter((entry) => isHookName(entry.name)).map((entry) => entry.name),
        apiCalls: collectApiCalls(sourceFile),
      });
    } finally {
      disposeSourceFile(sourceFile);
    }
  }

  return {
    modules: modules.toSorted((left, right) => left.filePath.localeCompare(right.filePath)),
    circularDependencies: graph.circularDependencies,
  };
}
