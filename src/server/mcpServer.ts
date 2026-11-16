import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

import { runAudit, type RunAuditOptions } from '../api/runAudit';
import { buildCodebaseIndex, type CodebaseIndex } from '../core/CodebaseIndex';
import { answerCodebaseQuestion, createCodebaseQueryContext } from '../core/CodebaseQuery';
import { generateFixSuggestionsForIssues } from '../core/FixSuggester';
import { type AiService } from '../services/AiService';
import { type AspectId, type AuditIssue, type AuditResult, type Severity } from '../types';
import { computeIssueFingerprint } from '../utils/issueFingerprint';
import { toolVersion } from '../version';

const severities = ['critical', 'high', 'medium', 'low', 'info'] as const;
const defaultIssueLimit = 50;
const explainContextLines = 5;

export interface McpServerOptions {
  /** Project audited when a tool call does not pass `projectPath`. */
  readonly defaultProjectPath: string;
  /** Enables `query_codebase`, `suggest_fix` and the AI-assisted aspects. */
  readonly aiService?: AiService;
  /** Audit entry point; replaceable in tests. Defaults to {@link runAudit}. */
  readonly audit?: (options: RunAuditOptions) => Promise<AuditResult>;
}

/** An audit issue with the stable id agents use to refer to it in later tool calls. */
interface IdentifiedIssue {
  readonly id: string;
  readonly aspectId: AspectId;
  readonly aspectName: string;
  readonly issue: AuditIssue;
}

interface ProjectState {
  readonly result: AuditResult;
  readonly issues: ReadonlyArray<IdentifiedIssue>;
}

function textResult(value: unknown): CallToolResult {
  return {
    content: [
      {
        type: 'text',
        text: typeof value === 'string' ? value : JSON.stringify(value, undefined, 2),
      },
    ],
  };
}

function errorResult(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true };
}

/**
 * Ids are the baseline fingerprint plus an occurrence suffix (`-2`, `-3`, …) for repeats: the
 * fingerprint ignores line numbers, so identical issues in one file would otherwise collide.
 */
function identifyIssues(result: AuditResult): ReadonlyArray<IdentifiedIssue> {
  const occurrences = new Map<string, number>();
  return result.aspects.flatMap((aspect) =>
    aspect.issues.map((issue) => {
      const fingerprint = computeIssueFingerprint(aspect.aspectId, issue);
      const occurrence = (occurrences.get(fingerprint) ?? 0) + 1;
      occurrences.set(fingerprint, occurrence);
      return {
        id: occurrence === 1 ? fingerprint : `${fingerprint}-${occurrence.toString()}`,
        aspectId: aspect.aspectId,
        aspectName: aspect.aspectName,
        issue,
      };
    }),
  );
}

const issuesHint =
  'Use list_issues to inspect issues and explain_issue / suggest_fix with an issue id.';
const incompleteHint =
  'The audit is incomplete: the aspects in failedAspects threw or timed out, so they are not part of the score or the issues.';

function summarizeIssue(identified: IdentifiedIssue): Record<string, unknown> {
  const { issue } = identified;
  return {
    id: identified.id,
    aspectId: identified.aspectId,
    severity: issue.severity,
    message: issue.message,
    ...(issue.filePath === undefined ? {} : { filePath: issue.filePath }),
    ...(issue.line === undefined ? {} : { line: issue.line }),
  };
}

/**
 * Failed aspects are not part of `aspects` or the score, so the summary names them and flags
 * the run as incomplete: a clean score next to a check that never ran must not read as clean.
 */
function summarizeAudit(state: ProjectState): Record<string, unknown> {
  const failedAspects = state.result.failedAspects ?? [];
  const isIncomplete = failedAspects.length > 0;
  const severityCounts = Object.fromEntries(
    severities.map((severity) => [
      severity,
      state.issues.filter((identified) => identified.issue.severity === severity).length,
    ]),
  );
  return {
    projectName: state.result.projectName,
    overallScore: state.result.overallScore,
    isPullRequestMode: state.result.isPullRequestMode,
    issueCount: state.issues.length,
    severityCounts,
    aspects: state.result.aspects.map((aspect) => ({
      aspectId: aspect.aspectId,
      score: aspect.score,
      issueCount: aspect.issues.length,
      summary: aspect.summary,
    })),
    isIncomplete,
    ...(isIncomplete
      ? {
          failedAspects: failedAspects.map((aspect) => ({
            aspectId: aspect.aspectId,
            aspectName: aspect.aspectName,
            reason: aspect.reason,
            isTimeout: aspect.isTimeout,
          })),
        }
      : {}),
    hint: isIncomplete ? `${incompleteHint} ${issuesHint}` : issuesHint,
  };
}

