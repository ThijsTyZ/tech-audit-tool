import ignore from 'ignore';
import { execSync } from 'node:child_process';
import path from 'node:path';

import {
  type AppliedFix,
  type FixApplierIo,
  type SkippedFix,
  applyFixSuggestions,
  describeSkipReason,
} from './FixApplier';
import {
  type Confidence,
  type FixSuggestion,
  type FixSuggestionsResult,
  type RemediationConfig,
  type Severity,
} from '../types';
import { resolveConfidence } from '../utils/confidenceFilter';
import {
  type CommandRunner,
  type OpenFixPullRequestResult,
  openFixPullRequest,
} from '../utils/fixPullRequest';

/** Why a suggestion was never offered to the applier. */
export type RemediationRejectionReason =
  | 'below-min-severity'
  | 'below-min-confidence'
  | 'excluded-path'
  | 'fix-too-large'
  | 'fix-budget-reached'
  | 'file-budget-reached';

export interface RejectedFix {
  readonly suggestion: FixSuggestion;
  readonly reason: RemediationRejectionReason;
}

/** Hard limits the remediator operates within. */
export interface RemediationGuardrails {
  readonly minSeverity: Severity;
  readonly minConfidence: Confidence;
  readonly maxFixes: number;
  readonly maxFiles: number;
  readonly maxChangedLinesPerFix: number;
  /**
   * Gitignore-style deny patterns from the config. Evaluated separately from
   * {@link defaultRemediationExcludePaths}, so a negation here can never
   * unignore a built-in protected path.
   */
  readonly excludePaths: ReadonlyArray<string>;
  /**
   * Commands that must pass. `undefined` means "not configured" (the project's
   * own quality scripts are detected instead); an empty array explicitly
   * disables verification.
   */
  readonly verifyCommands?: ReadonlyArray<string>;
  readonly isVerificationEnabled: boolean;
}

export interface VerificationCommandResult {
  readonly command: string;
  readonly isSuccess: boolean;
  /** Tail of the combined output, kept short enough for a pull request body. */
  readonly output: string;
}

export interface RemediationVerification {
  readonly isSuccess: boolean;
  readonly commands: ReadonlyArray<VerificationCommandResult>;
}

export interface VerificationRunner {
  readonly run: (command: string, cwd: string) => VerificationCommandResult;
}

/**
 * What the run ended up doing:
 *
 * - `no-eligible-fixes` — every suggestion was rejected by the guardrails.
 * - `no-fixes-applied` — eligible fixes existed but none could be applied safely.
 * - `verification-failed` — fixes were applied but a verification command failed;
 *   the working tree was restored.
 * - `applied` — fixes are in the working tree; no pull request was requested.
 * - `pull-request-opened` — a branch was pushed and a pull request exists.
 * - `pull-request-failed` — fixes are committed locally, but pushing or opening
 *   the pull request failed.
 */
export type RemediationStatus =
  | 'no-eligible-fixes'
  | 'no-fixes-applied'
  | 'verification-failed'
  | 'applied'
  | 'pull-request-opened'
  | 'pull-request-failed';

/** Audit context echoed into the fix pull request so a reviewer can trace it back. */
export interface RemediationAuditContext {
  readonly projectName: string;
  readonly timestamp: string;
  readonly overallScore?: number;
  /** Pull request whose review produced these issues, when running in PR mode. */
  readonly sourcePullRequestNumber?: number;
  /** Path of the audit report the suggestions came from. */
  readonly reportPath?: string;
}

export interface RemediationResult {
  readonly status: RemediationStatus;
  readonly guardrails: RemediationGuardrails;
  readonly selected: ReadonlyArray<FixSuggestion>;
  readonly rejected: ReadonlyArray<RejectedFix>;
  readonly applied: ReadonlyArray<AppliedFix>;
  readonly skipped: ReadonlyArray<SkippedFix>;
  readonly changedFiles: ReadonlyArray<string>;
  readonly verification?: RemediationVerification;
  /** True when applied fixes were rolled back because verification failed. */
  readonly didRevert: boolean;
  readonly pullRequest?: OpenFixPullRequestResult;
  readonly warning?: string;
}

