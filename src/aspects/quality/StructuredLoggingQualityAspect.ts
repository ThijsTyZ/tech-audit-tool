import path from 'node:path';
import {
  Node,
  SyntaxKind,
  type ArrowFunction,
  type CallExpression,
  type FunctionDeclaration,
  type FunctionExpression,
  type MethodDeclaration,
  type SourceFile,
} from 'ts-morph';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { calculateDensityScore } from '../../utils/aspectScoring';
import {
  disposeSourceFile,
  getNodeLine,
  getNodeLineText,
  parseSourceFile,
} from '../../utils/astParser';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';
import {
  filterByDependencyPrefixes,
  getAllDependencyNames,
  readPackageJson,
} from '../../utils/packageDependencies';
import { extractChangedLineRangesByFile, type LineRange } from '../../utils/unifiedDiff';

interface LoggingLibrary {
  readonly name: string;
  readonly dependencyPrefixes: ReadonlyArray<string>;
}

const structuredLoggingLibraries: ReadonlyArray<LoggingLibrary> = [
  { name: 'winston', dependencyPrefixes: ['winston'] },
  { name: 'pino', dependencyPrefixes: ['pino'] },
  { name: 'bunyan', dependencyPrefixes: ['bunyan'] },
  { name: 'log4js', dependencyPrefixes: ['log4js'] },
  { name: 'loglevel', dependencyPrefixes: ['loglevel'] },
  { name: 'consola', dependencyPrefixes: ['consola'] },
  { name: 'signale', dependencyPrefixes: ['signale'] },
  { name: 'roarr', dependencyPrefixes: ['roarr'] },
  { name: '@nestjs/common', dependencyPrefixes: ['@nestjs/common'] },
];

// Debug-level console methods that should never survive into production,
// regardless of whether a structured logger is available. Any other
// console.* method (warn, error, table, dir, assert, ...) is only flagged
// when a structured logger has already been adopted for the project.
const debugLevelConsoleMethods = new Set(['log', 'info', 'debug', 'trace']);
const loggerMethodNames = new Set(['log', 'info', 'debug', 'warn', 'error', 'trace', 'fatal']);

const piiKeywordPattern =
  /\b(?:email|password|ssn|cardNumber|card_number|creditCard|credit_card|phone|phoneNumber|phone_number|socialSecurity|social_security|dateOfBirth|date_of_birth|apiKey|api_key|authorization)\b|token|secret/i;

const cliPathSegmentPattern = /(?:^|\/)(?:bin|cli|scripts)\//i;

const handlerHttpMethodNames = new Set([
  'GET',
  'POST',
  'PUT',
  'DELETE',
  'PATCH',
  'HEAD',
  'OPTIONS',
]);
const expressRegistrationMethodNames = new Set(['get', 'post', 'put', 'delete', 'patch', 'use']);
const nestDecoratorNames = new Set(['Get', 'Post', 'Put', 'Delete', 'Patch']);

const correlationIdPattern =
  /\b(?:requestId|request_id|correlationId|correlation_id|traceId|trace_id|x-request-id)\b|\breq(?:uest)?\.id\b/i;

type FunctionLikeNode =
  ArrowFunction | FunctionDeclaration | FunctionExpression | MethodDeclaration;

interface LoggingCallInfo {
  readonly callExpression: CallExpression;
  readonly kind: 'console' | 'logger';
  readonly methodName: string;
}

function isFunctionLikeNode(node: Node | undefined): node is FunctionLikeNode {
  return (
    node !== undefined &&
    (Node.isArrowFunction(node) ||
      Node.isFunctionDeclaration(node) ||
      Node.isFunctionExpression(node) ||
      Node.isMethodDeclaration(node))
  );
}

function isCliContextFile(relativePath: string, content: string): boolean {
  return cliPathSegmentPattern.test(relativePath) || content.startsWith('#!');
}

/**
 * Recognizes `console.<any method>(...)` and `logger.<level>(...)` /
 * `log.<level>(...)` calls via the AST (rather than a text regex), so
 * comments and string literals that merely mention these calls are never
 * mistaken for real ones.
 */
