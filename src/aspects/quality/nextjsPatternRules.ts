import path from 'node:path';
import {
  type ArrowFunction,
  type ExportDeclaration,
  type Identifier,
  type FunctionDeclaration,
  type FunctionExpression,
  type ImportDeclaration,
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
  SyntaxKind,
  VariableDeclarationKind,
} from 'ts-morph';

import { type Severity } from '../../types';
import { disposeSourceFile, getNodeLine, parseSourceFile } from '../../utils/astParser';

/** One Next.js problem in a file. */
export interface NextjsFinding {
  readonly severity: Severity;
  readonly message: string;
  /** 1-based line, when the problem sits on one. */
  readonly line?: number | undefined;
  readonly recommendation: string;
  /** Set when the problem only exists because the module is a client component. */
  readonly isClientBoundary?: true;
}

/** Project facts a single file's analysis depends on. */
export interface NextjsAnalysisOptions {
  /** Variables `next.config` exposes to the browser through its `env` setting. */
  readonly exposedEnvironmentVariables?: ReadonlySet<string>;
  /** Whether an enclosing layout sets the segment's caching (`dynamic`, `revalidate`, ...). */
  readonly isSegmentCachingConfigured?: boolean;
  /**
   * The `"use client"` module through whose imports this module joins the client bundle, when
   * it does not declare the directive itself.
   */
  readonly clientEntry?: string;
  /** Whether an App Router entry also reaches this client-bundled module on the server. */
  readonly isServerReachable?: boolean;
  /** Whether the project's tsconfig sets `verbatimModuleSyntax`, which keeps every import. */
  readonly isVerbatimModuleSyntax?: boolean;
}

/** What the client-reachability walk needs from one module. */
export interface ModuleImportFacts {
  /** The directives that open the module (`use client`, `use server`, ...). */
  readonly directives: ReadonlyArray<string>;
  /** Specifiers of the modules it loads at run time; type-only imports are left out. */
  readonly runtimeSpecifiers: ReadonlyArray<string>;
}

/** Modules that only work on the server; a client component importing one breaks or leaks. */
const serverOnlyModules = new Set([
  'server-only',
  'next/headers',
  'fs',
  'fs/promises',
  'child_process',
  'net',
  'tls',
  'dns',
  'worker_threads',
  'cluster',
]);

/** Environment variables Next.js exposes to the browser besides `NEXT_PUBLIC_*`. */
const browserEnvironmentVariables = new Set(['NODE_ENV']);

/** Exports that only a server module may have. */
const metadataExportNames = new Set(['metadata', 'generateMetadata']);

/** Route segment config exports that set how a segment's fetches are cached. */
const cachingConfigNames = new Set(['dynamic', 'revalidate', 'fetchCache']);

/** `fetch` options that choose a caching strategy. */
const cachingOptionNames = new Set(['cache', 'next']);

/** File names that render with `ImageResponse`, where `<img>` is the only option. */
const imageResponseFilePattern = /^(?:opengraph-image|twitter-image|icon|apple-icon)(?:\.|\d)/u;

/** The App Router page file of a route, such as `app/blog/[slug]/page.tsx`. */
const pageFilePattern = /^page\.(?:tsx|jsx|ts|js)$/u;

/** How many variables and wrappers to follow from an exported config to its object. */
const maximumConfigDepth = 5;

/** An App Router Route Handler file. */
const routeHandlerPattern = /^route\.(?:tsx|jsx|ts|js|mjs)$/u;

/** The extensions a layout file may have. */
const layoutExtensions: ReadonlyArray<string> = ['tsx', 'jsx', 'ts', 'js'];

/** App Router special files that the server renders or runs. */
const appRouterEntryFilePattern =
  /^(?:page|layout|template|default|not-found|forbidden|unauthorized|loading|route|opengraph-image|twitter-image|icon|apple-icon|sitemap|robots|manifest)\.(?:tsx|jsx|ts|js|mjs)$/u;

/** TypeScript sources, whose imports the compiler elides when only types use them. */
const typeScriptFilePattern = /\.(?:ts|tsx|mts|cts)$/u;

/** A name a module exports at run time, with the statement that exports it. */
interface RuntimeExport {
  readonly name: string;
  readonly statement: Node;
}

/** A module a file loads at run time, with the node that loads it. */
interface ModuleUse {
  readonly moduleName: string;
  readonly node: Node;
}

/** Parses `content`, runs `use` on it and releases the syntax tree. */
function withSourceFile<T>(
  relativePath: string,
  content: string,
  fallback: T,
  use: (sourceFile: SourceFile) => T,
): T {
  const sourceFile = parseSourceFile(relativePath, content);
  if (sourceFile === undefined) return fallback;
  try {
    return use(sourceFile);
  } finally {
    disposeSourceFile(sourceFile);
  }
}

/** The directives that open a list of statements, such as `use client`. */
function directivesOf(statements: ReadonlyArray<Node>): ReadonlyArray<string> {
  const directives: Array<string> = [];
  for (const statement of statements) {
    if (!Node.isExpressionStatement(statement)) break;
    const expression = statement.getExpression();
    if (!Node.isStringLiteral(expression)) break;
    directives.push(expression.getLiteralText());
  }
  return directives;
}