export interface RunRemediationOptions {
  readonly fixResult: FixSuggestionsResult;
  readonly projectRoot: string;
  readonly guardrails: RemediationGuardrails;
  readonly io: FixApplierIo;
  readonly shouldOpenPullRequest: boolean;
  readonly auditContext: RemediationAuditContext;
  readonly verificationRunner?: VerificationRunner;
  readonly gitRunner?: CommandRunner;
}

const severityOrder: ReadonlyArray<Severity> = ['info', 'low', 'medium', 'high', 'critical'];
const confidenceOrder: ReadonlyArray<Confidence> = ['low', 'medium', 'high'];

/**
 * Paths an automated fix must never touch, even when the AI suggests one: they
 * are generated, security-sensitive, or carry consequences no diff review can
 * undo (migrations that already ran, release workflows, lockfiles).
 */
export const defaultRemediationExcludePaths: ReadonlyArray<string> = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/coverage/**',
  '**/*.min.js',
  '**/*.lock',
  '**/package-lock.json',
  '**/yarn.lock',
  '**/pnpm-lock.yaml',
  '**/.env*',
  '**/.github/workflows/**',
  '**/migrations/**',
  '**/*.snap',
];

export const defaultRemediationGuardrails: RemediationGuardrails = {
  minSeverity: 'medium',
  minConfidence: 'medium',
  maxFixes: 20,
  maxFiles: 10,
  maxChangedLinesPerFix: 40,
  excludePaths: [],
  isVerificationEnabled: true,
};

/** Overrides coming from CLI flags; each one wins over the config file. */
export interface RemediationGuardrailOverrides {
  readonly minSeverity?: Severity;
  readonly minConfidence?: Confidence;
  readonly maxFixes?: number;
  readonly maxFiles?: number;
  readonly maxChangedLinesPerFix?: number;
  readonly verifyCommands?: ReadonlyArray<string>;
  readonly isVerificationEnabled?: boolean;
}

function severityRank(severity: Severity): number {
  return severityOrder.indexOf(severity);
}

function confidenceRank(confidence: Confidence): number {
  return confidenceOrder.indexOf(confidence);
}

/**
 * Merges the built-in guardrails with the `remediation` config section and any
 * CLI overrides. Configured `excludePaths` are kept separate from the built-in
 * deny list and matched on their own, so a project can only ever add to the
 * protected set — a negated pattern cannot unignore a built-in path.
 */
export function resolveRemediationGuardrails(
  config?: RemediationConfig,
  overrides?: RemediationGuardrailOverrides,
): RemediationGuardrails {
  const verifyCommands = overrides?.verifyCommands ?? config?.verifyCommands;

  return {
    minSeverity:
      overrides?.minSeverity ?? config?.minSeverity ?? defaultRemediationGuardrails.minSeverity,
    minConfidence:
      overrides?.minConfidence ??
      config?.minConfidence ??
      defaultRemediationGuardrails.minConfidence,
    maxFixes: overrides?.maxFixes ?? config?.maxFixes ?? defaultRemediationGuardrails.maxFixes,
    maxFiles: overrides?.maxFiles ?? config?.maxFiles ?? defaultRemediationGuardrails.maxFiles,
    maxChangedLinesPerFix:
      overrides?.maxChangedLinesPerFix ??
      config?.maxChangedLinesPerFix ??
      defaultRemediationGuardrails.maxChangedLinesPerFix,
    excludePaths: config?.excludePaths ?? [],
    ...(verifyCommands === undefined ? {} : { verifyCommands }),
    isVerificationEnabled:
      overrides?.isVerificationEnabled ??
      config?.isVerificationEnabled ??
      defaultRemediationGuardrails.isVerificationEnabled,
  };
}

/**
 * Picks the verification commands for a run: an explicitly configured list wins
 * (including an empty one, which disables verification), otherwise the quality
 * scripts the project actually defines are used, in the order that fails fastest
 * (lint → type-check → tests).
 */