function getLoggingCallInfo(callExpression: CallExpression): LoggingCallInfo | undefined {
  const callee = callExpression.getExpression();
  if (!Node.isPropertyAccessExpression(callee)) return undefined;

  const objectExpression = callee.getExpression();
  if (!Node.isIdentifier(objectExpression)) return undefined;

  const objectName = objectExpression.getText().toLowerCase();
  const methodName = callee.getName();

  if (objectName === 'console') {
    return { callExpression, kind: 'console', methodName };
  }

  if ((objectName === 'logger' || objectName === 'log') && loggerMethodNames.has(methodName)) {
    return { callExpression, kind: 'logger', methodName };
  }

  return undefined;
}

function collectLoggingCalls(scope: SourceFile | FunctionLikeNode): ReadonlyArray<LoggingCallInfo> {
  const calls: Array<LoggingCallInfo> = [];
  for (const callExpression of scope.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const info = getLoggingCallInfo(callExpression);
    if (info !== undefined) calls.push(info);
  }
  return calls;
}

/**
 * Finds the line of the first PII-looking identifier/string within a log
 * call's arguments, searching the whole argument span (not just the call's
 * starting line) so PII passed a few lines down in a multi-line call — e.g.
 * `logger.info({\n  email: user.email\n})` — is still caught.
 */
function findPiiFieldLine(callExpression: CallExpression): number | undefined {
  for (const argument of callExpression.getArguments()) {
    // Only test leaf identifier/string nodes individually — testing a
    // composite node's full text (e.g. a multi-line object literal) would
    // match on any PII keyword anywhere inside it and report the composite
    // node's own (often wrong) starting line instead of the field's line.
    const candidates: Array<Node> = [
      ...argument.getDescendantsOfKind(SyntaxKind.Identifier),
      ...argument.getDescendantsOfKind(SyntaxKind.StringLiteral),
    ];
    if (Node.isIdentifier(argument) || Node.isStringLiteral(argument)) {
      candidates.unshift(argument);
    }
    const match = candidates.find((node) => piiKeywordPattern.test(node.getText()));
    if (match !== undefined) return getNodeLine(match);
  }
  return undefined;
}

function buildLoggingIssuesForFile(
  sourceFile: SourceFile,
  relativePath: string,
  hasStructuredLogger: boolean,
): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  const isCliFile = isCliContextFile(relativePath, sourceFile.getFullText());

  for (const { callExpression, kind, methodName } of collectLoggingCalls(sourceFile)) {
    const line = getNodeLine(callExpression);
    const snippet = getNodeLineText(callExpression);

    if (kind === 'console' && !isCliFile) {
      if (debugLevelConsoleMethods.has(methodName)) {
        issues.push({
          severity: 'medium',
          message: `console.${methodName} left in production code`,
          filePath: relativePath,
          line,
          snippet,
          recommendation: hasStructuredLogger
            ? "Route this through the project's structured logger instead of console, so log level, timestamps, and metadata stay consistent."
            : 'Remove debug-only console output from production code paths, or gate it behind a debug flag / structured logger.',
        });
      } else if (hasStructuredLogger) {
        issues.push({
          severity: 'low',
          message: `console.${methodName} used despite a structured logger being available`,
          filePath: relativePath,
          line,
          snippet,
          recommendation:
            "Use the project's structured logger instead of console so this log entry carries the same structure, level, and metadata as the rest of the application's logs.",
        });
      }
    }

    const piiLine = findPiiFieldLine(callExpression);
    if (piiLine !== undefined) {
      issues.push({
        severity: 'high',
        message: 'Possible PII field logged',
        filePath: relativePath,
        line: piiLine,
        snippet,
        recommendation:
          'Remove or redact personally identifiable fields before logging, or route through a logger with PII redaction.',
      });
    }
  }

  return issues;
}

