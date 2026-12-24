import { type AiService } from '../services/AiService';

export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';

/**
 * How confident an aspect is that a reported issue is a true positive. Used by
 * the PR gatekeeper to fail only on high-confidence findings while still
 * surfacing shakier ones as informational. Issues without an explicit value are
 * treated as `medium` so existing aspects keep their current behaviour.
 */
export type Confidence = 'low' | 'medium' | 'high';

export type Brand<K, T> = K & {
  // eslint-disable-next-line @typescript-eslint/naming-convention
  __brand: T;
};
export type AspectId = Brand<string, 'AspectId'>;
export type RuleId = Brand<string, 'RuleId'>;
export type ProjectId = Brand<string, 'ProjectId'>;

export interface CodeContextLine {
  readonly lineNumber: number;
  readonly content: string;
  readonly isIssueLine: boolean;
}

export interface CodeContext {
  readonly lines: ReadonlyArray<CodeContextLine>;
}

/**
 * What a second AI model said about a finding (`ai.consensus`): `confirmed` and `disputed` are
 * its verdict, `unverified` means the verification call failed, so the finding keeps counting
 * as it would without consensus.
 */
export type IssueConsensusStatus = 'confirmed' | 'disputed' | 'unverified';

/** How many AI findings a second model confirmed, disputed, or could not verify in a run. */
export interface AiConsensusSummary {
  readonly confirmed: number;
  readonly disputed: number;
  readonly unverified: number;
}

/** The outcome of the second-model check of one AI finding. */
export interface IssueConsensus {
  readonly status: IssueConsensusStatus;
  /** The AI configuration that verified the finding, e.g. `openai:gpt-5:medium`. */
  readonly verifier: string;
  /** The verifier's one-line reason, or the error for an unverified finding. */
  readonly reason?: string;
}

export interface AuditIssue {
  readonly severity: Severity;
  readonly confidence?: Confidence;
  readonly message: string;
  readonly filePath?: string;
  readonly line?: number;
  readonly snippet?: string;
  readonly details?: string;
  readonly recommendation?: string;
  readonly codeContext?: CodeContext;
  /**
   * Set when this issue reports that the aspect itself failed to run (timeout
   * or thrown error), as opposed to a finding about the audited code. Diff
   * awareness must never suppress or demote these, regardless of `filePath`.
   */
  readonly isExecutionFailure?: boolean;
  /**
   * Set when the aspect itself established that the change under review introduced this
   * finding even though it has no changed line to point at — for example a required file the
   * PR deletes. Diff awareness keeps such issues at full severity.
   */
  readonly isIntroducedByChange?: boolean;
  /**
   * Set when a second AI model checked this finding (`ai.consensus`). A `disputed` finding is
   * still reported, with low confidence, but never fails the gate.
   */
  readonly consensus?: IssueConsensus;
}

export interface AspectResult {
  readonly aspectId: AspectId;
  readonly aspectName: string;
  readonly score: number; // 0-100
  readonly summary: string;
  readonly details: string;
  readonly issues: ReadonlyArray<AuditIssue>;
  /** How completely the AI analysed this aspect; set by AI aspects only. */
  readonly aiCoverage?: AiAnalysisCoverage;
  /** Set when the aspect analysed only a sample of a large repository's source files. */
  readonly sampling?: AspectSampling;
  /**
   * Named counts the aspect measured (e.g. `anyTypes`), recorded in the score history so
   * reports can show how they trend between audits.
   */
  readonly metrics?: Readonly<Record<string, number>>;
}

/** How much of a large repository a sampled aspect analysed. */
export interface AspectSampling {
  /** Source files in the sample the aspect ran on. */
  readonly analysedFileCount: number;
  /** Source files in the project. */
  readonly totalFileCount: number;
}

/**
 * How much of an AI aspect's analysis actually happened. A diff can be split over several AI
 * calls (chunks); a chunk whose call or response failed is skipped, and a response can be cut
 * off at the output-token limit. Either way the result looks complete while part of the
 * change was never analysed, so the reports show it and the gate treats it like a failed
 * aspect (`gate.onAspectFailure`).
 */
export interface AiAnalysisCoverage {
  /** AI calls (diff chunks) whose response was analysed. */
  readonly analysedChunkCount: number;
  /** AI calls (diff chunks) the analysis needed. */
  readonly totalChunkCount: number;
  /** A response was still cut off at the output-token limit after a retry with more room. */
  readonly isTruncated: boolean;
  /** Items in the responses that did not match the schema and were dropped. */
  readonly invalidItemCount: number;
}

/** An aspect that was selected but not run, e.g. because Docker is unavailable. */
export interface SkippedAspect {
  readonly aspectId: AspectId;
  readonly aspectName: string;
  /** Why the aspect did not run, shown in the reports. */
  readonly reason: string;
}