function isWithinProject(projectPath: string, filePath: string): boolean {
  const relativePath = path.relative(projectPath, path.resolve(projectPath, filePath));
  return relativePath !== '' && !relativePath.startsWith('..') && !path.isAbsolute(relativePath);
}

async function readCodeAround(
  projectPath: string,
  filePath: string,
  line: number,
): Promise<string | undefined> {
  if (!isWithinProject(projectPath, filePath)) {
    return undefined;
  }
  try {
    const content = await fs.readFile(path.resolve(projectPath, filePath), 'utf8');
    const lines = content.split('\n');
    const start = Math.max(1, line - explainContextLines);
    const end = Math.min(lines.length, line + explainContextLines);
    return lines
      .slice(start - 1, end)
      .map((text, offset) => `${(start + offset).toString().padStart(5)} | ${text}`)
      .join('\n');
  } catch {
    return undefined;
  }
}

/**
 * Creates an MCP server that lets AI coding agents run audits, inspect and explain issues,
 * ask questions about the codebase and request fixes. Audit results are kept in memory per
 * project, so `list_issues`, `explain_issue` and `suggest_fix` work on the latest `run_audit`.
 * The codebase index behind `query_codebase` is cached until the next `run_audit` of the
 * project or a query with `shouldRefreshIndex`.
 */
