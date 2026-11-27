/**
 * Re-export barrel for the CLI entry points. The implementation lives in focused modules
 * under `src/cli/`; add new CLI logic there.
 */
export { applyAiBatchMode, getAiService, selectAiProvider } from '../cli/aiSetup';
export {
  filterAspectsByConfig,
  selectAspectIds,
  selectIssuesOnly,
  selectLevelFilter,
} from '../cli/aspectSelection';
export { type BudgetOverrun } from '../cli/gating';
export {
  detectLernaPackages,
  detectNpmYarnWorkspaces,
  detectNxProjects,
  detectPnpmWorkspaces,
  discoverProjects,
  selectProjectDirectory,
  selectProjectsToAudit,
} from '../cli/monorepo';
export {
  applyCommanderOptionAliases,
  getOutputFilename,
  getReportsDirectory,
  isNonInteractiveMode,
  setNonInteractiveMode,
  type CliOptions,
  type PackageJson,
  type ProjectInfo,
} from '../cli/options';
export {
  assertSomeAspectCanRun,
  auditProject,
  skipUnavailableDockerAspects,
} from '../cli/auditProject';