/**
 * An aspect that started but produced no result: it threw an error or ran into its timeout.
 * That says something about the run (a slow AI provider, a crashed tool), not about the
 * audited code, so the aspect is left out of `aspects` and of every score.
 */
export interface FailedAspect {
  readonly aspectId: AspectId;
  readonly aspectName: string;
  /** Why the aspect produced no result, shown in the reports. */
  readonly reason: string;
  /** True when the aspect ran into its timeout, false when it threw an error. */
  readonly isTimeout: boolean;
}

/**
 * What the gate does when an aspect failed to run: `fail` the run with a distinct exit code,
 * `warn` on the console, or `ignore` it. The reports list failed aspects in every mode.
 */
export type AspectFailureMode = 'fail' | 'warn' | 'ignore';

/** How long one aspect took and how much memory it used, recorded with `--profile-timings`. */
export interface AspectTiming {
  readonly aspectId: AspectId;
  readonly aspectName: string;
  /** Wall-clock time of the aspect run, in milliseconds. */
  readonly durationMs: number;
  /** Part of `durationMs` with at least one AI call in flight, in milliseconds. */
  readonly aiDurationMs: number;
  /**
   * Peak heap growth during the run, in bytes. The heap is shared by the whole process, so this
   * is approximate when aspects run concurrently.
   */
  readonly peakHeapDeltaBytes: number;
  /** Whether the result came from the result cache, so the aspect did not run. */
  readonly isCached: boolean;
}

/** Price of an AI model in USD per million tokens (`aiCost.pricing`). */
export interface AiModelPrice {
  readonly inputPerMillionUsd: number;
  readonly outputPerMillionUsd: number;
  /** Defaults to a tenth of the input price. */
  readonly cacheReadPerMillionUsd?: number;
  /** Defaults to 1.25 times the input price. */
  readonly cacheWritePerMillionUsd?: number;
}

/** Cost tracking and the spending limit for AI calls made by aspects. */
export interface AiCostConfig {
  /** Stop issuing AI calls once the estimated cost reaches this many USD (`--ai-budget`). */
  readonly budgetUsd?: number;
  /** Prices per model id; override or extend the built-in Anthropic prices. */
  readonly pricing?: Readonly<Record<string, AiModelPrice>>;
  /**
   * Send every AI aspect the same project overview ahead of its own prompt, so the provider
   * serves it from its prompt cache after the first call. Defaults to true.
   */
  readonly shouldShareProjectContext?: boolean;
}

/** Token counts and estimated cost of a set of AI calls. */
export interface AiUsageTotals {
  readonly callCount: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheWriteInputTokens: number;
  /** Estimated cost in USD of the calls whose cost is known. */
  readonly estimatedCostUsd: number;
  /**
   * Calls left out of `estimatedCostUsd`: their model has no known price, or the AI service
   * did not report tokens.
   */
  readonly unpricedCallCount: number;
}

/** AI usage of one aspect. */
export interface AiAspectUsage extends AiUsageTotals {
  readonly aspectId: AspectId;
  readonly aspectName: string;
  /** Models that answered this aspect's calls. */
  readonly models: ReadonlyArray<string>;
  /** The AI budget ran out before or while this aspect ran, so it did (part of) its work without AI. */
  readonly isLimitedByBudget: boolean;
}

/** State of the AI budget at the end of the run. */
export interface AiBudgetStatus {
  readonly limitUsd: number;
  /** Estimated spend counted against the budget; calls in flight when it ran out can exceed it. */
  readonly spentUsd: number;
  readonly isExhausted: boolean;
  /** AI calls that were not made because the budget had run out. */
  readonly blockedCallCount: number;
}

/** AI tokens and estimated cost of the aspects of one audit run. */
export interface AiUsageReport {
  /** Aspects that made AI calls or were limited by the budget, in run order. */
  readonly aspects: ReadonlyArray<AiAspectUsage>;
  readonly total: AiUsageTotals;
  readonly budget?: AiBudgetStatus;
  /**
   * AI calls that had not answered yet when the report was made, because their aspect timed
   * out first. Their tokens and cost are missing from the totals. Absent when there are none.
   */
  readonly pendingCallCount?: number;
}

export interface ProductionReadiness {
  readonly level: number;
  readonly label: string;
  readonly mustFixCount: number;
  readonly shouldImproveCount: number;
  readonly blockers: ReadonlyArray<string>;
}

/**
 * Type-safety counts of a TypeScript project: `any` annotations and `as any` casts, type
 * assertions (`as X`, `as unknown as X`) and non-null assertions (`value!`). Recorded in the
 * score history; in PR mode the net change the diff makes to them.
 */
