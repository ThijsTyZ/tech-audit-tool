/**
 * Programmatic entry point for embedding the audit engine (the VS Code
 * extension in `extension/` is the first consumer). The CLIs in `src/bin` stay
 * the supported way to run a full audit; this surface exposes the pieces an
 * editor or another tool needs to run aspects itself.
 */

export { getAvailableAspects, type AspectMetadata } from './config/aspects';
export { isFastModeEligible } from './config/fastAspects';
export { FileSystemAuditContext } from './core/AuditContext';
export { AuditRunner, type AuditRunnerOptions } from './core/AuditRunner';
export { loadConfig } from './core/ConfigLoader';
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
export { detectProjectProfile, type ProjectProfile } from './core/ProjectProfileDetector';
export {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditCategory,
  type AuditConfig,
  type AuditContext,
  type AuditIssue,
  type AuditResult,
  type Severity,
} from './types';
export { allSeverityLevels, isSeverityAtLeast } from './utils/levelFilter';
