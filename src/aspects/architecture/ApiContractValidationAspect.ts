import { parse as parseYaml } from 'yaml';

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
  toRelativePosixPath,
} from '../../utils/fileFilters';
import { buildLineIndex, getLineNumber } from '../../utils/lineIndex';
import { extractAddedLines } from '../../utils/unifiedDiff';

const openApiFileNamePattern = /(?:^|\/)(?:openapi|swagger)(?:[-.][^/]*)?\.(?:ya?ml|json)$/i;
const graphQlFileExtensionPattern = /\.(?:graphql|gql)$/i;

const httpMethods = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;

const regExpSpecialCharacterPattern = /[.*+?^${}()|[\]\\]/g;

function escapeForRegExp(value: string): string {
  return value.replaceAll(regExpSpecialCharacterPattern, String.raw`\$&`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// OpenAPI: discovery, parsing, structural validation
// ---------------------------------------------------------------------------

interface OpenApiOperation {
  readonly method: string;
  readonly path: string;
  readonly filePath: string;
  readonly line: number;
}

interface ParsedOpenApiContract {
  readonly filePath: string;
  readonly content: string;
  readonly parsed: unknown;
  readonly hasParseError: boolean;
}

function getIndentWidth(line: string): number {
  return line.length - line.trimStart().length;
}

/** Finds the line of a top-level `paths` entry key, indentation-agnostic. */
function findPathKeyLocation(
  content: string,
  rawPathKey: string,
): { readonly charIndex: number; readonly line: number; readonly indent: number } | undefined {
  const pattern = new RegExp(String.raw`^([ \t]*)${escapeForRegExp(rawPathKey)}:\s*$`, 'm');
  const match = pattern.exec(content);
  if (!match) return undefined;

  const lineIndex = buildLineIndex(content);
  return {
    charIndex: match.index,
    line: getLineNumber(lineIndex, match.index),
    indent: (match[1] ?? '').length,
  };
}

/** Finds the line of an HTTP method key within a path's block, bounded by indentation. */
function findOperationLine(content: string, rawPathKey: string, method: string): number {
  const location = findPathKeyLocation(content, rawPathKey);
  if (!location) return 1;

  const lineIndex = buildLineIndex(content);
  const methodPattern = new RegExp(String.raw`^\s*${method}:\s*$`);
  let offset = location.charIndex;
  const lines = content.slice(location.charIndex).split('\n');

  for (const [index, line] of lines.entries()) {
    if (index > 0) {
      const trimmed = line.trim();
      if (trimmed.length > 0 && getIndentWidth(line) <= location.indent) break;
      if (methodPattern.test(line)) return getLineNumber(lineIndex, offset);
    }
    offset += line.length + 1;
  }

  return location.line;
}

async function loadOpenApiContracts(
  context: AuditContext,
): Promise<ReadonlyArray<ParsedOpenApiContract>> {
  const gitignoreFilter = await createGitignoreFilter(context);
  const contractFiles = context.files.filter((file) => {
    const relativePath = toRelativePosixPath(file, context.projectRoot);
    return !gitignoreFilter.ignores(relativePath) && openApiFileNamePattern.test(relativePath);
  });

  const contracts: Array<ParsedOpenApiContract> = [];
  for (const file of contractFiles) {
    const relativePath = toRelativePosixPath(file, context.projectRoot);
    try {
      const content = await context.readFile(file);
      const parsed: unknown = parseYaml(content);
      contracts.push({ filePath: relativePath, content, parsed, hasParseError: false });
    } catch {
      contracts.push({
        filePath: relativePath,
        content: '',
        parsed: undefined,
        hasParseError: true,
      });
    }
  }
  return contracts;
}

function extractOpenApiOperations(
  contract: ParsedOpenApiContract,
): ReadonlyArray<OpenApiOperation> {
  const paths = isPlainObject(contract.parsed) ? contract.parsed['paths'] : undefined;
  if (!isPlainObject(paths)) return [];

  const operations: Array<OpenApiOperation> = [];
  for (const [pathKey, pathItem] of Object.entries(paths)) {
    if (!isPlainObject(pathItem)) continue;
    for (const method of httpMethods) {
      if (!(method in pathItem)) continue;
      operations.push({
        method: method.toUpperCase(),
        path: pathKey,
        filePath: contract.filePath,
        line: findOperationLine(contract.content, pathKey, method),
      });
    }
  }
  return operations;
}

function validateOpenApiStructure(contract: ParsedOpenApiContract): Array<AuditIssue> {
  const issues: Array<AuditIssue> = [];

  if (contract.hasParseError || !isPlainObject(contract.parsed)) {
    issues.push({
      severity: 'high',
      confidence: 'high',
      message: 'OpenAPI/Swagger contract file could not be parsed as valid YAML/JSON.',
      filePath: contract.filePath,
      line: 1,
      recommendation:
        'Fix the syntax error so the contract can be validated and consumed by tooling.',
    });
    return issues;
  }

  const parsed = contract.parsed;
  const hasVersionField =
    typeof parsed['openapi'] === 'string' || typeof parsed['swagger'] === 'string';
  if (!hasVersionField) {
    issues.push({
      severity: 'high',
      confidence: 'medium',
      message: 'Contract file is missing the "openapi"/"swagger" version field.',
      filePath: contract.filePath,
      line: 1,
      recommendation:
        'Add an "openapi: 3.x.x" (or "swagger: 2.0") field so tooling recognizes this file.',
    });
  }

  const info = parsed['info'];
  if (
    !isPlainObject(info) ||
    typeof info['title'] !== 'string' ||
    typeof info['version'] !== 'string'
  ) {
    issues.push({
      severity: 'medium',
      confidence: 'medium',
      message: 'OpenAPI contract is missing "info.title" or "info.version".',
      filePath: contract.filePath,
      line: 1,
      recommendation: 'Add an "info" object with "title" and "version".',
    });
  }

  const paths = parsed['paths'];
  if (!isPlainObject(paths) || Object.keys(paths).length === 0) {
    issues.push({
      severity: 'medium',
      confidence: 'medium',
      message: 'OpenAPI contract defines no paths.',
      filePath: contract.filePath,
      line: 1,
      recommendation: 'Add at least one path, or remove the unused contract file.',
    });
    return issues;
  }

  for (const [pathKey, pathItem] of Object.entries(paths)) {
    if (!isPlainObject(pathItem)) continue;
    for (const method of httpMethods) {
      const operation = pathItem[method];
      if (!isPlainObject(operation)) continue;
      const responses = operation['responses'];
      if (!isPlainObject(responses) || Object.keys(responses).length === 0) {
        issues.push({
          severity: 'medium',
          confidence: 'medium',
          message: `Operation "${method.toUpperCase()} ${pathKey}" has no responses defined.`,
          filePath: contract.filePath,
          line: findOperationLine(contract.content, pathKey, method),
          recommendation:
            'Define at least one response (e.g. 200/201/default) so consumers know the expected shape.',
        });
      }
    }
  }

  return issues;
}

// ---------------------------------------------------------------------------
// GraphQL: discovery, parsing, structural validation
// ---------------------------------------------------------------------------

interface GraphQlSchemaFile {
  readonly filePath: string;
  readonly sdl: string;
}

async function loadGraphQlSchemaFiles(
  context: AuditContext,
): Promise<ReadonlyArray<GraphQlSchemaFile>> {
  const gitignoreFilter = await createGitignoreFilter(context);
  const schemaFiles = context.files.filter((file) => {
    const relativePath = toRelativePosixPath(file, context.projectRoot);
    return !gitignoreFilter.ignores(relativePath) && graphQlFileExtensionPattern.test(relativePath);
  });

  const files: Array<GraphQlSchemaFile> = [];
  for (const file of schemaFiles) {
    try {
      const sdl = await context.readFile(file);
      files.push({ filePath: toRelativePosixPath(file, context.projectRoot), sdl });
    } catch {
      // Ignore unreadable schema files
    }
  }
  return files;
}

function validateGraphQlStructure(files: ReadonlyArray<GraphQlSchemaFile>): Array<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  let hasQueryType = false;

  for (const file of files) {
    const openBraceCount = (file.sdl.match(/\{/g) ?? []).length;
    const closeBraceCount = (file.sdl.match(/\}/g) ?? []).length;
    if (openBraceCount !== closeBraceCount) {
      issues.push({
        severity: 'high',
        confidence: 'medium',
        message: 'GraphQL schema file has unbalanced braces and likely fails to parse.',
        filePath: file.filePath,
        line: 1,
        recommendation: 'Check for a missing or extra "{" / "}" in the schema.',
      });
    }
    if (/(?:^|\s)(?:extend\s+)?type\s+Query\s*\{/.test(file.sdl)) hasQueryType = true;
  }

  if (files.length > 0 && !hasQueryType) {
    issues.push({
      severity: 'medium',
      confidence: 'medium',
      message: 'No "type Query" root defined across the GraphQL schema files.',
      filePath: files[0]?.filePath ?? '',
      line: 1,
      recommendation: 'Define a Query root type — every GraphQL schema needs one.',
    });
  }

  return issues;
}

/** Finds the char index just after a balanced block's opening brace, scanning from `fromIndex`. */
function extractBraceBlock(
  content: string,
  openBraceIndex: number,
): { readonly block: string; readonly endIndex: number } {
  let depth = 0;
  for (let index = openBraceIndex; index < content.length; index += 1) {
    const character = content.charAt(index);
    if (character === '{') depth += 1;
    else if (character === '}') {
      depth -= 1;
      if (depth === 0) return { block: content.slice(openBraceIndex + 1, index), endIndex: index };
    }
  }
  return { block: content.slice(openBraceIndex + 1), endIndex: content.length };
}

const topLevelKeyPattern =
  /^(?:async\s+)?(?:public\s+|private\s+|protected\s+)?([A-Za-z_]\w*)\s*[:(]/;

/** Field/key names declared directly inside a `{ ... }` block (not nested deeper). */
function extractTopLevelKeys(
  block: string,
): ReadonlyArray<{ readonly name: string; readonly lineOffset: number }> {
  const results: Array<{ name: string; lineOffset: number }> = [];
  let depth = 0;

  for (const [index, line] of block.split('\n').entries()) {
    if (depth === 0) {
      const match = topLevelKeyPattern.exec(line.trim());
      if (match?.[1]) results.push({ name: match[1], lineOffset: index });
    }
    for (const character of line) {
      if (character === '{') depth += 1;
      else if (character === '}') depth -= 1;
    }
  }

  return results;
}

interface GraphQlRootField {
  readonly type: 'Query' | 'Mutation' | 'Subscription';
  readonly field: string;
  readonly filePath: string;
  readonly line: number;
}

const graphQlRootTypePattern = /(?:extend\s+)?type\s+(Query|Mutation|Subscription)\s*\{/g;

function extractGraphQlSchemaFields(
  files: ReadonlyArray<GraphQlSchemaFile>,
): ReadonlyArray<GraphQlRootField> {
  const fields: Array<GraphQlRootField> = [];

  for (const file of files) {
    const lineIndex = buildLineIndex(file.sdl);
    for (const match of file.sdl.matchAll(graphQlRootTypePattern)) {
      const rootType = match[1];
      if (rootType !== 'Query' && rootType !== 'Mutation' && rootType !== 'Subscription') continue;

      const openBraceIndex = match.index + match[0].length - 1;
      const { block } = extractBraceBlock(file.sdl, openBraceIndex);
      const openBraceLine = getLineNumber(lineIndex, openBraceIndex);

      for (const { name, lineOffset } of extractTopLevelKeys(block)) {
        fields.push({
          type: rootType,
          field: name,
          filePath: file.filePath,
          line: openBraceLine + lineOffset,
        });
      }
    }
  }

  return fields;
}

// ---------------------------------------------------------------------------
// Code-side scanning: REST routes and GraphQL resolvers
// ---------------------------------------------------------------------------

interface CodeRoute {
  readonly method: string;
  readonly path: string;
  readonly filePath: string;
  readonly line: number;
}

const expressStyleRoutePattern = new RegExp(
  String.raw`\b(?:app|router|server|api|fastify)\.(${httpMethods.join('|')})\s*\(\s*(['"\`])([^'"\`]*)\2`,
  'g',
);
const nestControllerPattern = /@Controller\(\s*(?:(['"`])([^'"`]*)\1)?\s*\)/g;
const nestMethodDecoratorPattern =
  /@(Get|Post|Put|Patch|Delete|Head|Options)\(\s*(?:(['"`])([^'"`]*)\2)?\s*\)/g;

function joinRoutePaths(prefix: string, suffix: string): string {
  const cleanedPrefix = prefix.replace(/\/+$/, '');
  let cleanedSuffix = suffix;
  if (cleanedSuffix !== '' && !cleanedSuffix.startsWith('/')) {
    cleanedSuffix = `/${cleanedSuffix}`;
  }
  const combined = `${cleanedPrefix}${cleanedSuffix}`;
  return combined === '' ? '/' : combined;
}

function extractExpressStyleRoutes(
  content: string,
  filePath: string,
  lineIndex: ReadonlyArray<number>,
): Array<CodeRoute> {
  const routes: Array<CodeRoute> = [];
  for (const match of content.matchAll(expressStyleRoutePattern)) {
    const method = match[1];
    const routePath = match[3];
    if (method === undefined || routePath === undefined) continue;
    routes.push({
      method: method.toUpperCase(),
      path: routePath,
      filePath,
      line: getLineNumber(lineIndex, match.index),
    });
  }
  return routes;
}

type NestMarker =
  | { readonly index: number; readonly kind: 'controller'; readonly prefix: string }
  | {
      readonly index: number;
      readonly kind: 'method';
      readonly method: string;
      readonly path: string;
    };

function collectNestMarkers(content: string): ReadonlyArray<NestMarker> {
  const markers: Array<NestMarker> = [];

  for (const match of content.matchAll(nestControllerPattern)) {
    markers.push({ index: match.index, kind: 'controller', prefix: match[2] ?? '' });
  }
  for (const match of content.matchAll(nestMethodDecoratorPattern)) {
    const method = match[1];
    if (method === undefined) continue;
    markers.push({ index: match.index, kind: 'method', method, path: match[3] ?? '' });
  }

  return markers.toSorted((a, b) => a.index - b.index);
}

function extractNestStyleRoutes(
  content: string,
  filePath: string,
  lineIndex: ReadonlyArray<number>,
): Array<CodeRoute> {
  const routes: Array<CodeRoute> = [];
  let currentPrefix = '';

  for (const marker of collectNestMarkers(content)) {
    if (marker.kind === 'controller') {
      currentPrefix = marker.prefix;
      continue;
    }

    routes.push({
      method: marker.method.toUpperCase(),
      path: joinRoutePaths(currentPrefix, marker.path),
      filePath,
      line: getLineNumber(lineIndex, marker.index),
    });
  }

  return routes;
}

const resolverMapObjectPattern = /\b(Query|Mutation|Subscription)\s*:\s*\{/g;
const resolverDecoratorPattern =
  /@(Query|Mutation|Subscription)\([^)]*\)\s*(?:\w+\s+)*([A-Za-z_]\w*)\s*\(/g;

function extractResolverFields(
  content: string,
  filePath: string,
  lineIndex: ReadonlyArray<number>,
): Array<GraphQlRootField> {
  const fields: Array<GraphQlRootField> = [];

  for (const match of content.matchAll(resolverMapObjectPattern)) {
    const type = match[1];
    if (type !== 'Query' && type !== 'Mutation' && type !== 'Subscription') continue;
    const openBraceIndex = match.index + match[0].length - 1;
    const { block } = extractBraceBlock(content, openBraceIndex);
    const openBraceLine = getLineNumber(lineIndex, openBraceIndex);
    for (const { name, lineOffset } of extractTopLevelKeys(block)) {
      fields.push({ type, field: name, filePath, line: openBraceLine + lineOffset });
    }
  }

  for (const match of content.matchAll(resolverDecoratorPattern)) {
    const type = match[1];
    const field = match[2];
    if (
      (type !== 'Query' && type !== 'Mutation' && type !== 'Subscription') ||
      field === undefined
    ) {
      continue;
    }
    fields.push({ type, field, filePath, line: getLineNumber(lineIndex, match.index) });
  }

  return fields;
}

// ---------------------------------------------------------------------------
// Cross-checks: contract <-> implementation
// ---------------------------------------------------------------------------

function normalizeRoutePath(rawPath: string): string {
  let normalized = rawPath.trim();
  if (!normalized.startsWith('/')) normalized = `/${normalized}`;
  normalized = normalized.replaceAll(/:([A-Za-z_]\w*)/g, '{$1}');
  if (normalized.length > 1 && normalized.endsWith('/')) normalized = normalized.slice(0, -1);
  return normalized;
}

function crossCheckOpenApiRoutes(
  contractOperations: ReadonlyArray<OpenApiOperation>,
  codeRoutes: ReadonlyArray<CodeRoute>,
): Array<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  const contractKeys = new Set(
    contractOperations.map(
      (operation) => `${operation.method} ${normalizeRoutePath(operation.path)}`,
    ),
  );
  const codeKeysSeen = new Set<string>();

  for (const route of codeRoutes) {
    const key = `${route.method} ${normalizeRoutePath(route.path)}`;
    codeKeysSeen.add(key);
    if (!contractKeys.has(key)) {
      issues.push({
        severity: 'medium',
        confidence: 'low',
        message: `Route "${route.method} ${route.path}" is implemented but missing from the OpenAPI contract.`,
        filePath: route.filePath,
        line: route.line,
        recommendation:
          'Add this operation to the OpenAPI contract, or remove the route if unintentional.',
      });
    }
  }

  if (codeRoutes.length > 0) {
    for (const operation of contractOperations) {
      const key = `${operation.method} ${normalizeRoutePath(operation.path)}`;
      if (!codeKeysSeen.has(key)) {
        issues.push({
          severity: 'low',
          confidence: 'low',
          message: `OpenAPI contract defines "${operation.method} ${operation.path}" but no matching route was found in code.`,
          filePath: operation.filePath,
          line: operation.line,
          recommendation:
            'Implement the operation, or remove it from the contract if no longer offered.',
        });
      }
    }
  }

  return issues;
}

function crossCheckGraphQlResolvers(
  schemaFields: ReadonlyArray<GraphQlRootField>,
  resolverFields: ReadonlyArray<GraphQlRootField>,
): Array<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  const resolverKeys = new Set(resolverFields.map((field) => `${field.type}.${field.field}`));
  const schemaKeys = new Set(schemaFields.map((field) => `${field.type}.${field.field}`));

  if (resolverFields.length > 0) {
    for (const field of schemaFields) {
      const key = `${field.type}.${field.field}`;
      if (!resolverKeys.has(key)) {
        issues.push({
          severity: 'medium',
          confidence: 'low',
          message: `Schema defines "${field.type}.${field.field}" but no matching resolver was found.`,
          filePath: field.filePath,
          line: field.line,
          recommendation:
            'Implement the resolver, or remove the field from the schema if it is unused.',
        });
      }
    }
  }

  for (const field of resolverFields) {
    const key = `${field.type}.${field.field}`;
    if (!schemaKeys.has(key)) {
      issues.push({
        severity: 'low',
        confidence: 'low',
        message: `Resolver defines "${field.type}.${field.field}" which is not present in the GraphQL schema.`,
        filePath: field.filePath,
        line: field.line,
        recommendation: 'Add the field to the schema, or remove the stale resolver.',
      });
    }
  }

  return issues;
}

// ---------------------------------------------------------------------------
// PR mode: breaking-change detection from the schema diff
// ---------------------------------------------------------------------------

const hunkHeaderPattern = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

interface RemovedDiffLine {
  readonly anchorLine: number;
  readonly content: string;
}

/** Removed diff lines, anchored to the nearest line in the *new* version of the file. */
function extractRemovedLines(diffText: string): ReadonlyArray<RemovedDiffLine> {
  const removedLines: Array<RemovedDiffLine> = [];
  let newFileLineNumber = 0;
  let isInsideHunk = false;

  for (const line of diffText.split('\n')) {
    const hunkMatch = hunkHeaderPattern.exec(line);
    if (hunkMatch) {
      const capturedLineNumber = hunkMatch[1];
      newFileLineNumber = capturedLineNumber === undefined ? 0 : Number(capturedLineNumber);
      isInsideHunk = true;
      continue;
    }
    if (!isInsideHunk || line.startsWith('\\')) continue;

    if (line.startsWith('-')) {
      removedLines.push({ anchorLine: newFileLineNumber, content: line.slice(1) });
    } else {
      newFileLineNumber++;
    }
  }

  return removedLines;
}

const openApiPathKeyLinePattern = /^\s{2}(\/[^:\s]*):\s*$/;
const openApiOperationIdLinePattern = /^\s*operationId:\s*(\S+)/;
const graphQlTypeDeclLinePattern = /^\s*(?:extend\s+)?type\s+(\w+)\s*\{/;
const graphQlFieldLinePattern = /^\s*([A-Za-z_]\w*)\s*(?:\([^)]*\))?\s*:\s*([\w[\]!]+)/;

function detectOpenApiBreakingChanges(diffText: string, filePath: string): Array<AuditIssue> {
  const removedLines = extractRemovedLines(diffText);
  const addedTextSet = new Set(extractAddedLines(diffText).map((line) => line.content.trim()));
  const issues: Array<AuditIssue> = [];

  for (const { anchorLine, content } of removedLines) {
    if (addedTextSet.has(content.trim())) continue;

    const pathMatch = openApiPathKeyLinePattern.exec(content);
    if (pathMatch?.[1]) {
      issues.push({
        severity: 'high',
        confidence: 'medium',
        message: `OpenAPI contract removed path "${pathMatch[1]}" — breaking change for any client still calling it.`,
        filePath,
        line: anchorLine,
        recommendation:
          'Deprecate the path first, or bump the API major version, instead of removing it outright.',
      });
      continue;
    }

    const operationIdMatch = openApiOperationIdLinePattern.exec(content);
    if (operationIdMatch?.[1]) {
      issues.push({
        severity: 'medium',
        confidence: 'low',
        message: `OpenAPI operation "${operationIdMatch[1]}" was removed from the contract.`,
        filePath,
        line: anchorLine,
        recommendation:
          'Confirm no client depends on this operation before removing it, or version the endpoint.',
      });
    }
  }

  return issues;
}

function detectGraphQlBreakingChanges(diffText: string, filePath: string): Array<AuditIssue> {
  const removedLines = extractRemovedLines(diffText);
  const addedLines = extractAddedLines(diffText);
  const addedTypeNames = new Set(
    addedLines.map((line) => graphQlTypeDeclLinePattern.exec(line.content)?.[1]).filter(Boolean),
  );
  const addedFieldTypeByName = new Map<string, string>();
  for (const line of addedLines) {
    const match = graphQlFieldLinePattern.exec(line.content);
    if (match?.[1] && match[2]) addedFieldTypeByName.set(match[1], match[2]);
  }

  const issues: Array<AuditIssue> = [];

  for (const { anchorLine, content } of removedLines) {
    const typeMatch = graphQlTypeDeclLinePattern.exec(content);
    if (typeMatch?.[1]) {
      if (!addedTypeNames.has(typeMatch[1])) {
        issues.push({
          severity: 'high',
          confidence: 'medium',
          message: `GraphQL type "${typeMatch[1]}" was removed from the schema — breaking change for any query/mutation using it.`,
          filePath,
          line: anchorLine,
          recommendation:
            'Deprecate fields with @deprecated before removal instead of removing the type outright.',
        });
      }
      continue;
    }

    const fieldMatch = graphQlFieldLinePattern.exec(content);
    const fieldName = fieldMatch?.[1];
    const removedType = fieldMatch?.[2];
    if (fieldName === undefined || removedType === undefined) continue;

    const addedType = addedFieldTypeByName.get(fieldName);
    if (addedType === undefined) {
      issues.push({
        severity: 'high',
        confidence: 'low',
        message: `GraphQL field "${fieldName}" was removed from the schema — breaking change for any client selecting it.`,
        filePath,
        line: anchorLine,
        recommendation:
          'Deprecate the field with @deprecated before removing it, rather than removing it outright.',
      });
    } else if (addedType === `${removedType}!`) {
      issues.push({
        severity: 'medium',
        confidence: 'low',
        message: `GraphQL field "${fieldName}" changed from nullable ${removedType} to non-null ${addedType} — breaking for clients not always providing/expecting a value.`,
        filePath,
        line: anchorLine,
        recommendation:
          'Avoid tightening nullability on an existing field; introduce a new field instead if it must be required.',
      });
    } else if (addedType !== removedType) {
      issues.push({
        severity: 'high',
        confidence: 'low',
        message: `GraphQL field "${fieldName}" changed type from ${removedType} to ${addedType} — breaking change.`,
        filePath,
        line: anchorLine,
        recommendation:
          "Introduce a new field for the new type instead of changing an existing field's type.",
      });
    }
  }

  return issues;
}

// ---------------------------------------------------------------------------
// Aspect
// ---------------------------------------------------------------------------

export class ApiContractValidationAspect implements AuditAspect {
  public readonly id = 'api-contract-validation' as AspectId;
  public readonly name = 'API Contract Validation';

  public async run(context: AuditContext): Promise<AspectResult> {
    const [openApiContracts, graphQlSchemaFiles] = await Promise.all([
      loadOpenApiContracts(context),
      loadGraphQlSchemaFiles(context),
    ]);

    if (openApiContracts.length === 0 && graphQlSchemaFiles.length === 0) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary:
          'No OpenAPI/Swagger or GraphQL schema contract detected — skipping contract validation.',
        details: 'No openapi/swagger file or .graphql/.gql schema file was found in the project.',
        issues: [],
      };
    }

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);

    const issues: Array<AuditIssue> = [];
    const scannedFileCount =
      openApiContracts.length + graphQlSchemaFiles.length + sourceFiles.length;

    if (openApiContracts.length > 0) {
      const contractOperations = openApiContracts.flatMap((contract) =>
        extractOpenApiOperations(contract),
      );
      const codeRoutes: Array<CodeRoute> = [];
      for (const file of sourceFiles) {
        try {
          const content = await context.readFile(file);
          const relativePath = toRelativePosixPath(file, context.projectRoot);
          const lineIndex = buildLineIndex(content);
          codeRoutes.push(
            ...extractExpressStyleRoutes(content, relativePath, lineIndex),
            ...extractNestStyleRoutes(content, relativePath, lineIndex),
          );
        } catch {
          // Ignore read errors
        }
      }

      for (const contract of openApiContracts) {
        issues.push(...validateOpenApiStructure(contract));
      }
      issues.push(...crossCheckOpenApiRoutes(contractOperations, codeRoutes));
    }

    if (graphQlSchemaFiles.length > 0) {
      issues.push(...validateGraphQlStructure(graphQlSchemaFiles));

      const schemaFields = extractGraphQlSchemaFields(graphQlSchemaFiles);
      const resolverFields: Array<GraphQlRootField> = [];
      for (const file of sourceFiles) {
        try {
          const content = await context.readFile(file);
          const relativePath = toRelativePosixPath(file, context.projectRoot);
          resolverFields.push(
            ...extractResolverFields(content, relativePath, buildLineIndex(content)),
          );
        } catch {
          // Ignore read errors
        }
      }
      issues.push(...crossCheckGraphQlResolvers(schemaFields, resolverFields));
    }

    if (context.isPullRequestMode) {
      issues.push(
        ...(await this.detectBreakingChanges(context, openApiContracts, graphQlSchemaFiles)),
      );
    }

    const score = calculateDensityScore(issues, scannedFileCount);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} API contract issue(s).`
          : 'No API contract issues detected.',
      details: `Checked ${openApiContracts.length.toString()} OpenAPI/Swagger file(s) and ${graphQlSchemaFiles.length.toString()} GraphQL schema file(s) against ${sourceFiles.length.toString()} source file(s).`,
      issues,
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async detectBreakingChanges(
    context: AuditContext,
    openApiContracts: ReadonlyArray<ParsedOpenApiContract>,
    graphQlSchemaFiles: ReadonlyArray<GraphQlSchemaFile>,
  ): Promise<Array<AuditIssue>> {
    const changedFiles = await context.getChangedFiles();
    const changedRelativePaths = new Set(
      changedFiles.map((file) => toRelativePosixPath(file, context.projectRoot)),
    );

    const issues: Array<AuditIssue> = [];

    for (const contract of openApiContracts) {
      if (!changedRelativePaths.has(contract.filePath)) continue;
      try {
        const diff = await context.getDiff(contract.filePath);
        issues.push(...detectOpenApiBreakingChanges(diff, contract.filePath));
      } catch {
        // Ignore diff errors
      }
    }

    for (const file of graphQlSchemaFiles) {
      if (!changedRelativePaths.has(file.filePath)) continue;
      try {
        const diff = await context.getDiff(file.filePath);
        issues.push(...detectGraphQlBreakingChanges(diff, file.filePath));
      } catch {
        // Ignore diff errors
      }
    }

    return issues;
  }
}