export interface TypeSafetyCounts {
  readonly anyUsages: number;
  readonly typeAssertions: number;
  readonly nonNullAssertions: number;
}

export interface QualityDebt {
  readonly overall: number;
  readonly byCategory: Partial<Readonly<Record<AuditCategory, number>>>;
}

/**
 * Remediation effort implied by the open issues, translated into hours and a
 * money figure so quality trade-offs can be discussed with non-engineers.
 * Heuristic: each issue costs a fixed number of hours based on its severity
 * (configurable via `techDebt.hoursBySeverity`), times an hourly rate.
 */
export interface TechDebtEstimate {
  /** Estimated hours to clear every counted issue. */
  readonly totalHours: number;
  /** `totalHours` valued at `hourlyRate`, rounded to whole currency units. */
  readonly totalCost: number;
  /** ISO 4217-style currency code used for `totalCost` (free-form; not validated). */
  readonly currency: string;
  readonly hourlyRate: number;
  /** Number of issues that contributed non-zero hours. */
  readonly issueCount: number;
  readonly hoursBySeverity: Partial<Readonly<Record<Severity, number>>>;
  readonly hoursByCategory: Partial<Readonly<Record<AuditCategory, number>>>;
}

/**
 * Where this project's scores rank within an anonymous peer cohort, as returned
 * by a benchmark server. Percentiles are 0-100: the share of cohort projects
 * scoring below this one (ties count half).
 */
export interface BenchmarkComparison {
  /** Cohort the percentiles were computed against, e.g. `react/medium` or `all`. */
  readonly cohort: string;
  /** Number of distinct projects in that cohort. */
  readonly cohortSize: number;
  /** True when the exact cohort was too small and the server fell back to all projects. */
  readonly isFallbackCohort: boolean;
  /**
   * Percentile of the unweighted mean of this project's benchmarked aspects,
   * against peers that ran all of them; absent when too few such peers exist.
   */
  readonly overallPercentile?: number;
  /** Percentile per aspect id, only for aspects with enough peer data. */
  readonly aspectPercentiles: Readonly<Record<string, number>>;
}

/** The commit a PR review computed its changed files and diff against. */
export interface PullRequestDiffBase {
  /** The base ref as it was given (`main`, `origin/main`, ...). */
  readonly baseRef: string;
  /** The head ref that was compared with the base (`HEAD` by default). */
  readonly headRef: string;
  /**
   * The commit the head was diffed against: the merge-base of base and head, or the tip of
   * the base when no merge-base could be found. Undefined when the base ref did not resolve.
   */
  readonly commit?: string;
  /**
   * False when no merge-base could be found (shallow clone, unrelated histories). The diff
   * is then taken against the tip of the base, so changes that landed on the base after the
   * PR branched off are counted as changes of the PR.
   */
  readonly isMergeBase: boolean;
}

export interface AuditResult {
  readonly projectName: string;
  readonly timestamp: string;
  readonly aspects: ReadonlyArray<AspectResult>;
  readonly overallScore: number;
  readonly isPullRequestMode?: boolean;
  /** Which base commit the PR diff was computed against; only present in PR review mode. */
  readonly pullRequestDiffBase?: PullRequestDiffBase;
  readonly productionReadiness?: ProductionReadiness;
  readonly filesScanned?: ReadonlyArray<string>;
  readonly qualityDebt?: QualityDebt;
  /**
   * PR mode only, when a TypeScript type-safety aspect ran: the net change the diff makes to
   * the type-safety counts (added minus removed lines). A positive value is a regression.
   */
  readonly typeSafetyDelta?: TypeSafetyCounts;
  readonly techDebt?: TechDebtEstimate;
  readonly benchmark?: BenchmarkComparison;
  /**
   * Selected aspects that did not run, with the reason. They are left out of `aspects` and
   * therefore of `overallScore`, so a missing prerequisite does not lower the score.
   */
  readonly skippedAspects?: ReadonlyArray<SkippedAspect>;
  /**
   * Selected aspects that threw or timed out, with the reason. Like skipped aspects they are
   * left out of `aspects` and of `overallScore`: a failed run is not a finding about the code.
   * See `gate.onAspectFailure` for how the gate treats them.
   */
  readonly failedAspects?: ReadonlyArray<FailedAspect>;
  /**
   * Aspects whose result was reused from the result cache instead of being re-run, with the
   * time the result was computed. Their results are in `aspects` like any other.
   */
  readonly cachedAspects?: ReadonlyArray<CachedAspect>;
  /** Per-aspect duration and memory, in run order; only present when timings were profiled. */
  readonly aspectTimings?: ReadonlyArray<AspectTiming>;
  /** AI tokens and estimated cost per aspect; present when an AI service was configured. */
  readonly aiUsage?: AiUsageReport;
  /** Set when `ai.consensus` checked at least one AI finding with a second model. */
  readonly aiConsensus?: AiConsensusSummary;
}