/** Handler passed as the last argument to `app.get(...)` / `router.use(...)` etc. */
function collectExpressRegistrationHandlers(
  sourceFile: SourceFile,
): ReadonlyArray<FunctionLikeNode> {
  const handlers: Array<FunctionLikeNode> = [];

  for (const callExpression of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = callExpression.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) continue;
    const objectExpression = callee.getExpression();
    if (!Node.isIdentifier(objectExpression)) continue;
    if (!['app', 'router'].includes(objectExpression.getText())) continue;
    if (!expressRegistrationMethodNames.has(callee.getName())) continue;

    const lastArgument = callExpression.getArguments().at(-1);
    if (isFunctionLikeNode(lastArgument)) handlers.push(lastArgument);
  }

  return handlers;
}

// Next.js exported route handler functions (GET, POST, and the other HTTP
// method names), plus a default-exported handler whose first parameter is
// named req or request.
function collectExportedFunctionHandlers(sourceFile: SourceFile): ReadonlyArray<FunctionLikeNode> {
  const handlers: Array<FunctionLikeNode> = [];

  for (const functionDeclaration of sourceFile.getFunctions()) {
    if (
      functionDeclaration.isExported() &&
      handlerHttpMethodNames.has(functionDeclaration.getName() ?? '')
    ) {
      handlers.push(functionDeclaration);
      continue;
    }

    const firstParameterName = functionDeclaration.getParameters()[0]?.getName();
    const isRequestHandlerSignature =
      firstParameterName === 'req' || firstParameterName === 'request';
    if (functionDeclaration.isDefaultExport() && isRequestHandlerSignature) {
      handlers.push(functionDeclaration);
    }
  }

  return handlers;
}

// Exported Next.js route-handler consts assigned an arrow/function expression,
// keyed by the same HTTP method names.
function collectExportedConstHandlers(sourceFile: SourceFile): ReadonlyArray<FunctionLikeNode> {
  const handlers: Array<FunctionLikeNode> = [];

  for (const variableStatement of sourceFile.getVariableStatements()) {
    if (!variableStatement.isExported()) continue;
    for (const declaration of variableStatement.getDeclarations()) {
      if (!handlerHttpMethodNames.has(declaration.getName())) continue;
      const initializer = declaration.getInitializer();
      if (isFunctionLikeNode(initializer)) handlers.push(initializer);
    }
  }

  return handlers;
}

/** NestJS methods decorated with `@Get`/`@Post`/`@Put`/`@Delete`/`@Patch`. */
function collectNestDecoratedHandlers(sourceFile: SourceFile): ReadonlyArray<FunctionLikeNode> {
  return sourceFile
    .getDescendantsOfKind(SyntaxKind.MethodDeclaration)
    .filter((methodDeclaration) =>
      methodDeclaration
        .getDecorators()
        .some((decorator) => nestDecoratorNames.has(decorator.getName())),
    );
}

/**
 * Finds function bodies that act as HTTP request handlers, across the four
 * shapes above. Deduplicated by source position, since a handler can in
 * principle match more than one of these shapes.
 */
function collectHandlerFunctions(sourceFile: SourceFile): ReadonlyArray<FunctionLikeNode> {
  const allHandlers = [
    ...collectExpressRegistrationHandlers(sourceFile),
    ...collectExportedFunctionHandlers(sourceFile),
    ...collectExportedConstHandlers(sourceFile),
    ...collectNestDecoratedHandlers(sourceFile),
  ];

  const handlersByPosition = new Map<number, FunctionLikeNode>();
  for (const handler of allHandlers) {
    handlersByPosition.set(handler.getStart(), handler);
  }

  return [...handlersByPosition.values()];
}

/**
 * Flags handlers that log without a correlation/request ID anywhere in
 * their own body — scoped per handler (not per file), so an unrelated
 * module-level logging call elsewhere in the file can't trigger a false
 * positive, and a handler with its own ID isn't penalized by a sibling
 * handler that lacks one.
 */
