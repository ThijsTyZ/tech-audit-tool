import { type Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type BundleBudgetEntry,
} from '../../types';

interface BundleAsset {
  // Path relative to the build output directory, always using forward slashes.
  readonly relativePath: string;
  readonly bytes: number;
}

interface BudgetGroup {
  readonly label: string;
  /**
   * Key under which the group's size is recorded in the baseline. Labels are free-form
   * and need not be unique, so the pattern is part of the key to keep two budgets from
   * collapsing onto one baseline entry.
   */
  readonly baselineKey: string;
  readonly entry: BundleBudgetEntry;
  readonly matchedAssets: ReadonlyArray<BundleAsset>;
  readonly bytes: number;
}

interface BundleBaselineFile {
  readonly version: 1;
  readonly generatedAt: string;
  readonly outputDirectory: string;
  readonly totalBytes: number;
  readonly groups: Readonly<Record<string, number>>;
}

export const defaultBundleBaselineFileName = '.techaudit-bundle-baseline.json';

const defaultOutputDirectories: ReadonlyArray<string> = [
  'dist',
  'build',
  'out',
  '.next/static',
  '.output/public',
  '.svelte-kit/output/client',
];

const assetExtensions: ReadonlyArray<string> = ['.js', '.mjs', '.cjs', '.css'];

const defaultMaxRegressionPercent = 10;
// Growth below this is noise (hashed filenames, minifier jitter) even when the
// percentage looks dramatic for a tiny chunk.
const minimumRegressionBytes = 1024;

const budgetExceededPenalty = 20;
const regressionPenalty = 15;
const unmatchedPatternPenalty = 5;
const maxBudgetPenalty = 60;
const maxRegressionPenaltyTotal = 45;
const maxUnmatchedPenalty = 10;

const bytesPerKilobyte = 1024;
const maxListedAssets = 3;

function toKilobytes(bytes: number): string {
  return `${(bytes / bytesPerKilobyte).toFixed(1)}KB`;
}

/**
 * Compiles a bundle-budget glob into a regular expression. `**` crosses path
 * separators, `*` stays within one segment and `?` matches a single character.
 */