/** A single resolved import edge from one project file to another. */
export interface ProjectGraphImport {
  /** Relative, POSIX-style path of the file being imported, resolved against the project root. */
  readonly resolvedPath: string;
  /** Original import specifier as written in source (e.g. `'../utils/foo'`). */
  readonly specifier: string;
  /** Names imported from the module (empty for side-effect-only imports). */
  readonly importedNames: ReadonlyArray<string>;
  readonly line: number;
}

/** An import that does not resolve to a parsed project file, as written in source. */
export interface ProjectGraphImportSite {
  /** Original import specifier as written in source (e.g. `'lodash/fp'` or `'./styles.css'`). */
  readonly specifier: string;
  readonly line: number;
}

/** A single named export declared by a project file. */
export interface ProjectGraphExport {
  readonly name: string;
  readonly line: number;
}

/** Import/export data for a single file within a `ProjectGraph`. */
export interface ProjectGraphModule {
  readonly filePath: string;
  readonly imports: ReadonlyArray<ProjectGraphImport>;
  readonly exports: ReadonlyArray<ProjectGraphExport>;
  /** Relative-path imports that could not be resolved to a project file. */
  readonly unresolvedImports: ReadonlyArray<string>;
  /**
   * Imports that do not resolve to a parsed project file — packages, built-ins and relative paths
   * outside the graph (e.g. `'./styles.css'`) — with their line.
   */
  readonly nonProjectImports?: ReadonlyArray<ProjectGraphImportSite>;
}

/**
 * Shared import/export graph for the project, built once per audit run and
 * reused across cross-file aspects (dead-code, circular-dependency, etc.)
 * instead of each aspect independently re-reading and re-parsing the tree.
 */
export interface ProjectGraph {
  readonly modules: ReadonlyMap<string, ProjectGraphModule>;
  /** Dependency cycles among project files, each a sequence of relative file paths. */
  readonly circularDependencies: ReadonlyArray<ReadonlyArray<string>>;
}

/** How a command run through `AuditContext.runCommand` ended. */
export interface CommandResult {
  readonly stdout: string;
  readonly stderr: string;
  /**
   * The exit code of the process, also when it is non-zero (many tools exit with 1 to say
   * "findings"). Undefined when the process did not exit by itself; see `failure`.
   */
  readonly exitCode: number | undefined;
  /**
   * Why the command did not run to completion: it could not start (binary missing), timed
   * out, was killed, or produced too much output. Undefined when it exited by itself.
   */
  readonly failure?: string;
}

export interface AuditContext {
  readonly projectRoot: string;
  readonly monorepoRoot?: string | undefined; // Root directory of the monorepo (if applicable)
  readonly files: ReadonlyArray<string>; // List of all files in the project (respecting gitignore)
  readonly workspacePaths?: ReadonlyArray<string> | undefined; // Relative paths to sub-projects in a monorepo
  readonly aiService?: AiService | undefined;
  readonly config: AuditConfig;

  // PR Review Mode context
  readonly isPullRequestMode: boolean;
  readonly pullRequestTitle?: string | undefined;
  readonly pullRequestDescription?: string | undefined;
  readonly getChangedFiles: () => Promise<ReadonlyArray<string>>;
  readonly getDiff: (filePath?: string) => Promise<string>;
  /**
   * Subject lines of the commits the PR adds on top of its base, newest first.
   * Empty outside PR mode, or when the commit range cannot be resolved.
   */
  readonly getPullRequestCommits: () => Promise<ReadonlyArray<string>>;
  /**
   * The commit `getChangedFiles` and `getDiff` compare the head against: the merge-base of
   * the PR's base and head. Undefined outside PR mode and for staged changes. Optional so
   * that contexts written before it existed keep satisfying the interface.
   */
  readonly getPullRequestDiffBase?: () => Promise<PullRequestDiffBase | undefined>;

  // Helper methods can be added here
  readonly readFile: (path: string) => Promise<string>;
  readonly fileExists: (path: string) => Promise<boolean>;
  readonly getFileSize: (path: string) => Promise<number>;
  /**
   * Runs a shell command and returns its stdout. Never rejects: a command that fails, or
   * cannot start, also resolves (with whatever it wrote to stdout), so the caller cannot
   * tell success from failure. Prefer `runCommand` when that difference matters.
   */
  readonly execCommand: (command: string) => Promise<string>;
  /** Like `execCommand`, without a shell: the arguments are passed as they are. Never rejects. */
  readonly execCommandWithArgs: (
    command: string,
    commandArguments: ReadonlyArray<string>,
  ) => Promise<string>;
  /**
   * Runs a command without a shell and reports how it ended: its output, its exit code, and
   * whether it ran at all. Never rejects.
   */
  readonly runCommand: (
    command: string,
    commandArguments: ReadonlyArray<string>,
  ) => Promise<CommandResult>;