function buildCorrelationIdIssuesForFile(
  sourceFile: SourceFile,
  relativePath: string,
): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];

  for (const handler of collectHandlerFunctions(sourceFile)) {
    const loggingCallsInHandler = collectLoggingCalls(handler);
    const firstLoggingCall = loggingCallsInHandler[0];
    if (firstLoggingCall === undefined) continue;
    if (correlationIdPattern.test(handler.getText())) continue;

    issues.push({
      severity: 'low',
      message: 'Server request handler logs without a correlation/request ID',
      filePath: relativePath,
      line: getNodeLine(firstLoggingCall.callExpression),
      snippet: getNodeLineText(firstLoggingCall.callExpression),
      recommendation:
        'Include a request or correlation ID (e.g. req.id, a generated correlationId) in this handler’s log statements so related log lines can be traced across a single request.',
    });
  }

  return issues;
}

function filterIssuesToChangedLines(
  issues: ReadonlyArray<AuditIssue>,
  changedRanges: ReadonlyArray<LineRange> | undefined,
): ReadonlyArray<AuditIssue> {
  if (changedRanges === undefined) return [];
  return issues.filter((issue) => {
    const line = issue.line;
    if (line === undefined) return false;
    return changedRanges.some((range) => line >= range.start && line <= range.end);
  });
}

/**
 * Diff paths are relative to the git root (the monorepo root when auditing a
 * workspace), while issue paths are relative to the project root — both are
 * normalized to absolute paths so they can be compared.
 */
async function getChangedRangesByFile(
  context: AuditContext,
): Promise<ReadonlyMap<string, ReadonlyArray<LineRange>>> {
  try {
    const diff = await context.getDiff();
    const gitRoot = context.monorepoRoot ?? context.projectRoot;
    const rangesByAbsolutePath = new Map<string, ReadonlyArray<LineRange>>();
    for (const [filePath, ranges] of extractChangedLineRangesByFile(diff)) {
      rangesByAbsolutePath.set(path.resolve(gitRoot, filePath), ranges);
    }
    return rangesByAbsolutePath;
  } catch {
    return new Map();
  }
}

export class StructuredLoggingQualityAspect implements AuditAspect {
  public readonly id = 'structured-logging-quality' as AspectId;
  public readonly name = 'Structured Logging Quality';
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const packageJson = await readPackageJson(context);
    const dependencyNames = packageJson === undefined ? [] : getAllDependencyNames(packageJson);
    const detectedLibraries = filterByDependencyPrefixes(
      structuredLoggingLibraries,
      dependencyNames,
    );
    const hasStructuredLogger = detectedLibraries.length > 0;

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);

    const changedRangesByFile = context.isPullRequestMode
      ? await getChangedRangesByFile(context)
      : undefined;

    const allIssues: Array<AuditIssue> = [];

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);
        const sourceFile = parseSourceFile(relativePath, content);
        if (!sourceFile) continue;

        try {
          const fileIssues: Array<AuditIssue> = [
            ...buildLoggingIssuesForFile(sourceFile, relativePath, hasStructuredLogger),
            ...buildCorrelationIdIssuesForFile(sourceFile, relativePath),
          ];

          if (changedRangesByFile === undefined) {
            allIssues.push(...fileIssues);
          } else {
            const changedRanges = changedRangesByFile.get(
              path.resolve(context.projectRoot, relativePath),
            );
            allIssues.push(...filterIssuesToChangedLines(fileIssues, changedRanges));
          }
        } finally {
          disposeSourceFile(sourceFile);
        }
      } catch {
        // Ignore read/parse errors
      }
    }

    const score = calculateDensityScore(allIssues, sourceFiles.length);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        allIssues.length > 0
          ? `Found ${allIssues.length.toString()} logging quality issue(s).`
          : 'No logging quality issues detected.',
      details: hasStructuredLogger
        ? `Scanned ${sourceFiles.length.toString()} files for console usage, PII in log calls, and missing correlation IDs. Structured logger detected: ${detectedLibraries.map((library) => library.name).join(', ')}.`
        : `Scanned ${sourceFiles.length.toString()} files for console usage, PII in log calls, and missing correlation IDs. No structured logging library detected in package.json.`,
      issues: allIssues,
    };
  }
}