function isUseCacheDirective(directive: string): boolean {
  return directive === 'use cache' || directive.startsWith('use cache:');
}

/**
 * The directory segments of the App Router root (`app/` or `src/app/`) a path lies in, or
 * undefined when it is outside the App Router.
 */
export function appRouterSegments(relativePath: string): ReadonlyArray<string> | undefined {
  const segments = relativePath.split('/');
  if (segments[0] === 'app') return segments.slice(1);
  if (segments[0] === 'src' && segments[1] === 'app') return segments.slice(2);
  return undefined;
}

/**
 * Whether a path lies in the App or Pages Router, whose directory names are route segments
 * (`app/docs/page.tsx`) rather than tooling folders.
 */
export function isRouterPath(relativePath: string): boolean {
  return /^(?:src\/)?(?:app|pages)\//u.test(relativePath);
}

/** The names a module exports at run time: declarations and value re-exports, by alias. */
function runtimeExports(sourceFile: SourceFile): ReadonlyArray<RuntimeExport> {
  const exports: Array<RuntimeExport> = [];
  for (const statement of sourceFile.getStatements()) {
    if (Node.isVariableStatement(statement) && statement.hasExportKeyword()) {
      for (const declaration of statement.getDeclarations()) {
        exports.push({ name: declaration.getName(), statement });
      }
    } else if (
      Node.isFunctionDeclaration(statement) &&
      statement.hasExportKeyword() &&
      !statement.isDefaultExport()
    ) {
      exports.push({ name: statement.getName() ?? '', statement });
    } else if (Node.isExportDeclaration(statement) && !statement.isTypeOnly()) {
      for (const specifier of statement.getNamedExports()) {
        if (specifier.isTypeOnly()) continue;
        const name = specifier.getAliasNode()?.getText() ?? specifier.getName();
        exports.push({ name, statement });
      }
    }
  }
  return exports;
}

/**
 * How a module's imports reach the code that runs:
 * - `as-written`: every import that is not marked `type`, used or not, which is what the
 *   boundary module itself is checked against, so an unused server import there is still flagged;
 * - `elided`: TypeScript's default emit, which also drops an import whose bindings are only used
 *   as types or not at all;
 * - `verbatim`: `verbatimModuleSyntax`, which keeps every import except `import type` and
 *   `export type` declarations, so `import { type A } from './a'` still runs `./a`.
 */
export type ImportEmit = 'as-written' | 'elided' | 'verbatim';

/** Whether an import loads nothing at run time under the given emit. */
function isErasedImport(declaration: ImportDeclaration, emit: ImportEmit): boolean {
  if (declaration.isTypeOnly()) return true;
  if (emit === 'verbatim') return false;
  const namedImports = declaration.getNamedImports();
  return (
    declaration.getDefaultImport() === undefined &&
    declaration.getNamespaceImport() === undefined &&
    namedImports.length > 0 &&
    namedImports.every((specifier) => specifier.isTypeOnly())
  );
}

/** Whether a re-export loads its module at run time under the given emit. */
function isRuntimeReExport(declaration: ExportDeclaration, emit: ImportEmit): boolean {
  if (!declaration.hasModuleSpecifier() || declaration.isTypeOnly()) return false;
  if (emit === 'verbatim') return true;
  const namedExports = declaration.getNamedExports();
  return namedExports.length === 0 || namedExports.some((specifier) => !specifier.isTypeOnly());
}

/**
 * Whether a node sits in a type position, where TypeScript erases it: a type annotation, an
 * interface's `extends`, a class's `implements` or a type-only export, but not a class's
 * `extends`.
 */
function isInTypePosition(node: Node): boolean {
  for (let ancestor = node.getParent(); ancestor !== undefined; ancestor = ancestor.getParent()) {
    if (Node.isHeritageClause(ancestor)) {
      return (
        ancestor.getToken() === SyntaxKind.ImplementsKeyword ||
        Node.isInterfaceDeclaration(ancestor.getParent())
      );
    }
    if (Node.isExportSpecifier(ancestor) && ancestor.isTypeOnly()) return true;
    if (Node.isExportDeclaration(ancestor)) return ancestor.isTypeOnly();
    if (Node.isTypeNode(ancestor) && !Node.isExpressionWithTypeArguments(ancestor)) return true;
    if (Node.isStatement(ancestor)) return false;
  }
  return false;
}

/** A JSX tag name TypeScript treats as an intrinsic element rather than a component. */
const intrinsicJsxTagPattern = /^[a-z]/;

/**
 * Whether an identifier refers to a binding rather than naming something: not a property or
 * member name, a JSX attribute, an export alias or the name a declaration introduces.
 */
