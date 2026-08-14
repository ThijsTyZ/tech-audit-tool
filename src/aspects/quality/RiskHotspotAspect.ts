import { SyntaxKind, type SourceFile } from 'ts-morph';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { calculateDensityScore } from '../../utils/aspectScoring';
import { disposeSourceFile, parseSourceFile } from '../../utils/astParser';
import { createGitignoreFilter, fileFilters, toRelativePosixPath } from '../../utils/fileFilters';

const sourceExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.js', '.jsx'];
const churnLookbackDays = 180;
const maxCommitsToScan = 2000;
const maxHotspotsToReport = 15;

// Nodes that each introduce an additional path through a file, used as a
// lightweight, file-level cyclomatic-complexity proxy (no type information,
// no per-function breakdown — just enough to rank files against each other).
const decisionNodeKinds: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.IfStatement,
  SyntaxKind.ForStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.ForOfStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
  SyntaxKind.CaseClause,
  SyntaxKind.CatchClause,
  SyntaxKind.ConditionalExpression,
]);

interface FileMetric {
  readonly filePath: string;
  readonly churn: number;
  readonly complexity: number;
}

interface HotspotEntry extends FileMetric {
  readonly churnRank: number;
  readonly complexityRank: number;
  readonly riskScore: number;
}

function calculateFileComplexity(sourceFile: SourceFile): number {
  let complexity = 1;

  sourceFile.forEachDescendant((node) => {
    if (decisionNodeKinds.has(node.getKind())) {
      complexity += 1;
      return;
    }

    if (node.getKind() === SyntaxKind.BinaryExpression) {
      const operatorText = node
        .asKindOrThrow(SyntaxKind.BinaryExpression)
        .getOperatorToken()
        .getText();
      if (operatorText === '&&' || operatorText === '||' || operatorText === '??') {
        complexity += 1;
      }
    }
  });

  return complexity;
}

/**
 * Ranks each value's position within the set as a 0-1 percentile (average
 * rank on ties), so churn (commit counts) and complexity (decision points)
 * can be compared on the same scale despite having unrelated units.
 */
function computePercentileRanks(values: ReadonlyArray<number>): ReadonlyArray<number> {
  const count = values.length;
  if (count <= 1) {
    return values.map(() => 0.5);
  }

  const sorted = values.toSorted((first, second) => first - second);
  const rankByValue = new Map<number, number>();
  let index = 0;
  while (index < count) {
    const currentValue = sorted[index];
    if (currentValue === undefined) break;
    let endIndex = index;
    while (endIndex + 1 < count && sorted[endIndex + 1] === currentValue) {
      endIndex += 1;
    }
    rankByValue.set(currentValue, (index + endIndex) / 2 / (count - 1));
    index = endIndex + 1;
  }

  return values.map((value) => rankByValue.get(value) ?? 0.5);
}

function severityForRiskScore(riskScore: number): Severity {
  if (riskScore >= 0.7) return 'critical';
  if (riskScore >= 0.5) return 'high';
  if (riskScore >= 0.35) return 'medium';
  return 'low';
}

/**
 * Full project file list, deliberately ignoring PR mode (unlike
 * `filterSourceFiles`): churn and complexity are ranked by percentile against
 * the whole codebase, which needs the full file set even when auditing a PR.
 */
async function getProjectSourceFiles(context: AuditContext): Promise<ReadonlyArray<string>> {
  const gitignoreFilter = await createGitignoreFilter(context);
  return context.files.filter((file) => {
    const relativePosixPath = toRelativePosixPath(file, context.projectRoot);
    return (
      !gitignoreFilter.ignores(relativePosixPath) &&
      sourceExtensions.some((extension) => file.endsWith(extension)) &&
      fileFilters.isSourceFile(file)
    );
  });
}

/**
 * Counts commits touching each known source file over the lookback window.
 * `git log --name-only` reports paths relative to the repo root — the
 * monorepo root in a workspace — so they're re-rooted to the project before
 * being matched against `knownFiles`.
 */
async function getChurnByFile(
  context: AuditContext,
  knownFiles: ReadonlySet<string>,
): Promise<ReadonlyMap<string, number>> {
  const gitRoot = context.monorepoRoot ?? context.projectRoot;
  const subProjectPrefix = toRelativePosixPath(context.projectRoot, gitRoot);

  const output = await context.execCommandWithArgs('git', [
    'log',
    '-n',
    maxCommitsToScan.toString(),
    `--since=${churnLookbackDays.toString()} days ago`,
    '--name-only',
    '--pretty=format:',
  ]);

  const churnByFile = new Map<string, number>();

  for (const rawLine of output.split('\n')) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine) continue;

    let projectRelativePath: string | undefined = trimmedLine;
    if (subProjectPrefix !== '') {
      projectRelativePath = trimmedLine.startsWith(`${subProjectPrefix}/`)
        ? trimmedLine.slice(subProjectPrefix.length + 1)
        : undefined;
    }

    if (projectRelativePath === undefined || !knownFiles.has(projectRelativePath)) continue;

    churnByFile.set(projectRelativePath, (churnByFile.get(projectRelativePath) ?? 0) + 1);
  }

  return churnByFile;
}