  /**
   * Builds (or returns the memoized) shared import/export graph for the
   * project. Built lazily on first call so aspects that don't need it never
   * pay the cost.
   */
  readonly getProjectGraph: () => Promise<ProjectGraph>;
}

export interface AuditAspect {
  readonly id: AspectId;
  readonly name: string;
  readonly aiMode?: 'required' | 'optional';
  /**
   * Whether the runner may reuse a cached `AspectResult` instead of calling `run`.
   * Defaults to true. Set it to false for aspects that inspect files outside
   * `context.files` (build output, for example) or that produce a side effect such as
   * writing an artifact — for those, a cache hit would silently skip real work.
   */
  readonly isResultCacheable?: boolean;
  /**
   * Whether the aspect analyses each file on its own, so that on a large repository it may run
   * on a sample of the source files (see `largeRepository` in the config). Defaults to false:
   * an aspect that relates files to each other (an import graph, duplication) or must not miss
   * a single finding (secrets) keeps seeing every file.
   */
  readonly canBeSampled?: boolean;
  /**
   * Inputs besides the scanned files and the resolved config that a cached result depends on.
   * A change in any of them makes the runner re-run the aspect. Aspects with an `aiMode` always
   * depend on `ai-model`, whether they list it or not.
   */
  readonly cacheInputs?: ReadonlyArray<AspectCacheInput>;
  /**
   * How long a cached result stays valid, in milliseconds, for aspects that read data that
   * changes over time without a file changing (vulnerability advisories, registry metadata, a
   * "last N days" window of git history). Unset means no expiry.
   */
  readonly cacheTtlMs?: number;
  readonly run: (context: AuditContext) => Promise<AspectResult>;
}

/**
 * An input a cached aspect result depends on besides the scanned files and the config:
 * `git-head` is the commit `HEAD` points at (history-based aspects), `ai-model` the AI
 * provider, model and effort, `lockfile` the lockfile the project resolves, which in a
 * monorepo workspace lives outside the scanned files, and `compiler-config` the
 * `tsconfig.json`/`jsconfig.json` chain, whose `extends` may reach a config outside them.
 */
export type AspectCacheInput = 'ai-model' | 'compiler-config' | 'git-head' | 'lockfile';

/** An aspect whose result came from the result cache, so it did not run in this audit. */
export interface CachedAspect {
  readonly aspectId: AspectId;
  readonly aspectName: string;
  /** When the cached result was computed, as an ISO 8601 timestamp. */
  readonly cachedAt: string;
}

export type AuditCategory =
  | 'architecture'
  | 'devops'
  | 'eslint'
  | 'privacy'
  | 'process'
  | 'quality'
  | 'security'
  | 'typescript'
  | 'vibecheck';

export type CategoryWeights = Partial<Readonly<Record<AuditCategory, number>>>;

export type AuditProfile = 'prototype' | 'startup' | 'production' | 'enterprise';

export interface AuditConfig {
  /**
   * One or more shared policy files to inherit from. Each entry is a path
   * relative to this config file (`./org-policy.json`), an absolute path, or an
   * npm package specifier resolved from the project's `node_modules` (which is
   * expected to contain a `.techauditrc.json` at the package root). Policies are
   * merged in order — later entries in the array override earlier ones — and
   * this file's own keys always win. Nested `extends` is supported; circular
   * references are detected and ignored.
   */
  readonly extends?: string | ReadonlyArray<string>;
  readonly profile?: AuditProfile;
  readonly aspects?: {
    readonly enabled?: ReadonlyArray<string>;
    readonly disabled?: ReadonlyArray<string>;
  };
  readonly ignore?: ReadonlyArray<string>;
  readonly thresholds?: {
    readonly overall?: number;
    readonly critical?: Partial<Readonly<Record<AuditCategory, number>>>;
  };
  readonly licenses?: {
    readonly allowed?: ReadonlyArray<string>;
    readonly highRisk?: ReadonlyArray<string>;
  };
  readonly weights?: CategoryWeights;
  readonly aspectWeights?: Readonly<Record<string, number>>;
  readonly concurrency?: number;
  readonly aspectTimeoutMs?: number;
  readonly aiAspectTimeoutMs?: number;
  readonly aspectTimeouts?: Readonly<Record<string, number>>;
  readonly aiCost?: AiCostConfig;
  readonly ai?: AiConfig;
  readonly securityScoreCap?: number;
  readonly prSize?: PrSizeConfig;
  readonly baseline?: BaselineConfig;
  readonly falsePositives?: FalsePositivesConfig;
  readonly gate?: GateConfig;
  readonly diffAware?: DiffAwareConfig;
  readonly cache?: CacheConfig;
  readonly largeRepository?: LargeRepositoryConfig;
  readonly sbom?: SbomConfig;
  readonly bundleBudget?: BundleBudgetConfig;
  readonly dependencyFreshness?: DependencyFreshnessConfig;
  readonly techDebt?: TechDebtConfig;
  readonly remediation?: RemediationConfig;
  /**
   * Plugins that add custom aspects: paths relative to the project root (`./audit-plugin`),
   * absolute paths, or npm package names resolved from the project's `node_modules`. Each
   * exports a `TechAuditPlugin`. Plugin aspects run alongside the built-in ones; load errors
   * are reported in the audit instead of aborting it.
   */
  readonly plugins?: ReadonlyArray<string>;
  /**
   * Declarative, organisation-specific rules checked by the `custom-rules` aspect: forbidden
   * imports, forbidden patterns, required files and file-length limits — no plugin code needed.
   */
  readonly customRules?: ReadonlyArray<CustomRule>;
}