function isBindingReference(identifier: Identifier): boolean {
  const parent = identifier.getParentOrThrow();
  if (Node.isShorthandPropertyAssignment(parent)) return true;
  if (Node.isExportSpecifier(parent)) return parent.getNameNode() === identifier;
  // A destructuring's property and local names introduce bindings; its default refers to one.
  if (Node.isBindingElement(parent)) return parent.getInitializer() === identifier;
  if (Node.isQualifiedName(parent)) return parent.getLeft() === identifier;
  if (Node.isPropertyAccessExpression(parent)) return parent.getNameNode() !== identifier;
  // An attribute name such as `label` in `<input label={x} />` names a prop.
  if (Node.isJsxAttribute(parent)) return false;
  if (
    Node.isJsxOpeningElement(parent) ||
    Node.isJsxSelfClosingElement(parent) ||
    Node.isJsxClosingElement(parent)
  ) {
    // A lowercase tag such as `<input />` is an intrinsic element, not a reference.
    return !intrinsicJsxTagPattern.test(identifier.getText());
  }
  return !(Node.hasName(parent) && parent.getNameNode() === identifier);
}

/** The names a binding name (identifier or destructuring pattern) declares. */
function boundNames(nameNode: Node): ReadonlyArray<string> {
  if (Node.isIdentifier(nameNode)) return [nameNode.getText()];
  return nameNode
    .getDescendantsOfKind(SyntaxKind.BindingElement)
    .map((element) => element.getNameNode())
    .filter((name) => Node.isIdentifier(name))
    .map((name) => name.getText());
}

/** The names a block's own statements declare: variables, functions, classes and enums. */
function statementDeclaredNames(statements: ReadonlyArray<Node>): ReadonlyArray<string> {
  return statements.flatMap((statement) => {
    if (Node.isVariableStatement(statement)) {
      return statement
        .getDeclarations()
        .flatMap((declaration) => boundNames(declaration.getNameNode()));
    }
    if (
      Node.isFunctionDeclaration(statement) ||
      Node.isClassDeclaration(statement) ||
      Node.isEnumDeclaration(statement)
    ) {
      const name = statement.getName();
      return name === undefined ? [] : [name];
    }
    return [];
  });
}

/**
 * The `var` names a function declares anywhere in its body, nested blocks included, since a
 * `var` is scoped to the enclosing function; nested functions keep their own.
 */
function hoistedVariableNames(scope: Node): ReadonlyArray<string> {
  if (!Node.isFunctionLikeDeclaration(scope)) return [];
  // A function's block body is its last child; an expression-bodied arrow declares no `var`.
  const body = scope.getLastChildByKind(SyntaxKind.Block);
  if (body === undefined) return [];
  return body
    .getDescendantsOfKind(SyntaxKind.VariableDeclarationList)
    .filter(
      (list) =>
        list.getDeclarationKind() === VariableDeclarationKind.Var &&
        list.getFirstAncestor((node) => Node.isFunctionLikeDeclaration(node)) === scope,
    )
    .flatMap((list) =>
      list.getDeclarations().flatMap((declaration) => boundNames(declaration.getNameNode())),
    );
}

/** The names a loop's `let`/`const` initializer declares. */
function loopDeclaredNames(scope: Node): ReadonlyArray<string> {
  if (
    !Node.isForStatement(scope) &&
    !Node.isForOfStatement(scope) &&
    !Node.isForInStatement(scope)
  ) {
    return [];
  }
  const initializer = scope.getInitializer();
  if (!Node.isVariableDeclarationList(initializer)) return [];
  return initializer
    .getDeclarations()
    .flatMap((declaration) => boundNames(declaration.getNameNode()));
}

/** Names bound for a scope's own body by its parameters, its own name or a catch variable. */
function ownBindingNames(scope: Node): ReadonlyArray<string> {
  const names: Array<string> = [];
  if (Node.isParametered(scope)) {
    names.push(
      ...scope.getParameters().flatMap((parameter) => boundNames(parameter.getNameNode())),
    );
  }
  if (Node.isFunctionExpression(scope) || Node.isClassExpression(scope)) {
    const name = scope.getName();
    if (name !== undefined) names.push(name);
  }
  if (Node.isCatchClause(scope)) {
    const variable = scope.getVariableDeclaration();
    if (variable !== undefined) names.push(...boundNames(variable.getNameNode()));
  }
  return names;
}

/**
 * The names a scope node declares itself: parameters, local variables (hoisted `var`s
 * included), functions, classes and enums.
 */
function scopeDeclaredNames(scope: Node): ReadonlySet<string> {
  // The clauses of a `switch` share one lexical scope: their case block.
  let blockNames: ReadonlyArray<string> = [];
  if (Node.isBlock(scope)) blockNames = statementDeclaredNames(scope.getStatements());
  if (Node.isCaseBlock(scope)) {
    blockNames = statementDeclaredNames(
      scope.getClauses().flatMap((clause) => clause.getStatements()),
    );
  }
  return new Set([
    ...ownBindingNames(scope),
    ...hoistedVariableNames(scope),
    ...loopDeclaredNames(scope),
    ...blockNames,
  ]);
}

/** Declared names per scope node, computed once per module. */
type ScopeNameCache = Map<Node, ReadonlySet<string>>;

function cachedScopeNames(scope: Node, cache: ScopeNameCache): ReadonlySet<string> {
  let names = cache.get(scope);
  if (names === undefined) {
    names = scopeDeclaredNames(scope);
    cache.set(scope, names);
  }
  return names;
}

/**
 * Whether a nested scope around an identifier declares its name, hiding a top-level import.
 * A function's own name node (such as a computed method name) sits outside its parameters'
 * and body's scope, so that function is skipped for an identifier inside its name.
 */
