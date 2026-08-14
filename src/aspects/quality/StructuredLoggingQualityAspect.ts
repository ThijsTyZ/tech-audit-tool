import path from 'node:path';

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

// Debug-level console calls that should never survive into production
// regardless of whether a structured logger is available.
const debugLevelConsolePattern = /console\.(log|info|debug|trace)\s*\(/;
// All console calls, including warn/error, used to flag console usage that
// bypasses an already-adopted structured logger.
const consoleCallPattern = /console\.(log|info|debug|warn|error|trace)\s*\(/;
const loggerCallPattern = /\b(?:logger|log)\.(?:log|info|debug|warn|error|trace|fatal)\s*\(/i;

const piiKeywordPattern =
  /\b(?:email|password|ssn|creditCard|credit_card|cardNumber|card_number|phone|phoneNumber|phone_number|socialSecurity|social_security|dateOfBirth|date_of_birth|apiKey|api_key|accessToken|access_token|authorization|secret)\b/i;

const cliPathSegmentPattern = /(?:^|\/)(?:bin|cli|scripts)\//i;

// Split into separate, simpler patterns (rather than one large alternation)
// to keep each regex's complexity within lint limits.
const serverHandlerPatterns: ReadonlyArray<RegExp> = [
  /\b(?:app|router)\.(?:get|post|put|delete|patch|use)\s*\(/,
  /@(?:Get|Post|Put|Delete|Patch)\s*\(/,
  /export\s+(?:async\s+)?function\s+(?:GET|POST|PUT|DELETE|PATCH)\s*\(/,
  /export\s+default\s+(?:async\s+)?function[\s\w]*\(\s*(?:req|request)\b/,
];
const correlationIdPattern =
  /\b(?:requestId|request_id|correlationId|correlation_id|traceId|trace_id|x-request-id)\b/i;
const anyLoggingCallPattern = new RegExp(
  `${consoleCallPattern.source}|${loggerCallPattern.source}`,
  'i',
);

function isCliContextFile(relativePath: string, content: string): boolean {
  return cliPathSegmentPattern.test(relativePath) || content.startsWith('#!');
}

function scanLinesForLoggingIssues(
  content: string,
  relativePath: string,
  hasStructuredLogger: boolean,
): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  const isCliFile = isCliContextFile(relativePath, content);
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }

    const lineNumber = index + 1;
    const consoleMatch = consoleCallPattern.exec(trimmed);

    if (consoleMatch && !isCliFile) {
      const method = consoleMatch[1] ?? 'log';
      if (debugLevelConsolePattern.test(trimmed)) {
        issues.push({
          severity: 'medium',
          message: `console.${method} left in production code`,
          filePath: relativePath,
          line: lineNumber,
          snippet: trimmed.slice(0, 120),
          recommendation: hasStructuredLogger
            ? "Route this through the project's structured logger instead of console, so log level, timestamps, and metadata stay consistent."
            : 'Remove debug-only console output from production code paths, or gate it behind a debug flag / structured logger.',
        });
      } else if (hasStructuredLogger) {
        issues.push({
          severity: 'low',
          message: `console.${method} used despite a structured logger being available`,
          filePath: relativePath,
          line: lineNumber,
          snippet: trimmed.slice(0, 120),
          recommendation:
            "Use the project's structured logger instead of console so this log entry carries the same structure, level, and metadata as the rest of the application's logs.",
        });
      }
    }

    const isLoggingCall = Boolean(consoleMatch) || loggerCallPattern.test(trimmed);
    if (isLoggingCall && piiKeywordPattern.test(trimmed)) {
      issues.push({
        severity: 'high',
        message: 'Possible PII field logged',
        filePath: relativePath,
        line: lineNumber,
        snippet: trimmed.slice(0, 120),
        recommendation:
          'Remove or redact personally identifiable fields before logging, or route through a logger with PII redaction.',
      });
    }
  }

  return issues;
}

function checkMissingCorrelationId(content: string, relativePath: string): AuditIssue | undefined {
  if (!serverHandlerPatterns.some((pattern) => pattern.test(content))) return undefined;
  if (!anyLoggingCallPattern.test(content)) return undefined;
  if (correlationIdPattern.test(content)) return undefined;

  return {
    severity: 'low',
    message: 'Server request handler logs without a correlation/request ID',
    filePath: relativePath,
    recommendation:
      'Include a request or correlation ID (e.g. req.id, a generated correlationId) in server log statements so related log lines can be traced across a single request.',
  };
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
        const fileIssues: Array<AuditIssue> = [
          ...scanLinesForLoggingIssues(content, relativePath, hasStructuredLogger),
        ];

        if (!context.isPullRequestMode) {
          const correlationIssue = checkMissingCorrelationId(content, relativePath);
          if (correlationIssue !== undefined) {
            fileIssues.push(correlationIssue);
          }
        }

        if (changedRangesByFile === undefined) {
          allIssues.push(...fileIssues);
        } else {
          const changedRanges = changedRangesByFile.get(
            path.resolve(context.projectRoot, relativePath),
          );
          allIssues.push(...filterIssuesToChangedLines(fileIssues, changedRanges));
        }
      } catch {
        // Ignore read errors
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
