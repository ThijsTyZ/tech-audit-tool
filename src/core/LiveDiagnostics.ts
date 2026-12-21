import path from 'node:path';

import { FileSystemAuditContext } from './AuditContext';
import { AuditRunner } from './AuditRunner';
import { loadConfig } from './ConfigLoader';
import { detectProjectProfile } from './ProjectProfileDetector';
import { getAvailableAspects, type AspectMetadata } from '../config/aspects';
import { isFastModeEligible, isProjectWideAspect } from '../config/fastAspects';
import {
  type AspectId,
  type AuditConfig,
  type AuditResult,
  type Severity,
  type AuditIssue,
} from '../types';
import { isSeverityAtLeast } from '../utils/levelFilter';

/**
 * Aspect timeout used when the project config does not set one. Editor runs
 * happen while the developer waits, so they cut off far earlier than a full
 * audit does.
 */
const defaultLiveAspectTimeoutMs = 15_000;

/** A single finding, shaped for direct translation into an editor diagnostic. */
export interface LiveDiagnostic {
  /** Project-relative, POSIX-style path of the file the finding belongs to. */
  readonly filePath: string;
  /** 1-based line number; `1` when the aspect did not report one. */
  readonly line: number;
  readonly severity: Severity;
  readonly message: string;
  readonly aspectId: AspectId;
  readonly aspectName: string;
  readonly recommendation?: string;
}

export interface LiveDiagnosticsOptions {
  readonly projectRoot: string;
  /** Files to analyse, absolute or project-relative. */
  readonly filePaths: ReadonlyArray<string>;
  /** Drops findings below this severity. Defaults to `info` (keep everything). */
  readonly minimumSeverity?: Severity;
  /**
   * Aspects to run instead of the default fast subset. Unknown ids are ignored,
   * as are aspects the project profile marks irrelevant.
   */
  readonly aspectIds?: ReadonlyArray<string>;
  /** Overrides the per-aspect timeout for this run. */
  readonly aspectTimeoutMs?: number;
}

export interface LiveDiagnosticsResult {
  readonly diagnostics: ReadonlyArray<LiveDiagnostic>;
  /** Aspects that actually ran, in execution order. */
  readonly aspectIds: ReadonlyArray<AspectId>;
  readonly overallScore: number;
  /**
   * Aspects that threw or timed out. These never reach `diagnostics` — the
   * runner reports them without a file path — so callers must surface them
   * separately; an empty `diagnostics` list alone does not mean "clean".
   */
  readonly executionFailures: ReadonlyArray<LiveExecutionFailure>;
}

/** An aspect that failed to run, as opposed to a finding about the code. */
export interface LiveExecutionFailure {
  readonly aspectId: AspectId;
  readonly aspectName: string;
  readonly message: string;
}

/** Normalizes an absolute or relative path to a project-relative POSIX path. */
export function toProjectRelativePath(projectRoot: string, filePath: string): string {
  const absolutePath = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
  return path.relative(projectRoot, absolutePath).split(path.sep).join('/');
}

/**
 * Picks the aspects to run for a live editor pass: the fast subset by default,
 * or the caller's explicit selection, always narrowed to what the project
 * profile considers relevant and what the project config leaves enabled.
 */
export function selectLiveAspects(
  availableAspects: ReadonlyArray<AspectMetadata>,
  isRelevant: (aspect: AspectMetadata) => boolean,
  config: AuditConfig,
  requestedAspectIds?: ReadonlyArray<string>,
): ReadonlyArray<AspectMetadata> {
  const hasRequestedIds = requestedAspectIds !== undefined && requestedAspectIds.length > 0;
  const requestedSet = new Set<string>(requestedAspectIds);
  const enabledSet = new Set<string>(config.aspects?.enabled);
  const disabledSet = new Set<string>(config.aspects?.disabled);

  return availableAspects.filter((aspect) => {
    const isSelected = hasRequestedIds ? requestedSet.has(aspect.id) : isFastModeEligible(aspect);
    // Live diagnostics hand aspects the saved files only; a project-wide aspect cannot run.
    if (!isSelected || isProjectWideAspect(aspect.id)) return false;
    if (!isRelevant(aspect)) return false;
    if (enabledSet.size > 0 && !enabledSet.has(aspect.id)) return false;
    return !disabledSet.has(aspect.id);
  });
}

function buildDiagnostic(
  issue: AuditIssue,
  relativePath: string,
  aspectId: AspectId,
  aspectName: string,
): LiveDiagnostic {
  const base = {
    filePath: relativePath,
    line: issue.line !== undefined && issue.line > 0 ? issue.line : 1,
    severity: issue.severity,
    message: issue.message,
    aspectId,
    aspectName,
  };

  return issue.recommendation === undefined
    ? base
    : { ...base, recommendation: issue.recommendation };
}