function isShadowed(identifier: Node, cache: ScopeNameCache): boolean {
  const name = identifier.getText();
  let child: Node = identifier;
  for (let scope = identifier.getParent(); scope !== undefined; scope = scope.getParent()) {
    if (Node.isSourceFile(scope)) return false;
    const isInOwnName = Node.hasName(scope) && scope.getNameNode() === child;
    // A parameter default sees the parameters, not the body's hoisted `var`s.
    const names = Node.isParameterDeclaration(child)
      ? new Set(ownBindingNames(scope))
      : cachedScopeNames(scope, cache);
    if (!isInOwnName && names.has(name)) return true;
    child = scope;
  }
  return false;
}

/**
 * Which of the given imported names a module references as values, outside its import
 * declarations: identifiers that refer to a binding, sit in a value position and are not
 * hidden by a nested declaration.
 */
function valueIdentifierNames(
  sourceFile: SourceFile,
  importedNames: ReadonlySet<string>,
): ReadonlySet<string> {
  const names = new Set<string>();
  if (importedNames.size === 0) return names;
  const cache: ScopeNameCache = new Map();
  for (const identifier of sourceFile.getDescendantsOfKind(SyntaxKind.Identifier)) {
    const name = identifier.getText();
    if (!importedNames.has(name) || names.has(name)) continue;
    if (identifier.getFirstAncestorByKind(SyntaxKind.ImportDeclaration) !== undefined) continue;
    if (!isBindingReference(identifier) || isInTypePosition(identifier)) continue;
    if (!isShadowed(identifier, cache)) names.add(name);
  }
  return names;
}

/** The local names an import binds as values: default, namespace and non-type named imports. */
function valueBindingNames(declaration: ImportDeclaration): ReadonlyArray<string> {
  return [
    declaration.getDefaultImport(),
    declaration.getNamespaceImport(),
    ...declaration
      .getNamedImports()
      .filter((specifier) => !specifier.isTypeOnly())
      .map((specifier) => specifier.getAliasNode() ?? specifier.getNameNode()),
  ]
    .filter((binding) => binding !== undefined)
    .map((binding) => binding.getText());
}

/**
 * Whether an import survives TypeScript's import elision: a side-effect import, or one with a
 * binding used as a value. An import whose bindings are only used as types (or not at all) is
 * dropped from the emitted module.
 */
function isImportUsedAsValue(
  declaration: ImportDeclaration,
  valueNames: ReadonlySet<string>,
): boolean {
  const bindings = valueBindingNames(declaration);
  if (bindings.length === 0 && declaration.getNamedImports().length === 0) return true;
  return bindings.some((binding) => valueNames.has(binding));
}

/**
 * The modules a file loads at run time under the given emit: imports, re-exports, `require()`
 * and `import()`.
 */
function runtimeModuleUses(sourceFile: SourceFile, emit: ImportEmit): ReadonlyArray<ModuleUse> {
  const valueNames =
    emit === 'elided'
      ? valueIdentifierNames(
          sourceFile,
          new Set(
            sourceFile
              .getImportDeclarations()
              .flatMap((declaration) => valueBindingNames(declaration)),
          ),
        )
      : undefined;
  const uses: Array<ModuleUse> = sourceFile
    .getImportDeclarations()
    .filter(
      (declaration) =>
        !isErasedImport(declaration, emit) &&
        (valueNames === undefined || isImportUsedAsValue(declaration, valueNames)),
    )
    .map((declaration) => ({
      moduleName: declaration.getModuleSpecifierValue(),
      node: declaration,
    }));
  for (const declaration of sourceFile.getExportDeclarations()) {
    const moduleName = declaration.getModuleSpecifierValue();
    if (moduleName !== undefined && isRuntimeReExport(declaration, emit)) {
      uses.push({ moduleName, node: declaration });
    }
  }
  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    const isRequire = Node.isIdentifier(callee) && callee.getText() === 'require';
    const isDynamicImport = callee.getKind() === SyntaxKind.ImportKeyword;
    const [specifier] = call.getArguments();
    if (!isRequire && !isDynamicImport) continue;
    if (Node.isStringLiteral(specifier) || Node.isNoSubstitutionTemplateLiteral(specifier)) {
      uses.push({ moduleName: specifier.getLiteralText(), node: call });
    }
  }
  return uses;
}

/**
 * The emit a reached module's imports follow: verbatim when the project sets
 * `verbatimModuleSyntax`, TypeScript's elision for TypeScript sources, and as written for
 * JavaScript, whose imports no compiler drops.
 */
export function effectiveImportEmit(
  relativePath: string,
  isVerbatimModuleSyntax: boolean,
): ImportEmit {
  if (isVerbatimModuleSyntax) return 'verbatim';
  return typeScriptFilePattern.test(relativePath) ? 'elided' : 'as-written';
}