export function createMcpServer(options: McpServerOptions): McpServer {
  const audit = options.audit ?? runAudit;
  const { aiService } = options;
  const projectStates = new Map<string, ProjectState>();
  const codebaseIndexes = new Map<string, Promise<CodebaseIndex>>();

  const resolveProjectPath = (projectPath: string | undefined): string =>
    path.resolve(options.defaultProjectPath, projectPath ?? '.');

  const findIssue = (
    projectPath: string,
    issueId: string,
  ): { readonly issue?: IdentifiedIssue; readonly error?: string } => {
    const state = projectStates.get(projectPath);
    if (state === undefined) {
      return { error: `No audit has run for ${projectPath} yet. Call run_audit first.` };
    }
    const issue = state.issues.find((identified) => identified.id === issueId);
    return issue === undefined
      ? { error: `Unknown issue id "${issueId}". Call list_issues for valid ids.` }
      : { issue };
  };

  const server = new McpServer({ name: 'tech-audit', version: toolVersion });

  server.registerTool(
    'run_audit',
    {
      description:
        'Audit a project (or only the changes of a pull request) and return its scores and issue counts.',
      inputSchema: {
        projectPath: z
          .string()
          .optional()
          .describe('Project directory; defaults to the server cwd'),
        aspectIds: z
          .array(z.string())
          .optional()
          .describe('Aspect ids to run; defaults to every applicable non-Docker aspect'),
        pullRequestBase: z
          .string()
          .optional()
          .describe('Base branch: audit only the changes against it'),
        pullRequestHead: z.string().optional().describe('Head ref of the PR audit (default HEAD)'),
        shouldUseCache: z
          .boolean()
          .optional()
          .describe('Reuse the result cache for fast repeated audits (default true)'),
      },
    },
    async (input): Promise<CallToolResult> => {
      const projectPath = resolveProjectPath(input.projectPath);
      try {
        const result = await audit({
          projectPath,
          shouldUseCache: input.shouldUseCache ?? true,
          ...(input.aspectIds === undefined ? {} : { aspectIds: input.aspectIds }),
          ...(aiService === undefined ? {} : { aiService }),
          ...(input.pullRequestBase === undefined
            ? {}
            : { pullRequestBase: input.pullRequestBase }),
          ...(input.pullRequestHead === undefined
            ? {}
            : { pullRequestHead: input.pullRequestHead }),
        });
        const state: ProjectState = { result, issues: identifyIssues(result) };
        projectStates.set(projectPath, state);
        // The code may have changed since the index was built; rebuild it on the next query.
        codebaseIndexes.delete(projectPath);
        return textResult(summarizeAudit(state));
      } catch (error: unknown) {
        return errorResult(
          `Audit failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  );

  server.registerTool(
    'list_issues',
    {
      description:
        'List issues of the latest audit, most severe first, optionally filtered by severity, aspect or file.',
      inputSchema: {
        projectPath: z.string().optional(),
        severity: z.enum(severities).optional().describe('Minimum severity to include'),
        aspectId: z.string().optional(),
        filePath: z.string().optional().describe('Only issues in this file (project-relative)'),
        limit: z.number().int().positive().optional().describe('Maximum issues (default 50)'),
      },
    },
    (input): CallToolResult => {
      const projectPath = resolveProjectPath(input.projectPath);
      const state = projectStates.get(projectPath);
      if (state === undefined) {
        return errorResult(`No audit has run for ${projectPath} yet. Call run_audit first.`);
      }
      const rank = (severity: Severity): number => severities.indexOf(severity);
      const maxRank = input.severity === undefined ? severities.length : rank(input.severity);
      const matching = state.issues
        .filter(
          (identified) =>
            rank(identified.issue.severity) <= maxRank &&
            (input.aspectId === undefined || identified.aspectId === input.aspectId) &&
            (input.filePath === undefined ||
              (identified.issue.filePath !== undefined &&
                path.resolve(projectPath, identified.issue.filePath) ===
                  path.resolve(projectPath, input.filePath))),
        )
        .toSorted((left, right) => rank(left.issue.severity) - rank(right.issue.severity));
      const limit = input.limit ?? defaultIssueLimit;
      return textResult({
        total: matching.length,
        issues: matching.slice(0, limit).map((identified) => summarizeIssue(identified)),
      });
    },
  );

  server.registerTool(
    'explain_issue',
    {
      description:
        'Explain one issue: details, recommendation, the aspect that raised it and the code around it.',
      inputSchema: { issueId: z.string(), projectPath: z.string().optional() },
    },
    async (input): Promise<CallToolResult> => {
      const projectPath = resolveProjectPath(input.projectPath);
      const { issue: identified, error } = findIssue(projectPath, input.issueId);
      if (identified === undefined) {
        return errorResult(error ?? 'Issue not found.');
      }
      const { issue } = identified;
      const code =
        issue.filePath === undefined || issue.line === undefined
          ? undefined
          : await readCodeAround(projectPath, issue.filePath, issue.line);
      return textResult({
        ...summarizeIssue(identified),
        aspectName: identified.aspectName,
        ...(issue.confidence === undefined ? {} : { confidence: issue.confidence }),
        ...(issue.details === undefined ? {} : { details: issue.details }),
        ...(issue.recommendation === undefined ? {} : { recommendation: issue.recommendation }),
        ...(code === undefined ? {} : { code }),
      });
    },
  );

  server.registerTool(
    'query_codebase',
    {
      description:
        'Answer a natural-language question about the codebase from its project graph and source (needs AI).',
      inputSchema: {
        question: z.string().min(1),
        projectPath: z.string().optional(),
        shouldRefreshIndex: z
          .boolean()
          .optional()
          .describe('Rebuild the codebase index first, e.g. after editing files (default false)'),
      },
    },
    async (input): Promise<CallToolResult> => {
      if (aiService === undefined) {
        return errorResult('query_codebase needs an AI provider; configure an API key.');
      }
      const projectPath = resolveProjectPath(input.projectPath);
      const context = await createCodebaseQueryContext(projectPath);
      let indexPromise =
        input.shouldRefreshIndex === true ? undefined : codebaseIndexes.get(projectPath);
      if (indexPromise === undefined) {
        indexPromise = buildCodebaseIndex(context);
        codebaseIndexes.set(projectPath, indexPromise);
      }
      let index: CodebaseIndex;
      try {
        index = await indexPromise;
      } catch (error: unknown) {
        // Never cache a failed build.
        codebaseIndexes.delete(projectPath);
        throw error;
      }
      const answer = await answerCodebaseQuestion(input.question, index, aiService, (file) =>
        context.readFile(file),
      );
      return textResult(answer);
    },
  );

  server.registerTool(
    'suggest_fix',
    {
      description: 'Suggest a concrete code fix for one issue of the latest audit (needs AI).',
      inputSchema: { issueId: z.string(), projectPath: z.string().optional() },
    },
    async (input): Promise<CallToolResult> => {
      if (aiService === undefined) {
        return errorResult('suggest_fix needs an AI provider; configure an API key.');
      }
      const projectPath = resolveProjectPath(input.projectPath);
      const { issue: identified, error } = findIssue(projectPath, input.issueId);
      if (identified === undefined) {
        return errorResult(error ?? 'Issue not found.');
      }
      if (identified.issue.filePath === undefined) {
        return errorResult('This issue is not tied to a file, so no code fix can be suggested.');
      }
      const state = projectStates.get(projectPath);
      const suggestions = await generateFixSuggestionsForIssues(
        [identified.issue],
        aiService,
        (file) => fs.readFile(path.resolve(projectPath, file), 'utf8'),
        projectPath,
        state?.result.projectName ?? path.basename(projectPath),
      );
      return suggestions.suggestions.length === 0
        ? errorResult('No fix suggestion could be generated for this issue.')
        : textResult(suggestions.suggestions);
    },
  );

  return server;
}
