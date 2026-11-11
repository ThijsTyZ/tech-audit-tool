import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import { filterAspectsByConfig } from '../cli/aspectSelection';
import {
  applyDiffAwareToConfig,
  assertSomeAspectCanRun,
  collectProjectFiles,
  skipUnavailableDockerAspects,
} from '../cli/auditProject';
import { resolveMinConfidence, resolveTechDebtOptions } from '../cli/gating';
import { type ProjectInfo } from '../cli/options';
import { type AspectMetadata, getAvailableAspects } from '../config/aspects';
import { FileSystemAuditContext } from '../core/AuditContext';
import { AuditRunner, mergeSkippedAspects } from '../core/AuditRunner';
import { applyBaselineSuppression, loadBaselineFingerprints } from '../core/Baseline';
import { loadConfig } from '../core/ConfigLoader';
import { applyFalsePositiveSuppression, loadFalsePositives } from '../core/FalsePositives';
import { loadPluginAspects, type PluginLoadError } from '../core/PluginLoader';
import { detectProjectProfile } from '../core/ProjectProfileDetector';
import { computeQualityDebt } from '../core/QualityDebt';
import { estimateTechDebt } from '../core/TechDebt';
import { type AiService } from '../services/AiService';
import { type AspectId, type AuditCategory, type AuditConfig, type AuditResult } from '../types';
import { filterResultsByConfidence } from '../utils/confidenceFilter';
import { resolveCacheFilePath, ResultCache } from '../utils/resultCache';

/** Options for {@link runAudit}. Only `projectPath` is required. */
export interface RunAuditOptions {
  /** Directory of the project to audit; resolved against the current working directory. */
  readonly projectPath: string;
  /**
   * Aspect ids to run (see `getAvailableAspects()`, plus the aspects of the project's
   * `plugins`). Defaults to every aspect that applies to the detected project profile, except
   * the ones that need Docker. Unknown ids throw. Plugins that fail to load are always run, so
   * their errors appear in the result as execution failures.
   */
  readonly aspectIds?: ReadonlyArray<string>;
  /**
   * AI provider for the AI-assisted aspects. Without one, aspects that need AI are skipped
   * and the others run their static analysis only.
   */
  readonly aiService?: AiService;
  /**
   * Config keys that override the project's `.techauditrc.json` (shallow merge, applied before
   * `extends` and `profile` are resolved). SBOM output is off unless this sets
   * `sbom.enabled: true`; the file's own `sbom` setting is ignored.
   */
  readonly config?: AuditConfig;
  /** Base branch for a pull-request audit: only changes against it are reviewed. */
  readonly pullRequestBase?: string;
  /** Head ref of a pull-request audit. Defaults to `HEAD`. */
  readonly pullRequestHead?: string;
  /** Reuse and update the result cache (`cache.path`, default `.techaudit-cache.json`). Off by default. */
  readonly shouldUseCache?: boolean;
  /**
   * Remove issues recorded in the baseline, marked as false positives, or below
   * `gate.minConfidence`, as the CLI does. On by default; scores are never recalculated.
   */
  readonly shouldApplySuppressions?: boolean;
}

const execFileAsync = promisify(execFile);

/**
 * The root of the git repository containing `projectPath`, expressed from `projectPath` itself
 * (so symlinks in it are kept), or `projectPath` outside a git checkout. Git reports changed
 * files relative to this root.
 */
async function resolveGitRoot(projectPath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--show-cdup'], {
      cwd: projectPath,
    });
    return path.resolve(projectPath, stdout.trim());
  } catch {
    return projectPath;
  }
}

/**
 * Keeps the SBOM aspect's analysis but stops it from writing `.techaudit-sbom.json`, unless the
 * caller explicitly opted in through the `config` option.
 */
function disableSbomOutputUnlessRequested(
  config: AuditConfig,
  overrides: AuditConfig | undefined,
): AuditConfig {
  if (overrides?.sbom?.enabled === true) {
    return config;
  }
  return { ...config, sbom: { ...config.sbom, enabled: false } };
}

function resolveAspects(
  availableAspects: ReadonlyArray<AspectMetadata>,
  aspectIds: ReadonlyArray<string>,
  pluginErrors: ReadonlyArray<PluginLoadError>,
): ReadonlyArray<AspectMetadata> {
  const unknownIds = aspectIds.filter((id) => !availableAspects.some((aspect) => aspect.id === id));
  if (unknownIds.length > 0) {
    const pluginHint =
      pluginErrors.length === 0
        ? ''
        : ` Plugin load errors: ${pluginErrors.map((error) => `${error.plugin}: ${error.message}`).join('; ')}`;
    throw new Error(
      `Unknown or unavailable aspect id(s): ${unknownIds.join(', ')}. ` +
        `Aspects that need AI are only available when an aiService is passed.${pluginHint}`,
    );
  }
  return availableAspects.filter((aspect) => aspectIds.includes(aspect.id));
}

