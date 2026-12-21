import path from 'node:path';
import { Node, type SourceFile, SyntaxKind } from 'ts-morph';

import { type Severity } from '../../types';
import { disposeSourceFile, getNodeLine, parseSourceFile } from '../../utils/astParser';

/** One Next.js problem in a file. */
export interface NextjsFinding {
  readonly severity: Severity;
  readonly message: string;
  /** 1-based line, when the problem sits on one. */
  readonly line?: number | undefined;
  readonly recommendation: string;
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

/** A `generateMetadata` export, declared or re-exported. */
const generateMetadataExportPattern =
  /export\s+(?:async\s+)?(?:const|let|function)\s+generateMetadata\b|export\s*\{[^}]*\bgenerateMetadata\b/u;

/** The App Router page file of a route, such as `app/blog/[slug]/page.tsx`. */
const pageFilePattern = /^page\.(?:tsx|jsx|ts|js)$/u;

/** The extensions a layout file may have. */
export const layoutExtensions: ReadonlyArray<string> = ['tsx', 'jsx', 'ts', 'js'];

/** The directives at the top of a file, such as `use client`. */
function prologueDirectives(sourceFile: SourceFile): ReadonlyArray<string> {
  const directives: Array<string> = [];
  for (const statement of sourceFile.getStatements()) {
    if (!Node.isExpressionStatement(statement)) break;
    const expression = statement.getExpression();
    if (!Node.isStringLiteral(expression)) break;
    directives.push(expression.getLiteralText());
  }
  return directives;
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

/** The name and line of each export that a client component may not have. */
function findClientMetadataExports(sourceFile: SourceFile): Array<NextjsFinding> {
  const findings: Array<NextjsFinding> = [];
  for (const statement of sourceFile.getStatements()) {
    const names: Array<string> = [];
    if (Node.isVariableStatement(statement) && statement.isExported()) {
      names.push(...statement.getDeclarations().map((declaration) => declaration.getName()));
    } else if (Node.isFunctionDeclaration(statement) && statement.isExported()) {
      names.push(statement.getName() ?? '');
    }
    for (const name of names.filter((exportName) => metadataExportNames.has(exportName))) {
      findings.push({
        severity: 'high',
        message: `Client component exports "${name}", which Next.js only allows in server components`,
        line: getNodeLine(statement),
        recommendation:
          'Move the metadata export to a server component (the page or a layout) and keep the interactive part in a child client component.',
      });
    }
  }
  return findings;
}

function findAsyncClientComponent(sourceFile: SourceFile): NextjsFinding | undefined {
  const asyncDefault = sourceFile
    .getFunctions()
    .find((declaration) => declaration.isDefaultExport() && declaration.isAsync());
  if (asyncDefault === undefined) return undefined;
  return {
    severity: 'high',
    message: 'Client component is an async function, which React does not support',
    line: getNodeLine(asyncDefault),
    recommendation:
      'Fetch the data in a server component and pass it as props, or load it in the client component with an effect or a data-fetching hook.',
  };
}

function findServerOnlyImports(sourceFile: SourceFile): Array<NextjsFinding> {
  return sourceFile.getImportDeclarations().flatMap((declaration) => {
    const moduleName = declaration.getModuleSpecifierValue();
    const isServerOnly = serverOnlyModules.has(moduleName) || moduleName.startsWith('node:');
    if (!isServerOnly || declaration.isTypeOnly()) return [];
    return [
      {
        severity: 'high' as const,
        message: `Client component imports server-only module "${moduleName}"`,
        line: getNodeLine(declaration),
        recommendation:
          'Keep server code in server components, route handlers or server actions, and pass only the data the client needs.',
      },
    ];
  });
}

function findServerEnvironmentReads(sourceFile: SourceFile): Array<NextjsFinding> {
  const findings: Array<NextjsFinding> = [];
  const reported = new Set<string>();
  for (const access of sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
    if (access.getExpression().getText() !== 'process.env') continue;
    const name = access.getName();
    if (name.startsWith('NEXT_PUBLIC_') || browserEnvironmentVariables.has(name)) continue;
    if (reported.has(name)) continue;
    reported.add(name);
    findings.push({
      severity: 'medium',
      message: `Client component reads process.env.${name}, which is undefined in the browser`,
      line: getNodeLine(access),
      recommendation:
        'Only `NEXT_PUBLIC_*` variables reach the browser. Read secrets on the server; expose a value deliberately with the `NEXT_PUBLIC_` prefix when it is safe to publish.',
    });
  }
  return findings;
}

/** Whether `<img>` is the right element here: an `ImageResponse` or e-mail template. */
function isImageElementExpected(relativePath: string, sourceFile: SourceFile): boolean {
  const baseName = path.posix.basename(relativePath);
  if (imageResponseFilePattern.test(baseName) || baseName.startsWith('_document.')) return true;
  return sourceFile
    .getImportDeclarations()
    .some(
      (declaration) =>
        ['next/og', '@vercel/og'].includes(declaration.getModuleSpecifierValue()) ||
        declaration.getModuleSpecifierValue().startsWith('@react-email/'),
    );
}

function findImageElements(relativePath: string, sourceFile: SourceFile): Array<NextjsFinding> {
  if (!/\.(?:tsx|jsx)$/u.test(relativePath) || isImageElementExpected(relativePath, sourceFile)) {
    return [];
  }
  const elements = [
    ...sourceFile.getDescendantsOfKind(SyntaxKind.JsxOpeningElement),
    ...sourceFile.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
  ].filter((element) => element.getTagNameNode().getText() === 'img');
  return elements.map((element) => ({
    severity: 'low',
    message: '<img> is used instead of next/image',
    line: getNodeLine(element),
    recommendation:
      'Use `<Image>` from `next/image` for automatic resizing, modern formats, lazy loading and reserved space against layout shift.',
  }));
}

/** Whether a module sets its segment's caching with `export const dynamic`/`revalidate`. */
function hasCachingConfig(sourceFile: SourceFile): boolean {
  return sourceFile
    .getVariableStatements()
    .some(
      (statement) =>
        statement.isExported() &&
        statement
          .getDeclarations()
          .some((declaration) => cachingConfigNames.has(declaration.getName())),
    );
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

function findUncachedFetches(sourceFile: SourceFile): Array<NextjsFinding> {
  if (hasCachingConfig(sourceFile) || sourceFile.getFullText().includes('use cache')) return [];
  return sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => {
      const callee = call.getExpression();
      return Node.isIdentifier(callee) && callee.getText() === 'fetch';
    })
    .filter((call) => lacksCachingStrategy(call.getArguments()))
    .map((call) => ({
      severity: 'low',
      message: 'fetch() on the server has no caching strategy',
      line: getNodeLine(call),
      recommendation:
        "Say how the response is cached: `{ cache: 'force-cache' }`, `{ cache: 'no-store' }` or `{ next: { revalidate: seconds } }`. The default changed between Next.js 14 and 15, so an implicit default caches differently after an upgrade.",
    }));
}

/**
 * Findings for one source file: misplaced directives; for a client component, metadata
 * exports, an async component, server-only imports and server environment variables; `<img>`
 * elements; and in App Router server modules, `fetch` calls without a caching strategy.
 */
export function analyzeNextjsFile(
  relativePath: string,
  content: string,
): ReadonlyArray<NextjsFinding> {
  const sourceFile = parseSourceFile(relativePath, content);
  if (sourceFile === undefined) return [];
  try {
    const directives = prologueDirectives(sourceFile);
    const findings = [
      ...findMisplacedDirectives(sourceFile, directives.length),
      ...findImageElements(relativePath, sourceFile),
    ];
    if (directives.includes('use client')) {
      findings.push(
        ...findClientMetadataExports(sourceFile),
        ...findServerOnlyImports(sourceFile),
        ...findServerEnvironmentReads(sourceFile),
      );
      const asyncComponent = findAsyncClientComponent(sourceFile);
      if (asyncComponent !== undefined) findings.push(asyncComponent);
    } else if (
      !directives.includes('use server') &&
      appRouterSegments(relativePath) !== undefined
    ) {
      findings.push(...findUncachedFetches(sourceFile));
    }
    return findings.toSorted((left, right) => (left.line ?? 0) - (right.line ?? 0));
  } finally {
    disposeSourceFile(sourceFile);
  }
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
    layouts.push(...layoutExtensions.map((extension) => `${directory}/layout.${extension}`));
  }
  return layouts;
}

/** Whether a module exports `generateMetadata`. */
export function exportsGenerateMetadata(content: string): boolean {
  return generateMetadataExportPattern.test(content);
}
