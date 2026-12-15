/**
 * Programmatic API of Tech Audit Tool.
 *
 * - {@link runAudit} audits a project and returns its {@link AuditResult}: the stable entry
 *   point for scripts, plugins and integrations such as the MCP server.
 * - {@link runLiveDiagnostics} runs the fast aspect subset over a few files (used by the VS Code
 *   extension).
 * - The types describe results ({@link AuditResult}, {@link AspectResult}, {@link AuditIssue})
 *   and the contract for custom aspects ({@link AuditAspect}, {@link AuditContext}), which
 *   plugins ({@link TechAuditPlugin}) ship to add their own checks.
 *
 * Only what this entry point exports is public and follows semantic versioning. Every other
 * module under `dist/` is internal and may change in any release; do not import it directly.
 *
 * @packageDocumentation
 */

export { runAudit, type RunAuditOptions } from './api/runAudit';

export { getAvailableAspects, type AspectMetadata } from './config/aspects';
export { isFastModeEligible } from './config/fastAspects';
export { type AiConsensusOptions } from './core/AiConsensus';
export { AspectSkippedError } from './core/AspectSkippedError';
export { FileSystemAuditContext } from './core/AuditContext';
export {
  AuditRunner,
  type AuditRunnerOptions,
  type RegisterAspectOptions,
} from './core/AuditRunner';
export { loadConfig } from './core/ConfigLoader';
export { type ProjectFileReader } from './core/projectFileReader';
export {
  runLiveDiagnostics,
  selectLiveAspects,
  toExecutionFailures,
  toLiveDiagnostics,
  toProjectRelativePath,
  type LiveDiagnostic,
  type LiveDiagnosticsOptions,
  type LiveDiagnosticsResult,
  type LiveExecutionFailure,
} from './core/LiveDiagnostics';
export { type PluginAspectDefinition, type TechAuditPlugin } from './core/PluginLoader';
export { detectProjectProfile, type ProjectProfile } from './core/ProjectProfileDetector';
export {
  type AiEffort,
  type AiGeneration,
  type AiGenerationOptions,
  type AiResponseFormat,
  type AiService,
  type AiTokenUsage,
} from './services/AiService';
export { AnthropicService } from './services/AnthropicService';
export { type AnthropicBatchQueueOptions } from './services/anthropicBatchQueue';
export { AzureOpenAiService } from './services/AzureOpenAiService';
export { GeminiService } from './services/GeminiService';
export { GrokService } from './services/GrokService';
export { OllamaService } from './services/OllamaService';
export { OpenAiCompatibleService } from './services/OpenAiCompatibleService';
export { OpenAiService } from './services/OpenAiService';
export {
  type AspectCacheInput,
  type AspectId,
  type AiAnalysisCoverage,
  type AspectResult,
  type AspectSampling,
  type AiAspectUsage,
  type AiBudgetStatus,
  type AiConfig,
  type AiConsensusConfig,
  type AiConsensusSummary,
  type AiCostConfig,
  type AiModelPrice,
  type AiUsageReport,
  type AiUsageTotals,
  type AspectTiming,
  type AuditAspect,
  type AuditCategory,
  type AuditConfig,
  type AuditContext,
  type AuditIssue,
  type IssueConsensus,
  type IssueConsensusStatus,
  type AuditProfile,
  type AspectFailureMode,
  type AuditResult,
  type BaselineConfig,
  type BenchmarkComparison,
  type Brand,
  type BudgetConfig,
  type BundleBudgetConfig,
  type BundleBudgetEntry,
  type CacheConfig,
  type CachedAspect,
  type CategoryWeights,
  type CodeContext,
  type CodeContextLine,
  type CommandResult,
  type Confidence,
  type CustomRule,
  type CustomRuleBase,
  type CustomRuleFileScope,
  type DependencyFreshnessConfig,
  type DiffAwareConfig,
  type DiffAwareMode,
  type FailedAspect,
  type FalsePositivesConfig,
  type ForbiddenImportRule,
  type ForbiddenPatternRule,
  type GateConfig,
  type LargeRepositoryConfig,
  type MaxFileLinesRule,
  type PrSizeConfig,
  type PrSizeFileTypeWeights,
  type ProductionReadiness,
  type ProjectGraph,
  type ProjectGraphExport,
  type ProjectGraphImportSite,
  type ProjectGraphImport,
  type ProjectGraphModule,
  type PullRequestDiffBase,
  type QualityDebt,
  type RemediationConfig,
  type RequiredFileRule,
  type SbomConfig,
  type Severity,
  type SkippedAspect,
  type TechDebtConfig,
  type TechDebtEstimate,
  type TypeSafetyCounts,
} from './types';
export { allSeverityLevels, isSeverityAtLeast } from './utils/levelFilter';
