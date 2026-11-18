import path from 'node:path';

import { defaultBaselineFileName } from '../../core/Baseline';
import { defaultFalsePositivesFileName } from '../../core/FalsePositives';
import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditConfig,
  type AuditContext,
  type AuditIssue,
} from '../../types';

/** What a changed file is to the gate, and how much a change to it can loosen the gate. */
interface GateFile {
  readonly filePath: string;
  readonly role: string;
  readonly severity: AuditIssue['severity'];
}

/** A gate file as configured, with how a changed file is matched against it. */
interface ConfiguredGateFile extends Omit<GateFile, 'filePath'> {
  readonly matches: (changedFile: string) => boolean;
}

const configFileName = '.techauditrc.json';

function normalizePath(filePath: string): string {
  return filePath.replaceAll('\\', '/').replace(/^\.\//u, '');
}

/**
 * True when `changedFile` (relative to the repository root) is `projectFile` (relative to the
 * project root): equal, or the same path below a monorepo package directory.
 */
function isSameFile(changedFile: string, projectFile: string): boolean {
  const changed = normalizePath(changedFile);
  const target = normalizePath(projectFile);
  return changed === target || changed.endsWith(`/${target}`);
}

/** Extensions Node resolution tries for an extensionless plugin specifier. */
const pluginEntryExtensions: ReadonlyArray<string> = ['.js', '.cjs', '.mjs', '.json', '.node'];

/**
 * True when `changedFile` can be part of the local plugin `specifier`. Plugins resolve like
 * `require()`, so `./tools/audit-plugin` is the file itself, the file with an extension, or a
 * directory with its `package.json` and entry; every file below that directory counts, because
 * the entry can import any of them.
 */
function isPluginFile(changedFile: string, specifier: string): boolean {
  // normalize() collapses repeated slashes, so at most one trailing slash is left.
  const normalized = path.posix.normalize(normalizePath(specifier));
  const target = normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
  const candidates = [target, ...pluginEntryExtensions.map((extension) => `${target}${extension}`)];
  if (candidates.some((candidate) => isSameFile(changedFile, candidate))) {
    return true;
  }
  const changed = normalizePath(changedFile);
  return changed.startsWith(`${target}/`) || changed.includes(`/${target}/`);
}

/** The files that shape the gate, besides `.techauditrc.json` itself. */
function configuredGateFiles(config: AuditConfig): ReadonlyArray<ConfiguredGateFile> {
  const baselinePath = config.baseline?.path ?? defaultBaselineFileName;
  const falsePositivesPath = config.falsePositives?.path ?? defaultFalsePositivesFileName;
  const localPlugins = (config.plugins ?? []).filter((specifier) => specifier.startsWith('.'));
  return [
    {
      matches: (changedFile) => isSameFile(changedFile, baselinePath),
      role: 'the baseline: issues listed in it are suppressed',
      severity: 'medium',
    },
    {
      matches: (changedFile) => isSameFile(changedFile, falsePositivesPath),
      role: 'the false-positive file: issues listed in it are suppressed',
      severity: 'medium',
    },
    ...localPlugins.map(
      (specifier): ConfiguredGateFile => ({
        matches: (changedFile) => isPluginFile(changedFile, specifier),
        role: `part of the plugin '${specifier}' configured in .techauditrc.json: its code runs during the audit`,
        severity: 'high',
      }),
    ),
  ];
}

function classifyChangedFile(changedFile: string, config: AuditConfig): GateFile | undefined {
  if (path.posix.basename(normalizePath(changedFile)) === configFileName) {
    return {
      filePath: changedFile,
      role: 'the tech-audit configuration: gate thresholds, budgets, ignore globs, aspect selection and weights',
      severity: 'high',
    };
  }
  const match = configuredGateFiles(config).find((gateFile) => gateFile.matches(changedFile));
  return match === undefined
    ? undefined
    : { filePath: changedFile, role: match.role, severity: match.severity };
}

/**
 * Flags a PR that changes the files tech-audit gates with: `.techauditrc.json`, the baseline,
 * the false-positive file and local plugins. A PR review reads them from the base branch, so
 * the change does not loosen this PR's own gate, but it does change every PR after the merge,
 * and reviewers should see that explicitly instead of in a diff of a dotfile.
 */
export class GateConfigChangesAspect implements AuditAspect {
  public readonly id = 'gate-config-changes' as AspectId;
  public readonly name = 'Gate Configuration Changes';

  public async run(context: AuditContext): Promise<AspectResult> {
    if (!context.isPullRequestMode) {
      return this.result(100, 'Only applies to PR reviews.', 'Not a PR review.', []);
    }

    const changedFiles = await context.getChangedFiles();
    const gateFiles = changedFiles
      .map((changedFile) => classifyChangedFile(changedFile, context.config))
      .filter((gateFile): gateFile is GateFile => gateFile !== undefined);

    if (gateFiles.length === 0) {
      return this.result(
        100,
        'This PR does not change the gate configuration.',
        `Checked ${changedFiles.length.toString()} changed files.`,
        [],
      );
    }

    const issues = gateFiles.map(
      (gateFile): AuditIssue => ({
        severity: gateFile.severity,
        message: `Gate configuration changed: '${normalizePath(gateFile.filePath)}'`,
        details: `This file is ${gateFile.role}. The change applies to every PR after this one is merged. This PR itself is gated with the base branch's version (unless the review runs with --config-from-head).`,
        filePath: gateFile.filePath,
        recommendation:
          'Review this change as a change to the quality gate: check that it does not hide issues or loosen thresholds without agreement, and have someone other than the author approve it.',
      }),
    );
    const plural = gateFiles.length === 1 ? '' : 's';
    return this.result(
      Math.max(50, 100 - gateFiles.length * 10),
      `This PR changes ${gateFiles.length.toString()} gate configuration file${plural}.`,
      gateFiles
        .map((gateFile) => `- \`${normalizePath(gateFile.filePath)}\` — ${gateFile.role}`)
        .join('\n'),
      issues,
    );
  }

  private result(
    score: number,
    summary: string,
    details: string,
    issues: ReadonlyArray<AuditIssue>,
  ): AspectResult {
    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues: [...issues],
    };
  }
}