export function resolveVerificationCommands(
  guardrails: RemediationGuardrails,
  packageScripts: Readonly<Record<string, string>>,
): ReadonlyArray<string> {
  if (!guardrails.isVerificationEnabled) {
    return [];
  }
  if (guardrails.verifyCommands !== undefined) {
    return guardrails.verifyCommands;
  }

  const candidateScripts: ReadonlyArray<string> = ['lint', 'type-check', 'typecheck', 'test'];
  const commands: Array<string> = [];
  for (const script of candidateScripts) {
    if (typeof packageScripts[script] === 'string') {
      commands.push(`npm run ${script}`);
    }
  }
  return commands;
}

/**
 * Normalizes a suggestion's file path and confirms it stays inside the project.
 *
 * The path is resolved first, so `..` segments anywhere in it (`src/../../x.ts`)
 * are collapsed before the containment check — comparing the raw string would
 * let such a path through and the applier would then write outside the project
 * root. Returns the project-relative POSIX path, or `undefined` when the path
 * escapes the project.
 */
function resolveInsideProject(filePath: string, projectRoot: string): string | undefined {
  const absolutePath = path.resolve(projectRoot, filePath);
  const relativePath = path.relative(projectRoot, absolutePath);

  if (relativePath.length === 0 || relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    return undefined;
  }

  return relativePath.replaceAll('\\', '/');
}

function countCodeLines(code: string): number {
  return code.split('\n').filter((line) => line.trim().length > 0).length;
}

export interface SuggestionSelection {
  readonly selected: ReadonlyArray<FixSuggestion>;
  readonly rejected: ReadonlyArray<RejectedFix>;
}

/**
 * Applies the guardrails to the AI's suggestions before anything touches disk.
 *
 * Suggestions are considered highest-severity-first so the budgets are spent on
 * the findings that matter most, and every rejection is reported with a reason
 * so the human reviewer can still act on it from the `*-fixes.md` report.
 */
export function selectRemediableSuggestions(
  suggestions: ReadonlyArray<FixSuggestion>,
  guardrails: RemediationGuardrails,
  projectRoot: string,
): SuggestionSelection {
  const builtInMatcher = ignore().add([...defaultRemediationExcludePaths]);
  const configuredMatcher = ignore().add([...guardrails.excludePaths]);
  const minSeverityRank = severityRank(guardrails.minSeverity);
  const minConfidenceRank = confidenceRank(guardrails.minConfidence);

  const ordered = suggestions.toSorted(
    (a, b) => severityRank(b.issue.severity) - severityRank(a.issue.severity),
  );

  const selected: Array<FixSuggestion> = [];
  const rejected: Array<RejectedFix> = [];
  const selectedFiles = new Set<string>();

  for (const suggestion of ordered) {
    if (severityRank(suggestion.issue.severity) < minSeverityRank) {
      rejected.push({ suggestion, reason: 'below-min-severity' });
      continue;
    }

    if (confidenceRank(resolveConfidence(suggestion.issue.confidence)) < minConfidenceRank) {
      rejected.push({ suggestion, reason: 'below-min-confidence' });
      continue;
    }

    const relativePath = resolveInsideProject(suggestion.filePath, projectRoot);
    if (relativePath === undefined) {
      rejected.push({ suggestion, reason: 'excluded-path' });
      continue;
    }
    // Both matchers must pass: a configured pattern can add to the built-in deny
    // list, but a negation in it can never unignore a built-in protected path.
    if (builtInMatcher.ignores(relativePath) || configuredMatcher.ignores(relativePath)) {
      rejected.push({ suggestion, reason: 'excluded-path' });
      continue;
    }

    const changedLines = Math.max(
      countCodeLines(suggestion.originalCode),
      countCodeLines(suggestion.suggestedCode),
    );
    if (changedLines > guardrails.maxChangedLinesPerFix) {
      rejected.push({ suggestion, reason: 'fix-too-large' });
      continue;
    }

    if (selected.length >= guardrails.maxFixes) {
      rejected.push({ suggestion, reason: 'fix-budget-reached' });
      continue;
    }

    if (!selectedFiles.has(suggestion.filePath) && selectedFiles.size >= guardrails.maxFiles) {
      rejected.push({ suggestion, reason: 'file-budget-reached' });
      continue;
    }

    selected.push(suggestion);
    selectedFiles.add(suggestion.filePath);
  }

  return { selected, rejected };
}