/** Fields shared by every declarative custom rule. */
export interface CustomRuleBase {
  /** Unique, stable identifier, shown in issues and used for baselines/false-positive marks. */
  readonly id: string;
  /** Issue message reported for every violation. */
  readonly message: string;
  /** Severity of each violation. Defaults to `medium`. */
  readonly severity?: Severity;
  readonly recommendation?: string;
}

/** Glob scope shared by the rule types that inspect individual files. */
export interface CustomRuleFileScope {
  /**
   * Globs (relative to the project root) of the files the rule applies to. Supports `**`, `*`,
   * `?` and `{a,b}`. Defaults to all source files (tests, vendor and build output excluded).
   */
  readonly files?: ReadonlyArray<string>;
  /** Globs of files excluded from the rule, even when `files` matches them. */
  readonly exclude?: ReadonlyArray<string>;
}

/** Forbids files in scope from importing matching modules (project files or packages). */
export interface ForbiddenImportRule extends CustomRuleBase, CustomRuleFileScope {
  readonly type: 'forbiddenImport';
  /**
   * What may not be imported: globs matched against the resolved project path of an internal
   * import (`src/legacy/**`) and against the specifier as written (`lodash`, `@/internal/*`). A
   * package name also forbids its subpaths, so `lodash` matches `lodash/fp`.
   */
  readonly imports: ReadonlyArray<string>;
}

/** Reports every line in scope that matches a regular expression. */
export interface ForbiddenPatternRule extends CustomRuleBase, CustomRuleFileScope {
  readonly type: 'forbiddenPattern';
  /** JavaScript regular expression source, matched line by line. */
  readonly pattern: string;
  /** Regular-expression flags such as `i`; `g` is implied. */
  readonly flags?: string;
}

/** Requires a file to exist in the project. */
export interface RequiredFileRule extends CustomRuleBase {
  readonly type: 'requiredFile';
  /** A path relative to the project root, or a glob that at least one file must match. */
  readonly path: string;
}

/** Limits the number of lines of each file in scope. */
export interface MaxFileLinesRule extends CustomRuleBase, CustomRuleFileScope {
  readonly type: 'maxFileLines';
  readonly maxLines: number;
}

/** A declarative rule configured under `customRules` in `.techauditrc.json`. */
export type CustomRule =
  ForbiddenImportRule | ForbiddenPatternRule | RequiredFileRule | MaxFileLinesRule;

/**
 * Guardrails for agentic remediation (`--apply-fixes` / `--fix-pr`): which AI
 * fix suggestions may touch the working tree, how much they may change, and
 * which commands must pass before a fix pull request is opened.
 */
export interface RemediationConfig {
  /** Lowest issue severity an auto-applied fix may address. Defaults to `medium`. */
  readonly minSeverity?: Severity;
  /** Lowest issue confidence an auto-applied fix may address. Defaults to `medium`. */
  readonly minConfidence?: Confidence;
  /** Maximum number of fixes applied in one run. Defaults to 20. */
  readonly maxFixes?: number;
  /** Maximum number of files touched in one run. Defaults to 10. */
  readonly maxFiles?: number;
  /** Maximum number of code lines a single fix may replace. Defaults to 40. */
  readonly maxChangedLinesPerFix?: number;
  /**
   * Gitignore-style patterns for files the remediator must never edit. Matched
   * in addition to — and separately from — the built-in list (lockfiles, build
   * output, CI config, migrations, …), so a negated pattern here can never
   * unignore a built-in protected path.
   */
  readonly excludePaths?: ReadonlyArray<string>;
  /**
   * Shell commands that must all succeed after the fixes are applied. When
   * omitted, the available `lint`, `type-check` and `test` npm scripts are used.
   * An empty array disables verification.
   */
  readonly verifyCommands?: ReadonlyArray<string>;
  /** Set to false to open a fix pull request without running verification. */
  readonly isVerificationEnabled?: boolean;
}