async function selectDefaultAspects(
  availableAspects: ReadonlyArray<AspectMetadata>,
  projectPath: string,
): Promise<ReadonlyArray<AspectMetadata>> {
  const profile = await detectProjectProfile(projectPath);
  return availableAspects.filter(
    (aspect) =>
      aspect.isDockerRequired !== true &&
      (aspect.relevance === undefined || aspect.relevance(profile)),
  );
}

function applySuppressions(
  result: AuditResult,
  baselinedFingerprints: ReadonlySet<string> | undefined,
  falsePositives: Awaited<ReturnType<typeof loadFalsePositives>>,
  config: AuditConfig,
): AuditResult {
  let suppressed = result;
  if (baselinedFingerprints !== undefined) {
    suppressed = applyBaselineSuppression(suppressed, baselinedFingerprints).result;
  }
  if (falsePositives !== undefined) {
    suppressed = applyFalsePositiveSuppression(suppressed, falsePositives).result;
  }
  const minConfidence = resolveMinConfidence({}, config);
  if (minConfidence !== undefined) {
    suppressed = filterResultsByConfidence(suppressed, minConfidence).result;
  }
  return suppressed;
}

/**
 * Audits one project and returns the result, without writing reports or an SBOM, posting to
 * a pull request, recording score history or setting `process.exitCode`. Gate on the returned
 * `overallScore` (and `qualityDebt` in pull-request mode) yourself.
 * See the programmatic API guide in the documentation site for examples.
 */
export async function runAudit(options: RunAuditOptions): Promise<AuditResult> {
  const projectPath = path.resolve(options.projectPath);
  const project: ProjectInfo = {
    name: path.basename(projectPath),
    path: projectPath,
    isRoot: true,
  };
  const isPullRequestMode = options.pullRequestBase !== undefined;

  const loadedConfig = await loadConfig(projectPath, options.config);
  const config = disableSbomOutputUnlessRequested(
    applyDiffAwareToConfig(loadedConfig, {}, isPullRequestMode),
    options.config,
  );

  const builtInAspects = getAvailableAspects(options.aiService);
  const plugins = loadPluginAspects(projectPath, config.plugins ?? []);
  const availableAspects = [...builtInAspects, ...plugins.aspects];
  const candidateAspects =
    options.aspectIds === undefined
      ? await selectDefaultAspects(availableAspects, projectPath)
      : resolveAspects(availableAspects, options.aspectIds, plugins.errors);
  const selectedIds = new Set<AspectId>(
    filterAspectsByConfig(
      candidateAspects.map((aspect) => aspect.id),
      config,
    ),
  );
  const configSelectedAspects = [
    ...candidateAspects.filter((aspect) => selectedIds.has(aspect.id)),
    ...plugins.failures,
  ];
  const dockerSelection = await skipUnavailableDockerAspects(
    configSelectedAspects.map((aspect) => aspect.id),
    configSelectedAspects,
  );
  assertSomeAspectCanRun(dockerSelection);
  const { skippedAspects } = dockerSelection;
  const runnableIds = new Set(dockerSelection.runnableAspectIds);
  const selectedAspects = configSelectedAspects.filter((aspect) => runnableIds.has(aspect.id));

  const files = await collectProjectFiles(project, [project], config.ignore ?? []);
  const context = new FileSystemAuditContext(
    projectPath,
    [...files],
    [],
    options.aiService,
    await resolveGitRoot(projectPath),
    config,
    options.pullRequestBase,
    options.pullRequestHead,
  );

  const runner = new AuditRunner();
  const aspectCategories = new Map<AspectId, AuditCategory>();
  for (const aspect of selectedAspects) {
    runner.registerAspect(aspect.create(), aspect.category, {
      isDockerRequired: aspect.isDockerRequired,
    });
    aspectCategories.set(aspect.id, aspect.category);
  }

  const resultCache =
    options.shouldUseCache === true && config.cache?.enabled !== false
      ? await ResultCache.load(resolveCacheFilePath(projectPath, config.cache?.path))
      : undefined;
  let result = await runner.run(
    context,
    resultCache === undefined ? undefined : { cache: resultCache },
  );
  await resultCache?.save();
  if (skippedAspects.length > 0) {
    result = { ...result, ...mergeSkippedAspects(result.skippedAspects, skippedAspects) };
  }

  if (options.shouldApplySuppressions !== false) {
    result = applySuppressions(
      result,
      await loadBaselineFingerprints(projectPath, config.baseline?.path),
      await loadFalsePositives(projectPath, config.falsePositives?.path),
      config,
    );
    // Debt must reflect only the issues that are still visible after suppression.
    if (result.qualityDebt !== undefined) {
      result = { ...result, qualityDebt: computeQualityDebt(result.aspects, aspectCategories) };
    }
  }

  if (!result.isPullRequestMode) {
    result = {
      ...result,
      techDebt: estimateTechDebt(
        result.aspects,
        aspectCategories,
        resolveTechDebtOptions(config, {}),
      ),
    };
  }
  return result;
}
