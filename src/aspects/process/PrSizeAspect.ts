import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type PrSizeFileTypeWeights,
  type Severity,
} from '../../types';

type FileTypeCategory = keyof PrSizeFileTypeWeights;

interface ResolvedPrSizeConfig {
  readonly scale: number;
  readonly deletionWeight: number;
  readonly fileSpreadFactor: number;
  readonly fileTypeWeights: Required<PrSizeFileTypeWeights>;
}

interface FileChangeStats {
  readonly file: string;
  readonly added: number;
  readonly deleted: number;
  readonly category: FileTypeCategory;
  readonly weight: number;
  readonly weightedLines: number;
}

const defaultPrSizeConfig: ResolvedPrSizeConfig = {
  // Chosen so a small PR (~300 weighted lines) scores ~90 and a very large PR
  // (~4500 weighted lines) scores ~30.
  scale: 3800,
  deletionWeight: 0.3,
  fileSpreadFactor: 4,
  fileTypeWeights: {
    test: 0.25,
    storybook: 0.25,
    generated: 0.05,
    docs: 0.5,
    config: 0.5,
    source: 1,
    other: 0.75,
  },
};

const sourceExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const documentationExtensions: ReadonlyArray<string> = ['.md', '.mdx'];
const configExtensions: ReadonlyArray<string> = ['.json', '.yml', '.yaml', '.toml'];
const lockFileNames = new Set<string>(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']);

function classifyFileCategory(file: string): FileTypeCategory {
  const filename = path.basename(file).toLowerCase();
  const normalizedPath = file.replaceAll('\\', '/').toLowerCase();

  if (
    lockFileNames.has(filename) ||
    filename.endsWith('.d.ts') ||
    filename.includes('.min.') ||
    filename.includes('.bundle.') ||
    filename.endsWith('.snap') ||
    normalizedPath.includes('/__snapshots__/')
  ) {
    return 'generated';
  }

  if (filename.includes('.stories.')) {
    return 'storybook';
  }

  if (
    filename.includes('.test.') ||
    filename.includes('.spec.') ||
    filename.includes('.mock.') ||
    normalizedPath.includes('/__tests__/') ||
    normalizedPath.includes('/__mocks__/')
  ) {
    return 'test';
  }

  if (documentationExtensions.some((extension) => filename.endsWith(extension))) {
    return 'docs';
  }

  if (configExtensions.some((extension) => filename.endsWith(extension))) {
    return 'config';
  }

  if (sourceExtensions.some((extension) => filename.endsWith(extension))) {
    return 'source';
  }

  return 'other';
}

function resolveConfig(context: AuditContext): ResolvedPrSizeConfig {
  const overrides = context.config.prSize;
  if (overrides === undefined) {
    return defaultPrSizeConfig;
  }

  const weightOverrides = overrides.fileTypeWeights ?? {};
  return {
    scale: overrides.scale ?? defaultPrSizeConfig.scale,
    deletionWeight: overrides.deletionWeight ?? defaultPrSizeConfig.deletionWeight,
    fileSpreadFactor: overrides.fileSpreadFactor ?? defaultPrSizeConfig.fileSpreadFactor,
    fileTypeWeights: {
      test: weightOverrides.test ?? defaultPrSizeConfig.fileTypeWeights.test,
      storybook: weightOverrides.storybook ?? defaultPrSizeConfig.fileTypeWeights.storybook,
      generated: weightOverrides.generated ?? defaultPrSizeConfig.fileTypeWeights.generated,
      docs: weightOverrides.docs ?? defaultPrSizeConfig.fileTypeWeights.docs,
      config: weightOverrides.config ?? defaultPrSizeConfig.fileTypeWeights.config,
      source: weightOverrides.source ?? defaultPrSizeConfig.fileTypeWeights.source,
      other: weightOverrides.other ?? defaultPrSizeConfig.fileTypeWeights.other,
    },
  };
}

function countDiffLines(diff: string): { readonly added: number; readonly deleted: number } {
  let added = 0;
  let deleted = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) {
      added += 1;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      deleted += 1;
    }
  }
  return { added, deleted };
}

function severityForSize(effectiveSize: number): Severity {
  // Issues are only raised below a score of 70 (effective size ~1350 at the default scale),
  // so these thresholds are tuned to that regime: very large PRs are flagged as high.
  if (effectiveSize > 3400) {
    return 'high';
  }
  if (effectiveSize > 2000) {
    return 'medium';
  }
  return 'low';
}

function sizeLabelForScore(score: number): string {
  if (score >= 80) {
    return 'small';
  }
  if (score >= 50) {
    return 'moderate';
  }
  return 'large';
}

function toRelativeLabel(file: string): string {
  const normalized = file.replaceAll('\\', '/');
  const parts = normalized.split('/');
  return parts.slice(-2).join('/');
}