function globToRegExp(pattern: string): RegExp {
  let source = '';
  let index = 0;

  while (index < pattern.length) {
    const character = pattern[index];
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        // `**/` also matches zero directories, so `**/*.css` matches `main.css`.
        if (pattern[index + 2] === '/') {
          source += '(?:.*/)?';
          index += 3;
        } else {
          source += '.*';
          index += 2;
        }
        continue;
      }
      source += '[^/]*';
      index += 1;
      continue;
    }
    if (character === '?') {
      source += '[^/]';
      index += 1;
      continue;
    }
    source +=
      character === undefined ? '' : character.replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`);
    index += 1;
  }

  return new RegExp(`^${source}$`);
}

export class BundleBudgetAspect implements AuditAspect {
  public readonly id = 'bundle-budget' as AspectId;
  public readonly name = 'Bundle Budget Enforcement';
  // Build output and the baseline file both live outside `context.files`, so the generic
  // result cache cannot tell whether this aspect's inputs changed.
  public readonly isResultCacheable = false;

  public async run(context: AuditContext): Promise<AspectResult> {
    const config = context.config.bundleBudget ?? {};
    const candidateDirectories = config.outputDirectories ?? defaultOutputDirectories;
    const outputDirectory = await this.findOutputDirectory(context, candidateDirectories);

    if (outputDirectory === undefined) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No build output found; bundle budgets were not evaluated.',
        details:
          `Looked for build output in: ${candidateDirectories.join(', ')}. ` +
          'Run a production build before the audit, or set "bundleBudget.outputDirectories" to the directory your build writes to.',
        issues: [
          {
            severity: 'info',
            message: 'No build output directory found, so bundle budgets could not be enforced',
            recommendation:
              'Build the project before auditing (e.g. `npm run build`) so chunk sizes can be measured against their budgets.',
          },
        ],
      };
    }

    const assets = await this.collectAssets(context, outputDirectory);
    if (assets.length === 0) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: `No JavaScript or CSS assets found in ${outputDirectory}.`,
        details: `Scanned ${outputDirectory} but found no ${assetExtensions.join('/')} assets to measure.`,
        issues: [
          {
            severity: 'info',
            message: `Build output directory '${outputDirectory}' contains no JS/CSS assets`,
            recommendation:
              'Check that "bundleBudget.outputDirectories" points at the directory the production build writes to.',
          },
        ],
      };
    }

    const budgetEntries = config.budgets ?? [];
    const groups = this.groupAssets(assets, budgetEntries);
    const totalBytes = assets.reduce((total, asset) => total + asset.bytes, 0);

    const issues: Array<AuditIssue> = [];
    let score = 100;

    score -= this.checkHardBudgets(groups, issues);
    score -= this.checkTotalBudget(totalBytes, config.totalMaxKb, issues);
    score -= this.checkUnmatchedPatterns(groups, issues);

    if (budgetEntries.length === 0) {
      issues.push({
        severity: 'info',
        message: 'No bundle budgets are configured, so only total-size regressions are enforced',
        recommendation:
          'Add "bundleBudget": { "budgets": [{ "name": "main", "pattern": "**/index-*.js", "maxKb": 250 }] } to .techauditrc.json to enforce per-route/chunk budgets.',
      });
    }

    const baselineOutcome = await this.applyBaseline(
      context,
      config.baselinePath,
      { outputDirectory, totalBytes, groups },
      config.maxRegressionPercent ?? defaultMaxRegressionPercent,
      config.shouldUpdateBaseline === true,
      issues,
    );
    score -= baselineOutcome.penalty;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, score),
      summary: this.buildSummary(issues, assets.length, totalBytes),
      details: this.buildDetails(outputDirectory, assets, totalBytes, groups, baselineOutcome.note),
      issues,
    };
  }

  private async findOutputDirectory(
    context: AuditContext,
    candidates: ReadonlyArray<string>,
  ): Promise<string | undefined> {
    for (const candidate of candidates) {
      try {
        const stats = await fs.stat(path.join(context.projectRoot, candidate));
        if (stats.isDirectory()) {
          return candidate;
        }
      } catch {
        // Not present; try the next candidate.
      }
    }
    return undefined;
  }

  private async collectAssets(
    context: AuditContext,
    outputDirectory: string,
  ): Promise<ReadonlyArray<BundleAsset>> {
    const rootPath = path.join(context.projectRoot, outputDirectory);
    const assets: Array<BundleAsset> = [];

    const walk = async (directory: string): Promise<void> => {
      let entries: ReadonlyArray<Dirent>;
      try {
        entries = await fs.readdir(directory, { withFileTypes: true });
      } catch {
        return;
      }

      for (const entry of entries) {
        const entryPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          await walk(entryPath);
          continue;
        }
        if (
          !entry.isFile() ||
          !assetExtensions.some((extension) => entry.name.endsWith(extension))
        ) {
          continue;
        }
        try {
          const stats = await fs.stat(entryPath);
          assets.push({
            relativePath: path.relative(rootPath, entryPath).split(path.sep).join('/'),
            bytes: stats.size,
          });
        } catch {
          // Unreadable file (e.g. a broken symlink); leave it out of the measurement.
        }
      }
    };

    await walk(rootPath);
    return assets.toSorted((first, second) => second.bytes - first.bytes);
  }

  private groupAssets(
    assets: ReadonlyArray<BundleAsset>,
    budgetEntries: ReadonlyArray<BundleBudgetEntry>,
  ): ReadonlyArray<BudgetGroup> {
    return budgetEntries.map((entry) => {
      const matcher = globToRegExp(entry.pattern);
      const matchedAssets = assets.filter((asset) => matcher.test(asset.relativePath));
      const label = entry.name ?? entry.pattern;
      return {
        label,
        baselineKey: `${label}::${entry.pattern}`,
        entry,
        matchedAssets,
        bytes: matchedAssets.reduce((total, asset) => total + asset.bytes, 0),
      };
    });
  }

  private checkHardBudgets(groups: ReadonlyArray<BudgetGroup>, issues: Array<AuditIssue>): number {
    let penalty = 0;

    for (const group of groups) {
      const { maxKb } = group.entry;
      if (maxKb === undefined || group.matchedAssets.length === 0) {
        continue;
      }
      const budgetBytes = maxKb * bytesPerKilobyte;
      if (group.bytes <= budgetBytes) {
        continue;
      }

      const overBy = group.bytes - budgetBytes;
      issues.push({
        severity: 'high',
        message: `Bundle budget exceeded: '${group.label}' is ${toKilobytes(group.bytes)}, over its ${maxKb.toString()}KB budget by ${toKilobytes(overBy)}`,
        recommendation: `Reduce '${group.label}' (code-split, lazy-load or drop dependencies), or raise its budget in "bundleBudget.budgets" if the growth is intended. Largest matching assets: ${this.describeAssets(group.matchedAssets)}.`,
      });
      penalty += budgetExceededPenalty;
    }

    return Math.min(penalty, maxBudgetPenalty);
  }

  private checkTotalBudget(
    totalBytes: number,
    totalMaxKb: number | undefined,
    issues: Array<AuditIssue>,
  ): number {
    if (totalMaxKb === undefined || totalBytes <= totalMaxKb * bytesPerKilobyte) {
      return 0;
    }

    const overBy = totalBytes - totalMaxKb * bytesPerKilobyte;
    issues.push({
      severity: 'high',
      message: `Total bundle budget exceeded: ${toKilobytes(totalBytes)} of assets, over the ${totalMaxKb.toString()}KB budget by ${toKilobytes(overBy)}`,
      recommendation:
        'Reduce the shipped bundle or raise "bundleBudget.totalMaxKb" if the growth is intended.',
    });

    return budgetExceededPenalty;
  }

  private checkUnmatchedPatterns(
    groups: ReadonlyArray<BudgetGroup>,
    issues: Array<AuditIssue>,
  ): number {
    let penalty = 0;

    for (const group of groups) {
      if (group.matchedAssets.length > 0) {
        continue;
      }
      issues.push({
        severity: 'low',
        message: `Bundle budget '${group.label}' matches no assets (pattern '${group.entry.pattern}')`,
        recommendation:
          'A budget that matches nothing silently enforces nothing. Update the pattern to match the built asset names (they usually contain a content hash).',
      });
      penalty += unmatchedPatternPenalty;
    }

    return Math.min(penalty, maxUnmatchedPenalty);
  }

  private async applyBaseline(
    context: AuditContext,
    baselinePath: string | undefined,
    current: {
      readonly outputDirectory: string;
      readonly totalBytes: number;
      readonly groups: ReadonlyArray<BudgetGroup>;
    },
    maxRegressionPercent: number,
    isUpdateRequested: boolean,
    issues: Array<AuditIssue>,
  ): Promise<{ readonly penalty: number; readonly note: string }> {
    const absolutePath = this.resolveBaselinePath(context, baselinePath);
    // A baseline must describe the base branch, so an update request is ignored in PR mode:
    // the committed baseline is read and compared against instead of being overwritten.
    const isUpdateAllowed = isUpdateRequested && !context.isPullRequestMode;
    const baseline = isUpdateAllowed ? undefined : await this.readBaseline(absolutePath);

    if (baseline === undefined) {
      if (context.isPullRequestMode) {
        issues.push({
          severity: 'info',
          message: 'No bundle baseline found, so size regressions could not be detected',
          recommendation: `Commit a baseline generated on the base branch (\`tech-audit --update-bundle-baseline\`) so PRs can be checked for bundle regressions.`,
        });
        return { penalty: 0, note: 'No baseline available for regression comparison.' };
      }

      const isWritten = await this.writeBaseline(absolutePath, current);
      issues.push({
        severity: 'info',
        message: isWritten
          ? `Recorded a bundle baseline at ${path.basename(absolutePath)}; future runs are compared against it`
          : `Could not write the bundle baseline to '${absolutePath}'`,
        recommendation: isWritten
          ? 'Commit the baseline file so CI can detect bundle regressions against it.'
          : 'Check that "bundleBudget.baselinePath" is writable.',
      });
      return {
        penalty: 0,
        note: isWritten
          ? `Baseline recorded at ${absolutePath}.`
          : 'Baseline could not be written.',
      };
    }

    const penalty = this.checkRegressions(baseline, current, maxRegressionPercent, issues);
    const growth = current.totalBytes - baseline.totalBytes;
    const direction = growth >= 0 ? 'up' : 'down';

    return {
      penalty,
      note: `Compared against the baseline from ${baseline.generatedAt}: total ${direction} ${toKilobytes(Math.abs(growth))}.`,
    };
  }

  private checkRegressions(
    baseline: BundleBaselineFile,
    current: {
      readonly totalBytes: number;
      readonly groups: ReadonlyArray<BudgetGroup>;
    },
    maxRegressionPercent: number,
    issues: Array<AuditIssue>,
  ): number {
    let penalty = 0;

    for (const group of current.groups) {
      const baselineBytes = baseline.groups[group.baselineKey];
      if (baselineBytes === undefined || group.matchedAssets.length === 0) {
        continue;
      }
      const allowedPercent = group.entry.maxRegressionPercent ?? maxRegressionPercent;
      if (this.isRegression(baselineBytes, group.bytes, allowedPercent)) {
        issues.push({
          severity: 'high',
          message: `Bundle regression: '${group.label}' grew from ${toKilobytes(baselineBytes)} to ${toKilobytes(group.bytes)} (+${this.formatGrowthPercent(baselineBytes, group.bytes)}, budget allows +${allowedPercent.toString()}%)`,
          recommendation: `Find what was added to '${group.label}' in this change, or refresh the baseline with \`tech-audit --update-bundle-baseline\` if the growth is intended. Largest matching assets: ${this.describeAssets(group.matchedAssets)}.`,
        });
        penalty += regressionPenalty;
      }
    }

    if (this.isRegression(baseline.totalBytes, current.totalBytes, maxRegressionPercent)) {
      issues.push({
        severity: 'high',
        message: `Bundle regression: total assets grew from ${toKilobytes(baseline.totalBytes)} to ${toKilobytes(current.totalBytes)} (+${this.formatGrowthPercent(baseline.totalBytes, current.totalBytes)}, budget allows +${maxRegressionPercent.toString()}%)`,
        recommendation:
          'Review the dependencies and code this change added, or refresh the baseline with `tech-audit --update-bundle-baseline` if the growth is intended.',
      });
      penalty += regressionPenalty;
    }

    return Math.min(penalty, maxRegressionPenaltyTotal);
  }

  private isRegression(
    baselineBytes: number,
    currentBytes: number,
    maxRegressionPercent: number,
  ): boolean {
    const growth = currentBytes - baselineBytes;
    if (growth <= minimumRegressionBytes) {
      return false;
    }
    if (baselineBytes === 0) {
      return true;
    }
    return (growth / baselineBytes) * 100 > maxRegressionPercent;
  }

  private formatGrowthPercent(baselineBytes: number, currentBytes: number): string {
    if (baselineBytes === 0) {
      return '∞%';
    }
    return `${(((currentBytes - baselineBytes) / baselineBytes) * 100).toFixed(1)}%`;
  }

  private resolveBaselinePath(context: AuditContext, baselinePath: string | undefined): string {
    const target = baselinePath ?? defaultBundleBaselineFileName;
    return path.isAbsolute(target) ? target : path.join(context.projectRoot, target);
  }

  private async readBaseline(absolutePath: string): Promise<BundleBaselineFile | undefined> {
    try {
      const content = await fs.readFile(absolutePath);
      const parsed: unknown = JSON.parse(content.toString());
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return undefined;
      }
      const baseline = parsed as BundleBaselineFile;
      // The file is user-editable JSON, so the declared types are claims, not guarantees:
      // a `groups` that is null or holds non-numbers would crash the comparison below.
      const groups: unknown = baseline.groups;
      if (!Number.isFinite(baseline.totalBytes)) {
        return undefined;
      }
      if (typeof groups !== 'object' || groups === null || Array.isArray(groups)) {
        return undefined;
      }
      if (!Object.values(groups).every((value) => Number.isFinite(value))) {
        return undefined;
      }
      return { ...baseline, groups: groups as Readonly<Record<string, number>> };
    } catch {
      return undefined;
    }
  }

  private async writeBaseline(
    absolutePath: string,
    current: {
      readonly outputDirectory: string;
      readonly totalBytes: number;
      readonly groups: ReadonlyArray<BudgetGroup>;
    },
  ): Promise<boolean> {
    const baseline: BundleBaselineFile = {
      version: 1,
      generatedAt: new Date().toISOString(),
      outputDirectory: current.outputDirectory,
      totalBytes: current.totalBytes,
      groups: Object.fromEntries(current.groups.map((group) => [group.baselineKey, group.bytes])),
    };

    try {
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, `${JSON.stringify(baseline, undefined, 2)}\n`, 'utf8');
      return true;
    } catch {
      return false;
    }
  }

  private describeAssets(assets: ReadonlyArray<BundleAsset>): string {
    return assets
      .slice(0, maxListedAssets)
      .map((asset) => `${asset.relativePath} (${toKilobytes(asset.bytes)})`)
      .join(', ');
  }

  private buildSummary(
    issues: ReadonlyArray<AuditIssue>,
    assetCount: number,
    totalBytes: number,
  ): string {
    const failures = issues.filter((issue) => issue.severity === 'high').length;
    if (failures === 0) {
      return `All bundle budgets pass: ${assetCount.toString()} asset(s), ${toKilobytes(totalBytes)} total.`;
    }
    return `${failures.toString()} bundle budget violation(s) across ${assetCount.toString()} asset(s) (${toKilobytes(totalBytes)} total).`;
  }

  private buildDetails(
    outputDirectory: string,
    assets: ReadonlyArray<BundleAsset>,
    totalBytes: number,
    groups: ReadonlyArray<BudgetGroup>,
    baselineNote: string,
  ): string {
    const parts: Array<string> = [
      `Measured ${assets.length.toString()} JS/CSS asset(s) in ${outputDirectory}, ${toKilobytes(totalBytes)} in total.`,
    ];

    if (groups.length > 0) {
      parts.push(
        `Budgets: ${groups
          .map(
            (group) =>
              `${group.label} ${toKilobytes(group.bytes)}${group.entry.maxKb === undefined ? '' : `/${group.entry.maxKb.toString()}KB`}`,
          )
          .join(', ')}.`,
      );
    }

    parts.push(`Largest assets: ${this.describeAssets(assets)}.`, baselineNote);

    return parts.join(' ');
  }
}