/** Tunes the tech-debt-in-time/money estimate (`AuditResult.techDebt`). */
export interface TechDebtConfig {
  /** Cost of one engineering hour, in `currency`. Defaults to 85. */
  readonly hourlyRate?: number;
  /** Currency code shown alongside the cost figure. Defaults to `EUR`. */
  readonly currency?: string;
  /** Overrides the default remediation-hours-per-issue weighting by severity. */
  readonly hoursBySeverity?: Partial<Readonly<Record<Severity, number>>>;
}

/**
 * Multi-model consensus: before a qualifying AI finding can fail the gate, a second model
 * verifies it against the code. A disputed finding gets low confidence and is reported but
 * exempt from the gate.
 */
export interface AiConsensusConfig {
  /** Provider of the verifying model (`anthropic`, `openai`, …). Defaults to the audit's provider. */
  readonly provider?: string;
  /** Model that verifies the findings. Defaults to the provider's default model. */
  readonly model?: string;
  /** Severities of AI findings that need a second opinion. Defaults to `["critical"]`. */
  readonly severities?: ReadonlyArray<Severity>;
}

export interface AiConfig {
  readonly consensus?: AiConsensusConfig;
}

/** Limits for very large repositories (tens of thousands of files). */
export interface LargeRepositoryConfig {
  /**
   * Above this many source files, aspects that support sampling analyse a sample instead of
   * every file. Defaults to 20000.
   */
  readonly fileThreshold?: number;
  /** Source files in the sample. Defaults to 5000. */
  readonly sampleSize?: number;
  /**
   * Memory limit in MB (resident set size). Once the process uses more, aspects that have not
   * started yet are skipped, and the report says so. No limit by default.
   */
  readonly maxMemoryMb?: number;
}

export interface CacheConfig {
  /** Whether aspect result caching is enabled. Defaults to `true`. */
  readonly enabled?: boolean;
  /** Path to the cache file. Defaults to `.techaudit-cache.json` in the project root. */
  readonly path?: string;
}

export type DiffAwareMode = 'demote' | 'suppress' | 'off';

export interface DiffAwareConfig {
  /**
   * How to treat issues that fall outside the PR diff (pre-existing code) in PR
   * mode. `demote` (default) lowers their severity one step, `suppress` removes
   * them from the results entirely, `off` disables diff-aware weighting.
   */
  readonly mode?: DiffAwareMode;
}

export interface BudgetConfig {
  /**
   * Maximum total quality debt (weighted sum of in-diff issues by severity and
   * confidence) a PR may add before the gate fails. Undefined means no overall
   * budget is enforced.
   */
  readonly overall?: number;
  /**
   * Per-category debt budgets. A PR fails the gate if any category's debt
   * exceeds its configured budget, independent of the overall budget.
   */
  readonly categories?: Partial<Readonly<Record<AuditCategory, number>>>;
}

export interface GateConfig {
  /**
   * Minimum confidence an issue must have to remain visible. Issues below this
   * threshold are dropped before reporting and gating. Defaults to `low` (i.e.
   * nothing is filtered out). Issues without an explicit confidence are treated
   * as `medium`.
   */
  readonly minConfidence?: Confidence;
  /**
   * Quality-debt budget: instead of a hard score threshold, a PR may accumulate
   * up to this much weighted debt from in-diff issues before the gate fails.
   * Only meaningful in PR mode, where `AuditResult.qualityDebt` is computed.
   */
  readonly budget?: BudgetConfig;
  /**
   * What to do when an aspect threw or timed out (`AuditResult.failedAspects`). A failed aspect
   * never lowers the score, so this is the only way it can fail the run: `fail` exits with
   * code 3 and names the aspects, `warn` only prints them, `ignore` stays silent. Defaults to
   * `fail` for aspects in the security category, which must not pass unnoticed, and `warn`
   * for all others.
   */
  readonly onAspectFailure?: AspectFailureMode;
}

export interface BaselineConfig {
  readonly path?: string;
}

/** Controls the CycloneDX SBOM artifact emitted by the `sbom` aspect. */
export interface SbomConfig {
  /** Set to false to analyze the dependency inventory without writing the SBOM file. */
  readonly enabled?: boolean;
  /** Where to write the SBOM, relative to the project root. */
  readonly path?: string;
}