async function collectStats(
  context: AuditContext,
  changedFiles: ReadonlyArray<string>,
  config: ResolvedPrSizeConfig,
): Promise<ReadonlyArray<FileChangeStats>> {
  const stats: Array<FileChangeStats> = [];

  for (const file of changedFiles) {
    try {
      const diff = await context.getDiff(file);
      const { added, deleted } = countDiffLines(diff);
      const category = classifyFileCategory(file);
      const weight = config.fileTypeWeights[category];
      const effectiveLines = added + config.deletionWeight * deleted;
      const weightedLines = effectiveLines * weight;
      stats.push({ file, added, deleted, category, weight, weightedLines });
    } catch {
      // Ignore diff read errors for individual files.
    }
  }

  return stats;
}

function buildIssues(
  stats: ReadonlyArray<FileChangeStats>,
  effectiveSize: number,
  score: number,
): ReadonlyArray<AuditIssue> {
  if (score >= 70) {
    return [];
  }

  const topContributors = [...stats]
    .toSorted((first, second) => second.weightedLines - first.weightedLines)
    .slice(0, 3)
    .filter((stat) => stat.weightedLines > 0);

  const contributorText = topContributors
    .map(
      (stat) =>
        `${toRelativeLabel(stat.file)} (${Math.round(stat.weightedLines).toString()} weighted lines)`,
    )
    .join(', ');

  const severity = severityForSize(effectiveSize);

  return [
    {
      severity,
      message: `This PR is large/complex (weighted size ${Math.round(effectiveSize).toString()}, ${stats.length.toString()} changed files). Large PRs are harder to review.`,
      recommendation:
        topContributors.length > 0
          ? `Consider splitting this PR into smaller, focused changes. Biggest contributors: ${contributorText}.`
          : 'Consider splitting this PR into smaller, focused changes.',
    },
  ];
}

function buildSummary(
  stats: ReadonlyArray<FileChangeStats>,
  effectiveSize: number,
  score: number,
): string {
  const totalAdded = stats.reduce((sum, stat) => sum + stat.added, 0);
  const totalDeleted = stats.reduce((sum, stat) => sum + stat.deleted, 0);
  const sizeLabel = sizeLabelForScore(score);

  return `${sizeLabel} PR: ${stats.length.toString()} files changed (+${totalAdded.toString()} / -${totalDeleted.toString()}), weighted size ${Math.round(effectiveSize).toString()}.`;
}

function buildDetails(
  stats: ReadonlyArray<FileChangeStats>,
  totalWeightedLines: number,
  fileSpread: number,
  effectiveSize: number,
): string {
  const byCategory = new Map<FileTypeCategory, number>();
  for (const stat of stats) {
    byCategory.set(stat.category, (byCategory.get(stat.category) ?? 0) + stat.weightedLines);
  }

  const categoryBreakdown = [...byCategory.entries()]
    .filter(([, weighted]) => weighted > 0)
    .toSorted(([, first], [, second]) => second - first)
    .map(([category, weighted]) => `${category}: ${Math.round(weighted).toString()}`)
    .join(', ');

  return (
    `Weighted change volume by file type — ${categoryBreakdown || 'none'}. ` +
    `Total weighted lines: ${Math.round(totalWeightedLines).toString()}, ` +
    `file spread: ${fileSpread.toString()} files. ` +
    `Effective size (weighted lines + spread): ${Math.round(effectiveSize).toString()}. ` +
    `Deletions and test/storybook/generated files are weighted lower than source code.`
  );
}

export class PrSizeAspect implements AuditAspect {
  public readonly id = 'pr-size' as AspectId;
  public readonly name = 'PR Size & Complexity (PR)';

  public async run(context: AuditContext): Promise<AspectResult> {
    if (!context.isPullRequestMode) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'PR size check is only applicable in PR mode.',
        details: 'Skipped — not in PR mode.',
        issues: [],
      };
    }

    const config = resolveConfig(context);
    const changedFiles = await context.getChangedFiles();

    if (changedFiles.length === 0) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No changed files detected in this PR.',
        details: 'No diff was found between the base and head refs.',
        issues: [],
      };
    }

    const stats = await collectStats(context, changedFiles, config);

    const totalWeightedLines = stats.reduce((sum, stat) => sum + stat.weightedLines, 0);
    const fileSpread = stats.length;
    const effectiveSize = totalWeightedLines + config.fileSpreadFactor * fileSpread;

    const score = Math.round(100 * Math.exp(-effectiveSize / config.scale));

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary: buildSummary(stats, effectiveSize, score),
      details: buildDetails(stats, totalWeightedLines, fileSpread, effectiveSize),
      issues: buildIssues(stats, effectiveSize, score),
    };
  }
}