function buildHotspotTable(hotspots: ReadonlyArray<HotspotEntry>): string {
  const header = '| Rank | File | Churn (commits) | Complexity | Risk |\n|---|---|---|---|---|';
  const rows = hotspots.map(
    (hotspot, index) =>
      `| ${(index + 1).toString()} | \`${hotspot.filePath}\` | ${hotspot.churn.toString()} | ${hotspot.complexity.toString()} | ${(hotspot.riskScore * 100).toFixed(0)}% |`,
  );
  return [header, ...rows].join('\n');
}

export class RiskHotspotAspect implements AuditAspect {
  public readonly id = 'risk-hotspot-map' as AspectId;
  public readonly name = 'Risk Hotspot Map';

  public async run(context: AuditContext): Promise<AspectResult> {
    const sourceFiles = await getProjectSourceFiles(context);
    if (sourceFiles.length === 0) {
      return this.neutralResult('No source files found to analyze.', '');
    }

    const knownFiles = new Set(
      sourceFiles.map((file) => toRelativePosixPath(file, context.projectRoot)),
    );
    const churnByFile = await getChurnByFile(context, knownFiles);
    if (churnByFile.size === 0) {
      return this.neutralResult(
        'No git churn data available.',
        'Could not compute file churn from `git log` — outside a git repository, or no commits touched tracked source files in the lookback window.',
      );
    }

    const fileMetrics: Array<FileMetric> = [];
    for (const file of sourceFiles) {
      const relativePath = toRelativePosixPath(file, context.projectRoot);
      try {
        const content = await context.readFile(file);
        const sourceFile = parseSourceFile(relativePath, content);
        if (!sourceFile) continue;
        try {
          fileMetrics.push({
            filePath: relativePath,
            churn: churnByFile.get(relativePath) ?? 0,
            complexity: calculateFileComplexity(sourceFile),
          });
        } finally {
          disposeSourceFile(sourceFile);
        }
      } catch {
        // Ignore read/parse errors
      }
    }

    const churnRanks = computePercentileRanks(fileMetrics.map((metric) => metric.churn));
    const complexityRanks = computePercentileRanks(fileMetrics.map((metric) => metric.complexity));

    const hotspots: Array<HotspotEntry> = fileMetrics
      .map((metric, index) => ({
        ...metric,
        churnRank: churnRanks[index] ?? 0,
        complexityRank: complexityRanks[index] ?? 0,
      }))
      .map((metric) => ({ ...metric, riskScore: metric.churnRank * metric.complexityRank }))
      .filter((metric) => metric.churnRank > 0.5 && metric.complexityRank > 0.5)
      .toSorted((first, second) => second.riskScore - first.riskScore)
      .slice(0, maxHotspotsToReport);

    const issues: Array<AuditIssue> = hotspots.map((hotspot) => ({
      severity: severityForRiskScore(hotspot.riskScore),
      message: `Risk hotspot: changed ${hotspot.churn.toString()} time(s) in the last ${churnLookbackDays.toString()} days and has a complexity score of ${hotspot.complexity.toString()} — both above the project median.`,
      filePath: hotspot.filePath,
      recommendation:
        'Prioritize test coverage and extra review scrutiny here, or refactor to reduce complexity before more changes accumulate.',
    }));

    const score = calculateDensityScore(issues, fileMetrics.length);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        hotspots.length > 0
          ? `Found ${hotspots.length.toString()} risk hotspot(s): file(s) that are both frequently changed and highly complex.`
          : 'No risk hotspots found — no file is both above-median in churn and above-median in complexity.',
      details:
        hotspots.length > 0
          ? `Churn measured over the last ${churnLookbackDays.toString()} days across ${fileMetrics.length.toString()} analyzed source file(s); complexity is a per-file cyclomatic-complexity proxy (decision points + short-circuit operators).\n\n${buildHotspotTable(hotspots)}`
          : `Churn measured over the last ${churnLookbackDays.toString()} days across ${fileMetrics.length.toString()} analyzed source file(s).`,
      issues,
    };
  }

  private neutralResult(summary: string, details: string): AspectResult {
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: 100,
      summary,
      details,
      issues: [],
    };
  }
}