function findMisplacedDirectives(
  sourceFile: SourceFile,
  directiveCount: number,
): Array<NextjsFinding> {
  const findings: Array<NextjsFinding> = [];
  for (const statement of sourceFile.getStatements().slice(directiveCount)) {
    if (!Node.isExpressionStatement(statement)) continue;
    const expression = statement.getExpression();
    if (!Node.isStringLiteral(expression)) continue;
    const directive = expression.getLiteralText();
    if (directive !== 'use client' && directive !== 'use server') continue;
    findings.push({
      severity: 'medium',
      message: `"${directive}" is not at the top of the file, so Next.js ignores it`,
      line: getNodeLine(statement),
      recommendation: `Move "${directive}" above every import and statement; only comments may precede it.`,
    });
  }
  return findings;
}

/** Metadata exports a client component may not have, declared or re-exported. */
function findClientMetadataExports(sourceFile: SourceFile): Array<NextjsFinding> {
  return runtimeExports(sourceFile)
    .filter(({ name }) => metadataExportNames.has(name))
    .map(({ name, statement }) => ({
      severity: 'high',
      message: `Client component exports "${name}", which Next.js only allows in server components`,
      line: getNodeLine(statement),
      recommendation:
        'Move the metadata export to a server component (the page or a layout) and keep the interactive part in a child client component.',
    }));
}

/** Whether a node is an async function, or a variable initialized with one. */
function isAsyncFunction(node: Node | undefined): boolean {
  if (
    Node.isArrowFunction(node) ||
    Node.isFunctionExpression(node) ||
    Node.isFunctionDeclaration(node)
  ) {
    return node.isAsync();
  }
  if (Node.isVariableDeclaration(node)) return isAsyncFunction(node.getInitializer());
  if (Node.isParenthesizedExpression(node)) return isAsyncFunction(node.getExpression());
  return false;
}

/** The local function or variable a name refers to. */
function localDeclaration(sourceFile: SourceFile, name: string): Node | undefined {
  return sourceFile.getFunction(name) ?? sourceFile.getVariableDeclaration(name);
}

/**
 * The statement that default-exports an async function: `export default async function`,
 * `export default async () => ...`, `export default Page` or `export { Page as default }`.
 */
function asyncDefaultExport(sourceFile: SourceFile): Node | undefined {
  for (const statement of sourceFile.getStatements()) {
    if (Node.isFunctionDeclaration(statement) && statement.isDefaultExport()) {
      if (statement.isAsync()) return statement;
    } else if (Node.isExportAssignment(statement) && !statement.isExportEquals()) {
      const expression = statement.getExpression();
      const target = Node.isIdentifier(expression)
        ? localDeclaration(sourceFile, expression.getText())
        : expression;
      if (isAsyncFunction(target)) return statement;
    } else if (Node.isExportDeclaration(statement) && !statement.hasModuleSpecifier()) {
      const isAsyncDefault = statement
        .getNamedExports()
        .some(
          (specifier) =>
            specifier.getAliasNode()?.getText() === 'default' &&
            isAsyncFunction(localDeclaration(sourceFile, specifier.getName())),
        );
      if (isAsyncDefault) return statement;
    }
  }
  return undefined;
}

function findAsyncClientComponent(sourceFile: SourceFile): NextjsFinding | undefined {
  const statement = asyncDefaultExport(sourceFile);
  if (statement === undefined) return undefined;
  return {
    severity: 'high',
    message: 'Client component is an async function, which React does not support',
    line: getNodeLine(statement),
    recommendation:
      'Fetch the data in a server component and pass it as props, or load it in the client component with an effect or a data-fetching hook.',
  };
}

/** How a finding names the module: the client component itself, or a module it pulls in. */
function clientSubject(clientEntry: string | undefined): string {
  return clientEntry === undefined
    ? 'Client component'
    : `Module imported into the client bundle by ${clientEntry}`;
}

function findServerOnlyImports(
  sourceFile: SourceFile,
  subject: string,
  emit: ImportEmit,
): Array<NextjsFinding> {
  return runtimeModuleUses(sourceFile, emit)
    .filter(({ moduleName }) => serverOnlyModules.has(moduleName) || moduleName.startsWith('node:'))
    .map(({ moduleName, node }) => ({
      severity: 'high',
      message: `${subject} imports server-only module "${moduleName}"`,
      line: getNodeLine(node),
      recommendation:
        'Keep server code in server components, route handlers or server actions, and pass only the data the client needs.',
    }));
}

/** Every `process.env.NAME` and `process.env['NAME']` read, with its node. */
function environmentReads(
  sourceFile: SourceFile,
): ReadonlyArray<{ readonly name: string; readonly node: Node }> {
  const reads: Array<{ readonly name: string; readonly node: Node }> = [];
  for (const access of sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
    if (access.getExpression().getText() === 'process.env') {
      reads.push({ name: access.getName(), node: access });
    }
  }
  for (const access of sourceFile.getDescendantsOfKind(SyntaxKind.ElementAccessExpression)) {
    const argument = access.getArgumentExpression();
    const isLiteral =
      Node.isStringLiteral(argument) || Node.isNoSubstitutionTemplateLiteral(argument);
    if (access.getExpression().getText() === 'process.env' && isLiteral) {
      reads.push({ name: argument.getLiteralText(), node: access });
    }
  }
  return reads;
}