const rejectionDescriptions: Readonly<Record<RemediationRejectionReason, string>> = {
  'below-min-severity': 'issue severity is below the remediation threshold',
  'below-min-confidence': 'issue confidence is below the remediation threshold',
  'excluded-path': 'the file is on the remediation deny list',
  'fix-too-large': 'the change exceeds the per-fix line budget',
  'fix-budget-reached': 'the run had already reached its fix budget',
  'file-budget-reached': 'the run had already reached its file budget',
};

export function describeRejectionReason(reason: RemediationRejectionReason): string {
  return rejectionDescriptions[reason];
}

const maxVerificationOutputCharacters = 2000;

function describeCommandError(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const { stdout, stderr } = error as { stdout?: unknown; stderr?: unknown };
    const parts = [stdout, stderr]
      .filter((part): part is string | Buffer => typeof part === 'string' || Buffer.isBuffer(part))
      .map((part) => part.toString());
    if (parts.length > 0) {
      return parts.join('\n').trim();
    }
  }
  return String(error);
}

function truncateOutput(output: string): string {
  const trimmed = output.trim();
  if (trimmed.length <= maxVerificationOutputCharacters) {
    return trimmed;
  }
  return `…${trimmed.slice(-maxVerificationOutputCharacters)}`;
}

function createDefaultVerificationRunner(): VerificationRunner {
  return {
    run: (command, cwd): VerificationCommandResult => {
      try {
        // The command comes from the project's own `remediation.verifyCommands` config or the
        // `--fix-verify` flag — never from the audited code.
        // eslint-disable-next-line sonarjs/os-command -- Operator-supplied verification command.
        const output = execSync(command, {
          cwd,
          encoding: 'utf8',
          stdio: 'pipe',
          maxBuffer: 50 * 1024 * 1024,
        });
        return { command, isSuccess: true, output: truncateOutput(output) };
      } catch (error) {
        return { command, isSuccess: false, output: truncateOutput(describeCommandError(error)) };
      }
    },
  };
}

/**
 * Runs the verification commands in order and stops at the first failure — a
 * later command cannot make an earlier failure acceptable, and stopping keeps
 * the feedback loop short.
 */
export function runVerification(
  commands: ReadonlyArray<string>,
  projectRoot: string,
  runner: VerificationRunner,
): RemediationVerification {
  const results: Array<VerificationCommandResult> = [];

  for (const command of commands) {
    const result = runner.run(command, projectRoot);
    results.push(result);
    if (!result.isSuccess) {
      return { isSuccess: false, commands: results };
    }
  }

  return { isSuccess: true, commands: results };
}

function buildPullRequestTitle(applied: ReadonlyArray<AppliedFix>): string {
  const fixCount = applied.length;
  const fileCount = new Set(applied.map((fix) => fix.filePath)).size;
  return `fix: apply ${fixCount.toString()} tech-audit auto-fix(es) across ${fileCount.toString()} file(s)`;
}

function formatGuardrailSummary(guardrails: RemediationGuardrails): ReadonlyArray<string> {
  return [
    `- Minimum severity: \`${guardrails.minSeverity}\``,
    `- Minimum confidence: \`${guardrails.minConfidence}\``,
    `- Budgets: ${guardrails.maxFixes.toString()} fix(es), ${guardrails.maxFiles.toString()} file(s), ` +
      `${guardrails.maxChangedLinesPerFix.toString()} line(s) per fix`,
  ];
}

/**
 * Renders the pull request body: what was changed and why, how it was verified,
 * which guardrails were in force, and what was deliberately left alone. The body
 * is the reviewer's whole context, so it links back to the audit run and — in PR
 * mode — to the pull request whose review produced the issues.
 */