/**
 * Collects the aspects that failed to run: the ones `AuditRunner` lists in `failedAspects`
 * (a timeout or a thrown error) and the ones that report a problem with their own tooling
 * as an issue without a file path. The diagnostic filter would otherwise drop both — leaving
 * the editor showing nothing at all for a run that never really happened.
 */
export function toExecutionFailures(result: AuditResult): ReadonlyArray<LiveExecutionFailure> {
  const failures: Array<LiveExecutionFailure> = [];
  for (const aspect of result.aspects) {
    for (const issue of aspect.issues) {
      if (issue.isExecutionFailure !== true) continue;
      failures.push({
        aspectId: aspect.aspectId,
        aspectName: aspect.aspectName,
        message: issue.message,
      });
    }
  }
  // An aspect that threw or timed out has no result at all; it is listed on its own.
  for (const failed of result.failedAspects ?? []) {
    failures.push({
      aspectId: failed.aspectId,
      aspectName: failed.aspectName,
      message: failed.isTimeout
        ? `Aspect execution timed out: ${failed.reason}`
        : `Aspect execution failed: ${failed.reason}`,
    });
  }
  return failures;
}

/**
 * Flattens an audit result into diagnostics for the analysed files only.
 * Project-level aspects still see the whole project, so findings that point at
 * other files (or at no file at all) are dropped — the editor can only show
 * what belongs to the files it asked about.
 */
export function toLiveDiagnostics(
  result: AuditResult,
  projectRoot: string,
  filePaths: ReadonlyArray<string>,
  minimumSeverity: Severity = 'info',
): ReadonlyArray<LiveDiagnostic> {
  const analysedPaths = new Set(
    filePaths.map((filePath) => toProjectRelativePath(projectRoot, filePath)),
  );

  const diagnostics: Array<LiveDiagnostic> = [];
  for (const aspect of result.aspects) {
    for (const issue of aspect.issues) {
      if (issue.filePath === undefined) continue;
      const relativePath = toProjectRelativePath(projectRoot, issue.filePath);
      if (!analysedPaths.has(relativePath)) continue;
      if (!isSeverityAtLeast(issue.severity, minimumSeverity)) continue;

      diagnostics.push(buildDiagnostic(issue, relativePath, aspect.aspectId, aspect.aspectName));
    }
  }

  return diagnostics;
}

/**
 * Runs the fast aspect subset over a handful of files and returns their
 * findings as editor diagnostics. This is the programmatic entry point used by
 * the VS Code extension; it never needs an AI service and never writes a report.
 */
export async function runLiveDiagnostics(
  options: LiveDiagnosticsOptions,
): Promise<LiveDiagnosticsResult> {
  const { projectRoot, filePaths } = options;
  if (filePaths.length === 0) {
    return { diagnostics: [], aspectIds: [], overallScore: 100, executionFailures: [] };
  }

  const config = await loadConfig(projectRoot);
  const projectProfile = await detectProjectProfile(projectRoot);
  const availableAspects = getAvailableAspects();

  const selectedAspects = selectLiveAspects(
    availableAspects,
    (aspect) => aspect.relevance === undefined || aspect.relevance(projectProfile),
    config,
    options.aspectIds,
  );

  if (selectedAspects.length === 0) {
    return { diagnostics: [], aspectIds: [], overallScore: 100, executionFailures: [] };
  }

  const relativeFilePaths = filePaths.map((filePath) =>
    toProjectRelativePath(projectRoot, filePath),
  );

  const liveConfig: AuditConfig = {
    ...config,
    aspectTimeoutMs:
      options.aspectTimeoutMs ?? config.aspectTimeoutMs ?? defaultLiveAspectTimeoutMs,
  };

  const context = new FileSystemAuditContext(
    projectRoot,
    [...relativeFilePaths],
    undefined,
    undefined,
    projectRoot,
    liveConfig,
  );

  const runner = new AuditRunner();
  for (const aspect of selectedAspects) {
    runner.registerAspect(aspect.create(), aspect.category, {
      isDockerRequired: aspect.isDockerRequired,
    });
  }

  const result = await runner.run(context);

  return {
    diagnostics: toLiveDiagnostics(result, projectRoot, filePaths, options.minimumSeverity),
    aspectIds: selectedAspects.map((aspect) => aspect.id),
    overallScore: result.overallScore,
    executionFailures: toExecutionFailures(result),
  };
}