/** Every read of a variable the browser does not get, so each changed read has its own line. */
function findServerEnvironmentReads(
  sourceFile: SourceFile,
  exposedVariables: ReadonlySet<string>,
  subject: string,
): Array<NextjsFinding> {
  return environmentReads(sourceFile)
    .filter(
      ({ name }) =>
        !name.startsWith('NEXT_PUBLIC_') &&
        !browserEnvironmentVariables.has(name) &&
        !exposedVariables.has(name),
    )
    .map(({ name, node }) => ({
      severity: 'medium',
      message: `${subject} reads process.env.${name}, which is undefined in the browser`,
      line: getNodeLine(node),
      recommendation:
        'Only `NEXT_PUBLIC_*` variables and those listed under `env` in next.config reach the browser. Read secrets on the server; expose a value deliberately when it is safe to publish.',
    }));
}

/** Whether `<img>` is the right element here: an `ImageResponse` or e-mail template. */
function isImageElementExpected(relativePath: string, sourceFile: SourceFile): boolean {
  const baseName = path.posix.basename(relativePath);
  if (imageResponseFilePattern.test(baseName) || baseName.startsWith('_document.')) return true;
  return sourceFile.getImportDeclarations().some((declaration) => {
    const moduleName = declaration.getModuleSpecifierValue();
    return ['next/og', '@vercel/og'].includes(moduleName) || moduleName.startsWith('@react-email/');
  });
}

/** `<img>` elements; JSX in `.js` files counts too, as Next.js compiles it. */
function findImageElements(relativePath: string, sourceFile: SourceFile): Array<NextjsFinding> {
  if (isImageElementExpected(relativePath, sourceFile)) return [];
  return [
    ...sourceFile.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
    ...sourceFile.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
  ]
    .filter((element) => element.getTagNameNode().getText() === 'img')
    .map((element) => ({
      severity: 'low',
      message: '<img> is used instead of next/image',
      line: getNodeLine(element),
      recommendation:
        'Use `<Image>` from `next/image` for automatic resizing, modern formats, lazy loading and reserved space against layout shift.',
    }));
}

/** Whether a module sets its segment's caching with `export const dynamic`/`revalidate`. */
function hasCachingConfig(sourceFile: SourceFile): boolean {
  return runtimeExports(sourceFile).some(({ name }) => cachingConfigNames.has(name));
}

/**
 * Whether a node runs inside a function whose body opens with `"use cache"`, or with
 * `"use server"` (an inline Server Action, whose fetches are never cached).
 */
function isInCachedOrActionFunction(node: Node): boolean {
  return node.getAncestors().some((ancestor) => {
    if (!Node.isBlock(ancestor)) return false;
    const owner = ancestor.getParent();
    const isFunctionBody =
      Node.isFunctionDeclaration(owner) ||
      Node.isFunctionExpression(owner) ||
      Node.isArrowFunction(owner) ||
      Node.isMethodDeclaration(owner);
    return (
      isFunctionBody &&
      directivesOf(ancestor.getStatements()).some(
        (directive) => isUseCacheDirective(directive) || directive === 'use server',
      )
    );
  });
}