/** Scoring thresholds and scope of the `dependency-freshness` aspect. */
export interface DependencyFreshnessConfig {
  /** Total libyears at or below which the score is 100 (default 10). */
  readonly targetLibyears?: number;
  /** Total libyears at or above which the score is 0 (default 50); must exceed `targetLibyears`. */
  readonly maxLibyears?: number;
  /** `all` counts devDependencies towards the total (default); `production` only `dependencies`. */
  readonly scope?: 'all' | 'production';
}

/** A hard size budget for one route or chunk, matched against build-output assets. */
export interface BundleBudgetEntry {
  /** Human-readable label used in reported issues; defaults to `pattern`. */
  readonly name?: string;
  /**
   * Glob matched against asset paths relative to the build output directory.
   * Supports `*` (within a path segment), `**` (across segments), `?` and `{a,b}`.
   */
  readonly pattern: string;
  /** Combined budget, in kilobytes, for every asset matching `pattern`. */
  readonly maxKb?: number;
  /** Overrides `BundleBudgetConfig.maxRegressionPercent` for this entry. */
  readonly maxRegressionPercent?: number;
}

/** Configures the `bundle-budget` aspect: hard budgets plus regression vs a baseline. */
export interface BundleBudgetConfig {
  /** Build output directories to scan; the first existing one is used. */
  readonly outputDirectories?: ReadonlyArray<string>;
  readonly budgets?: ReadonlyArray<BundleBudgetEntry>;
  /** Budget, in kilobytes, for all matched assets combined. */
  readonly totalMaxKb?: number;
  /** Where the recorded sizes of the last known-good build live. */
  readonly baselinePath?: string;
  /** Growth beyond this percentage of the baseline size is reported as a regression. */
  readonly maxRegressionPercent?: number;
  /** Rewrites the baseline from the current build instead of comparing against it. */
  readonly shouldUpdateBaseline?: boolean;
}

export interface FalsePositivesConfig {
  readonly path?: string;
}

export interface PrSizeConfig {
  readonly scale?: number;
  readonly deletionWeight?: number;
  readonly fileSpreadFactor?: number;
  readonly fileTypeWeights?: PrSizeFileTypeWeights;
}

export interface PrSizeFileTypeWeights {
  readonly test?: number;
  readonly storybook?: number;
  readonly generated?: number;
  readonly docs?: number;
  readonly config?: number;
  readonly source?: number;
  readonly other?: number;
}

export type ReviewVerdict = 'valid' | 'concern' | 'incorrect' | 'needs-revision';

export interface IssueReviewFinding {
  readonly aspectId: AspectId;
  readonly issueIndex: number;
  readonly originalMessage: string;
  readonly isMessageClear: boolean;
  readonly isAccurate: boolean;
  readonly isConsistent: boolean;
  readonly isSeverityAppropriate: boolean;
  readonly hasSufficientInfo: boolean;
  readonly verdict: ReviewVerdict;
  readonly suggestedSeverity?: Severity;
  readonly reasoning: string;
  readonly suggestion?: string;
}

export interface AspectReviewFinding {
  readonly aspectId: AspectId;
  readonly aspectName: string;
  readonly originalScore: number;
  readonly isScoreAppropriate: boolean;
  readonly suggestedScore?: number;
  readonly scoreReasoning: string;
  readonly issueReviews: ReadonlyArray<IssueReviewFinding>;
  readonly overallVerdict: ReviewVerdict;
}

export interface ReviewResult {
  readonly projectName: string;
  readonly timestamp: string;
  readonly originalOverallScore: number;
  readonly suggestedOverallScore?: number;
  readonly aspectReviews: ReadonlyArray<AspectReviewFinding>;
  readonly overallSummary: string;
  readonly totalIssuesReviewed: number;
  readonly totalConcerns: number;
}

export interface FixSuggestion {
  readonly filePath: string;
  readonly issue: AuditIssue;
  readonly originalCode: string;
  readonly suggestedCode: string;
  readonly explanation: string;
}

export interface FixSuggestionsResult {
  readonly projectName: string;
  readonly timestamp: string;
  readonly suggestions: ReadonlyArray<FixSuggestion>;
  readonly totalIssuesProcessed: number;
  readonly totalSuggestionsGenerated: number;
}

export interface StakeholderSummaryResult {
  readonly projectName: string;
  readonly timestamp: string;
  readonly overallScore: number;
  readonly headline: string;
  readonly summary: string;
  readonly keyRisks: ReadonlyArray<string>;
  readonly recommendedActions: ReadonlyArray<string>;
}

export { type AiService } from '../services/AiService';