export function buildRemediationPullRequestBody(options: {
  readonly applied: ReadonlyArray<AppliedFix>;
  readonly skipped: ReadonlyArray<SkippedFix>;
  readonly rejected: ReadonlyArray<RejectedFix>;
  readonly guardrails: RemediationGuardrails;
  readonly verification?: RemediationVerification;
  readonly auditContext: RemediationAuditContext;
}): string {
  const { applied, skipped, rejected, guardrails, verification, auditContext } = options;

  const lines: Array<string> = [
    '## Automated remediation',
    '',
    'These changes were generated by `tech-audit --fix-pr` from issues found in a code audit, ' +
      'applied under fixed guardrails and verified before this pull request was opened. ' +
      '**A human must review every change before merging.**',
    '',
    '### Audit',
    '',
    `- Project: \`${auditContext.projectName}\``,
    `- Audit run: ${auditContext.timestamp}`,
  ];

  if (auditContext.overallScore !== undefined) {
    lines.push(`- Overall score: ${auditContext.overallScore.toString()}/100`);
  }
  if (auditContext.reportPath !== undefined) {
    lines.push(`- Report: \`${auditContext.reportPath}\``);
  }
  if (auditContext.sourcePullRequestNumber !== undefined) {
    lines.push(
      `- Addresses issues reported on #${auditContext.sourcePullRequestNumber.toString()}`,
    );
  }

  lines.push('', '### Applied fixes', '');
  for (const { filePath, suggestion } of applied) {
    const location =
      suggestion.issue.line === undefined
        ? `\`${filePath}\``
        : `\`${filePath}:${suggestion.issue.line.toString()}\``;
    lines.push(
      `- **${suggestion.issue.severity}** · ${location} — ${suggestion.issue.message}`,
      `  - ${suggestion.explanation}`,
    );
  }

  lines.push('', '### Verification', '');
  if (verification === undefined || verification.commands.length === 0) {
    lines.push(
      '> ⚠️ No verification commands ran for this pull request. Check the changes extra carefully.',
    );
  } else {
    for (const command of verification.commands) {
      lines.push(`- ${command.isSuccess ? '✅' : '❌'} \`${command.command}\``);
    }
  }

  lines.push('', '### Guardrails', '', ...formatGuardrailSummary(guardrails));

  if (rejected.length > 0 || skipped.length > 0) {
    lines.push(
      '',
      '### Not applied',
      '',
      'These suggestions were left for a human; see the audit report for details.',
      '',
    );
    for (const { suggestion, reason } of rejected) {
      lines.push(
        `- \`${suggestion.filePath}\` — ${suggestion.issue.message} (${describeRejectionReason(reason)})`,
      );
    }
    for (const { filePath, suggestion, reason } of skipped) {
      lines.push(`- \`${filePath}\` — ${suggestion.issue.message} (${describeSkipReason(reason)})`);
    }
  }

  return lines.join('\n');
}

async function revertFiles(
  originalContents: ReadonlyMap<string, string>,
  changedFiles: ReadonlyArray<string>,
  io: FixApplierIo,
): Promise<void> {
  for (const filePath of changedFiles) {
    const original = originalContents.get(filePath);
    if (original !== undefined) {
      await io.writeFile(filePath, original);
    }
  }
}

/**
 * Runs the full detect → fix → verify → pull request loop for the fixes an AI
 * suggested for an audit result.
 *
 * The guardrails decide which suggestions are eligible; `FixApplier` decides
 * which of those can be applied unambiguously; the verification commands decide
 * whether the result is allowed to become a pull request. A failing verification
 * restores every touched file from the snapshot taken before applying, so a bad
 * suggestion never leaves the working tree dirty.
 *
 * `guardrails.verifyCommands` is expected to be already resolved (see
 * {@link resolveVerificationCommands}); `undefined` and an empty list both mean
 * nothing is verified here.
 */