/** Whether a `fetch` call states no caching strategy (no `cache` or `next` option). */
function lacksCachingStrategy(argumentsList: ReadonlyArray<Node>): boolean {
  const options = argumentsList[1];
  if (options === undefined) return true;
  if (!Node.isObjectLiteralExpression(options)) return false;
  return options.getProperties().every((property) => {
    if (Node.isSpreadAssignment(property)) return false;
    const name = Node.hasName(property) ? property.getName().replaceAll(/["']/gu, '') : '';
    return !cachingOptionNames.has(name);
  });
}

function findUncachedFetches(
  sourceFile: SourceFile,
  directives: ReadonlyArray<string>,
  isSegmentCachingConfigured: boolean,
): Array<NextjsFinding> {
  const isModuleCached =
    isSegmentCachingConfigured ||
    hasCachingConfig(sourceFile) ||
    directives.some((directive) => isUseCacheDirective(directive));
  if (isModuleCached) return [];
  return sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => {
      const callee = call.getExpression();
      return Node.isIdentifier(callee) && callee.getText() === 'fetch';
    })
    .filter(
      (call) => lacksCachingStrategy(call.getArguments()) && !isInCachedOrActionFunction(call),
    )
    .map((call) => ({
      severity: 'low',
      message: 'fetch() on the server has no caching strategy',
      line: getNodeLine(call),
      recommendation:
        "Say how the response is cached: `{ cache: 'force-cache' }`, `{ cache: 'no-store' }` or `{ next: { revalidate: seconds } }`. The default changed between Next.js 14 and 15, so an implicit default caches differently after an upgrade.",
    }));
}

function sortByLine(findings: ReadonlyArray<NextjsFinding>): ReadonlyArray<NextjsFinding> {
  return findings.toSorted((left, right) => (left.line ?? 0) - (right.line ?? 0));
}

/** The client-boundary checks: all of them for a client component, the import-safe ones else. */
function findClientBoundaryProblems(
  sourceFile: SourceFile,
  options: NextjsAnalysisOptions,
  clientEntry: string | undefined,
): Array<NextjsFinding> {
  const subject = clientSubject(clientEntry);
  const exposedVariables = options.exposedEnvironmentVariables ?? new Set<string>();
  const isVerbatim = options.isVerbatimModuleSyntax === true;
  // The boundary module is held to its imports as written, so an unused server import there is
  // still flagged; a module it pulls in only matters for the imports that survive the emit.
  const boundaryEmit: ImportEmit = isVerbatim ? 'verbatim' : 'as-written';
  const emit =
    clientEntry === undefined
      ? boundaryEmit
      : effectiveImportEmit(sourceFile.getFilePath(), isVerbatim);
  const findings = [
    ...findServerOnlyImports(sourceFile, subject, emit),
    ...findServerEnvironmentReads(sourceFile, exposedVariables, subject),
  ];
  // Metadata exports and async default exports only matter for the component that declares the
  // boundary; an imported helper may well export an async data loader.
  if (clientEntry === undefined) {
    findings.push(...findClientMetadataExports(sourceFile));
    const asyncComponent = findAsyncClientComponent(sourceFile);
    if (asyncComponent !== undefined) findings.push(asyncComponent);
  }
  return findings.map((finding) => ({ ...finding, isClientBoundary: true as const }));
}

/**
 * Findings for one source file: misplaced directives; for a client component, metadata
 * exports, an async component, server-only imports and server environment variables (only the
 * latter two for a module a client component imports); `<img>` elements; and in App Router
 * server modules, `fetch` calls without a caching strategy.
 */
export function analyzeNextjsFile(
  relativePath: string,
  content: string,
  options: NextjsAnalysisOptions = {},
): ReadonlyArray<NextjsFinding> {
  return withSourceFile(relativePath, content, [], (sourceFile) => {
    const directives = directivesOf(sourceFile.getStatements());
    const findings = [
      ...findMisplacedDirectives(sourceFile, directives.length),
      ...findImageElements(relativePath, sourceFile),
    ];
    if (directives.includes('use client')) {
      findings.push(...findClientBoundaryProblems(sourceFile, options, undefined));
      return sortByLine(findings);
    }
    // A Server Actions module stays on the server, whoever imports it.
    if (directives.includes('use server')) return sortByLine(findings);
    const { clientEntry } = options;
    if (clientEntry !== undefined) {
      findings.push(...findClientBoundaryProblems(sourceFile, options, clientEntry));
    }
    // A module only the client bundle loads runs its fetch calls in the browser.
    const runsOnServer = clientEntry === undefined || options.isServerReachable === true;
    if (runsOnServer && appRouterSegments(relativePath) !== undefined) {
      findings.push(
        ...findUncachedFetches(sourceFile, directives, options.isSegmentCachingConfigured === true),
      );
    }
    return sortByLine(findings);
  });
}

function layoutFilesIn(directory: string): ReadonlyArray<string> {
  return layoutExtensions.map((extension) => `${directory}/layout.${extension}`);
}

/**
 * The layout paths that can give a dynamic route page its per-route metadata: those in the
 * page's directory and every directory up to and including its innermost dynamic segment.
 * Undefined when the path is not an App Router page under a dynamic segment.
 */
export function dynamicPageMetadataLayouts(
  relativePath: string,
): ReadonlyArray<string> | undefined {
  const segments = appRouterSegments(relativePath);
  if (segments === undefined || !pageFilePattern.test(segments.at(-1) ?? '')) return undefined;
  const directories = segments.slice(0, -1);
  const dynamicIndex = directories.findLastIndex((segment) => /^\[.+\]$/u.test(segment));
  if (dynamicIndex === -1) return undefined;
  const pageDirectory = path.posix.dirname(relativePath);
  const layouts: Array<string> = [];
  for (let depth = directories.length; depth > dynamicIndex; depth -= 1) {
    const directory = path.posix.join(
      pageDirectory,
      ...Array.from({ length: directories.length - depth }, () => '..'),
    );
    layouts.push(...layoutFilesIn(directory));
  }
  return layouts;
}

/**
 * The layouts whose route segment config applies to an App Router file: one per directory from
 * the router root down to the file's own directory, excluding the file itself. A Route Handler
 * (`route.ts`) does not inherit layouts, so it has none.
 */
export function enclosingLayoutPaths(relativePath: string): ReadonlyArray<string> {
  const segments = appRouterSegments(relativePath);
  if (segments === undefined || routeHandlerPattern.test(segments.at(-1) ?? '')) return [];
  const rootDepth = relativePath.split('/').length - segments.length;
  const parts = relativePath.split('/').slice(0, -1);
  const layouts: Array<string> = [];
  for (let length = rootDepth; length <= parts.length; length += 1) {
    layouts.push(...layoutFilesIn(parts.slice(0, length).join('/')));
  }
  return layouts.filter((layout) => layout !== relativePath);
}

/** Whether a module exports `generateMetadata` at run time (declared or re-exported). */
export function exportsGenerateMetadata(relativePath: string, content: string): boolean {
  return withSourceFile(relativePath, content, false, (sourceFile) =>
    runtimeExports(sourceFile).some(({ name }) => name === 'generateMetadata'),
  );
}

/** Whether a module exports route segment caching config (`dynamic`, `revalidate`, ...). */
export function exportsSegmentCachingConfig(relativePath: string, content: string): boolean {
  return withSourceFile(relativePath, content, false, hasCachingConfig);
}

/** The directives and run-time module specifiers of one module, for the reachability walk. */
export function moduleImportFacts(
  relativePath: string,
  content: string,
  isVerbatimModuleSyntax = false,
): ModuleImportFacts {
  const emit = effectiveImportEmit(relativePath, isVerbatimModuleSyntax);
  return withSourceFile(
    relativePath,
    content,
    { directives: [], runtimeSpecifiers: [] },
    (sourceFile) => ({
      directives: directivesOf(sourceFile.getStatements()),
      runtimeSpecifiers: runtimeModuleUses(sourceFile, emit).map(({ moduleName }) => moduleName),
    }),
  );
}

/**
 * Whether a module is a route entry the App Router renders or runs on the server: a page,
 * layout, template, route handler or another special file under `app/`.
 */
export function isAppRouterEntryFile(relativePath: string): boolean {
  return (
    appRouterSegments(relativePath) !== undefined &&
    appRouterEntryFilePattern.test(path.posix.basename(relativePath))
  );
}

/** The line of the `"use client"` directive that opens a module, if any. */
export function clientDirectiveLine(relativePath: string, content: string): number | undefined {
  return withSourceFile(relativePath, content, undefined, (sourceFile) => {
    const statements = sourceFile.getStatements();
    const index = directivesOf(statements).indexOf('use client');
    const statement = index === -1 ? undefined : statements[index];
    return statement === undefined ? undefined : getNodeLine(statement);
  });
}

/** The expression a `next.config` file exports: `export default X` or `module.exports = X`. */
function exportedConfigExpression(sourceFile: SourceFile): Node | undefined {
  for (const statement of sourceFile.getStatements()) {
    if (Node.isExportAssignment(statement)) return statement.getExpression();
    if (Node.isFunctionDeclaration(statement) && statement.isDefaultExport()) return statement;
    if (!Node.isExpressionStatement(statement)) continue;
    const expression = statement.getExpression();
    if (
      Node.isBinaryExpression(expression) &&
      expression.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
      expression.getLeft().getText() === 'module.exports'
    ) {
      return expression.getRight();
    }
  }
  return undefined;
}

/** The expression a config function returns: an arrow's body or its last top-level `return`. */
function returnedExpression(
  configFunction: ArrowFunction | FunctionDeclaration | FunctionExpression,
): Node | undefined {
  const body = configFunction.getBody();
  if (body === undefined) return undefined;
  if (!Node.isBlock(body)) return body;
  const returns = body.getStatements().filter((statement) => Node.isReturnStatement(statement));
  const lastReturn = returns.at(-1);
  return Node.isReturnStatement(lastReturn) ? lastReturn.getExpression() : undefined;
}

/**
 * The configuration object an exported expression resolves to, through local variables and
 * functions, `as`/`satisfies`, plugin wrappers such as `withBundleAnalyzer(nextConfig)` and
 * function configurations such as `export default (phase) => ({ ... })`.
 */
function configObject(
  sourceFile: SourceFile,
  expression: Node | undefined,
  depth = 0,
): ObjectLiteralExpression | undefined {
  if (expression === undefined || depth > maximumConfigDepth) return undefined;
  if (Node.isObjectLiteralExpression(expression)) return expression;
  if (
    Node.isParenthesizedExpression(expression) ||
    Node.isAsExpression(expression) ||
    Node.isSatisfiesExpression(expression)
  ) {
    return configObject(sourceFile, expression.getExpression(), depth + 1);
  }
  if (
    Node.isArrowFunction(expression) ||
    Node.isFunctionDeclaration(expression) ||
    Node.isFunctionExpression(expression)
  ) {
    return configObject(sourceFile, returnedExpression(expression), depth + 1);
  }
  if (Node.isAwaitExpression(expression)) {
    return configObject(sourceFile, expression.getExpression(), depth + 1);
  }
  if (Node.isIdentifier(expression)) {
    const name = expression.getText();
    const declaration =
      sourceFile.getVariableDeclaration(name)?.getInitializer() ?? sourceFile.getFunction(name);
    return configObject(sourceFile, declaration, depth + 1);
  }
  if (Node.isCallExpression(expression)) {
    return configObject(sourceFile, expression.getArguments()[0], depth + 1);
  }
  return undefined;
}

/** The keys of the top-level `env` object of the configuration a `next.config` file exports. */
export function nextConfigEnvironmentKeys(
  relativePath: string,
  content: string,
): ReadonlyArray<string> {
  return withSourceFile(relativePath, content, [], (sourceFile) => {
    const config = configObject(sourceFile, exportedConfigExpression(sourceFile));
    const environment = config?.getProperty('env');
    const initializer = Node.isPropertyAssignment(environment)
      ? environment.getInitializer()
      : undefined;
    if (!Node.isObjectLiteralExpression(initializer)) return [];
    return initializer
      .getProperties()
      .flatMap((property) =>
        Node.isPropertyAssignment(property) || Node.isShorthandPropertyAssignment(property)
          ? [property.getName().replaceAll(/["']/gu, '')]
          : [],
      );
  });
}