export async function runRemediation(options: RunRemediationOptions): Promise<RemediationResult> {
  const { fixResult, projectRoot, guardrails, io, shouldOpenPullRequest, auditContext } = options;

  const { selected, rejected } = selectRemediableSuggestions(
    fixResult.suggestions,
    guardrails,
    projectRoot,
  );

  if (selected.length === 0) {
    return {
      status: 'no-eligible-fixes',
      guardrails,
      selected,
      rejected,
      applied: [],
      skipped: [],
      changedFiles: [],
      didRevert: false,
    };
  }

  const originalContents = new Map<string, string>();
  for (const suggestion of selected) {
    if (originalContents.has(suggestion.filePath)) {
      continue;
    }
    try {
      originalContents.set(suggestion.filePath, await io.readFile(suggestion.filePath));
    } catch {
      // Unreadable files are reported by the applier as `file-not-found`.
    }
  }

  const application = await applyFixSuggestions({ ...fixResult, suggestions: selected }, io);

  if (application.changedFiles.length === 0) {
    return {
      status: 'no-fixes-applied',
      guardrails,
      selected,
      rejected,
      applied: application.applied,
      skipped: application.skipped,
      changedFiles: [],
      didRevert: false,
    };
  }

  const verifyCommands = guardrails.verifyCommands ?? [];
  let verification: RemediationVerification | undefined;
  if (guardrails.isVerificationEnabled && verifyCommands.length > 0) {
    verification = runVerification(
      verifyCommands,
      projectRoot,
      options.verificationRunner ?? createDefaultVerificationRunner(),
    );

    if (!verification.isSuccess) {
      await revertFiles(originalContents, application.changedFiles, io);
      const failedCommand = verification.commands.find((command) => !command.isSuccess);
      return {
        status: 'verification-failed',
        guardrails,
        selected,
        rejected,
        applied: application.applied,
        skipped: application.skipped,
        changedFiles: application.changedFiles,
        verification,
        didRevert: true,
        warning:
          `Verification failed (\`${failedCommand?.command ?? 'unknown command'}\`); ` +
          'the applied fixes were rolled back and no pull request was opened.',
      };
    }
  }

  if (!shouldOpenPullRequest) {
    return {
      status: 'applied',
      guardrails,
      selected,
      rejected,
      applied: application.applied,
      skipped: application.skipped,
      changedFiles: application.changedFiles,
      ...(verification === undefined ? {} : { verification }),
      didRevert: false,
    };
  }

  const body = buildRemediationPullRequestBody({
    applied: application.applied,
    skipped: application.skipped,
    rejected,
    guardrails,
    ...(verification === undefined ? {} : { verification }),
    auditContext,
  });

  try {
    const pullRequest = openFixPullRequest({
      cwd: projectRoot,
      changedFiles: application.changedFiles,
      title: buildPullRequestTitle(application.applied),
      body,
      ...(options.gitRunner === undefined ? {} : { runner: options.gitRunner }),
    });

    return {
      status:
        pullRequest.pullRequestUrl === undefined ? 'pull-request-failed' : 'pull-request-opened',
      guardrails,
      selected,
      rejected,
      applied: application.applied,
      skipped: application.skipped,
      changedFiles: application.changedFiles,
      ...(verification === undefined ? {} : { verification }),
      didRevert: false,
      pullRequest,
      ...(pullRequest.warning === undefined ? {} : { warning: pullRequest.warning }),
    };
  } catch (error) {
    return {
      status: 'pull-request-failed',
      guardrails,
      selected,
      rejected,
      applied: application.applied,
      skipped: application.skipped,
      changedFiles: application.changedFiles,
      ...(verification === undefined ? {} : { verification }),
      didRevert: false,
      warning: `Failed to open a fix pull request: ${String(error)}. The fixes are in the working tree.`,
    };
  }
}

export const remediationOrchestrator = {
  runRemediation,
  resolveRemediationGuardrails,
  resolveVerificationCommands,
  selectRemediableSuggestions,
  buildRemediationPullRequestBody,
  describeRejectionReason,
  runVerification,
};
