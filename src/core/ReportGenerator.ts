import {
  type AiUsageReport,
  type AiUsageTotals,
  type AuditConfig,
  type AuditResult,
  type Confidence,
  type Severity,
  type AspectResult,
  type AspectId,
  type AuditIssue,
  type AuditCategory,
  type TechDebtEstimate,
} from '../types';
import { formatConsensusNote } from './AiConsensus';
import { describeCacheReuse, formatCount, formatUsd } from './AiUsageTracker';
import { formatSamplingNote } from './LargeRepository';
import { type AspectDelta, type ScoreComparison } from './ScoreHistory';
import { formatCost } from './TechDebt';
import {
  describeTypeSafetyCounts,
  formatSignedCount,
  isTypeSafetyRegression,
  typeSafetyLabels,
} from './TypeSafetyTrend';
import { describeCoverageGaps, isCoverageIncomplete } from '../utils/aiStructuredResponse';
import { formatInlineCode } from '../utils/markdownCode';
import { describePullRequestDiffBase } from '../utils/pullRequestDiffBase';
import { formatCacheAge } from '../utils/resultCache';

/** One table row of the AI usage section: calls, tokens and estimated cost. */
function formatAiUsageRow(
  label: string,
  usage: AiUsageTotals,
  models: string,
  suffix = '',
): string {
  return `| ${label}${suffix} | ${models} | ${formatCount(usage.callCount)} | ${formatCount(usage.inputTokens)} | ${formatCount(usage.outputTokens)} | ${formatCount(usage.cacheReadInputTokens)} / ${formatCount(usage.cacheWriteInputTokens)} | ${formatUsd(usage.estimatedCostUsd)} |`;
}

/** The models that answered, as inline code; a dash when the service did not report one. */
function formatModels(models: ReadonlyArray<string>): string {
  return models.length === 0 ? '—' : models.map((model) => formatInlineCode(model)).join(', ');
}

export const reportGenerator = {
  generateMarkdown(
    result: AuditResult,
    config?: AuditConfig,
    aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
    scoreComparison?: ScoreComparison,
    issuesOnly = false,
  ): string {
    const prBadge = result.isPullRequestMode ? ' **[PR Review Mode]**' : '';
    const lines: Array<string> = [`# Tech Audit Report: ${result.projectName}${prBadge}`];

    // Issues-only mode: skip all non-issue sections and render just the issues, but still say
    // which aspects did not run: without them, "No issues found." would hide a partial audit.
    if (issuesOnly) {
      this.addPullRequestDiffBase(lines, result);
      this.addFailedAspectsSection(lines, result);
      this.addSkippedAspectsSection(lines, result);
      this.addIssuesOnlySection(lines, result);
      return lines.join('\n');
    }

    // Header

    // Date (Handling potential local ISO string without Z)
    const dateDisplay = result.timestamp.endsWith('Z')
      ? new Date(result.timestamp).toLocaleString()
      : result.timestamp.replace('T', ' ').split('.', 1)[0];

    lines.push(
      `**Date:** ${dateDisplay}`,
      `**Overall Score:** ${result.overallScore.toString()}/100`,
    );
    this.addPullRequestDiffBase(lines, result);
    lines.push('');

    // Aspects that threw or timed out, and aspects that did not run (e.g. Docker
    // unavailable); neither is part of the score
    this.addFailedAspectsSection(lines, result);
    this.addSkippedAspectsSection(lines, result);
    this.addCachedAspectsSection(lines, result);

    // Trend comparison
    if (scoreComparison !== undefined) {
      this.addTrendSection(lines, scoreComparison);
    }

    // Executive Summary
    if (result.productionReadiness !== undefined) {
      this.addExecutiveSummary(lines, result);
    }

    // Quality budget
    if (result.qualityDebt !== undefined) {
      this.addQualityBudgetSection(lines, result.qualityDebt, config?.gate?.budget);
    }

    // Type-safety change the PR makes
    this.addPullRequestTypeSafetySection(lines, result);

    // Tech debt in time / money
    if (result.techDebt !== undefined) {
      this.addTechDebtSection(lines, result.techDebt, scoreComparison);
    }

    // AI tokens and estimated cost per aspect
    if (result.aiUsage !== undefined) {
      this.addAiUsageSection(lines, result.aiUsage);
    }

    // Anonymous peer benchmark
    if (result.benchmark !== undefined) {
      this.addPeerBenchmarkSection(lines, result);
    }

    // Threshold warnings
    if (config?.thresholds !== undefined) {
      this.addThresholdWarnings(lines, result, config.thresholds, aspectCategories);
    }

    // Before-Production Checklist
    this.addBeforeProductionChecklist(lines, result, aspectCategories);

    // Roadmap
    this.addRoadmap(lines, result, aspectCategories);

    // Summary Table
    this.addSummaryTable(lines, result.aspects);

    // Detailed Results
    lines.push('## Detailed Results');
    for (const aspect of result.aspects) {
      this.addAspectSection(lines, aspect);
    }

    // Files Scanned
    this.addFilesScannedSection(lines, result);

    return lines.join('\n');
  },

  addIssuesOnlySection(lines: Array<string>, result: AuditResult): void {
    const aspectsWithIssues = result.aspects.filter((aspect) => aspect.issues.length > 0);

    if (aspectsWithIssues.length === 0) {
      lines.push('No issues found.', '');
      return;
    }

    lines.push('## Issues', '');
    for (const aspect of aspectsWithIssues) {
      lines.push(`### ${aspect.aspectName}`);
      for (const issue of aspect.issues) {
        this.addIssueItem(lines, issue);
      }
      lines.push('');
    }
  },

  addExecutiveSummary(lines: Array<string>, result: AuditResult): void {
    const readiness = result.productionReadiness;
    if (readiness === undefined) {
      return;
    }
    lines.push(
      '## Executive Summary',
      '',
      `**Production Readiness:** ${readiness.level.toString()}/10 — ${readiness.label}`,
      '',
    );

    if (readiness.blockers.length > 0) {
      lines.push('**Blockers:**');
      for (const blocker of readiness.blockers) {
        lines.push(`- ${blocker}`);
      }
      lines.push('');
    }

    if (readiness.mustFixCount > 0) {
      lines.push(
        `This project has **${readiness.mustFixCount.toString()} critical/high issues** that must be resolved before production deployment.`,
      );
    }
    if (readiness.shouldImproveCount > 0) {
      lines.push(
        `There are **${readiness.shouldImproveCount.toString()} medium-severity issues** that should be improved.`,
      );
    }
    lines.push('');

    // Top 5 most impactful issues
    const allIssues = result.aspects.flatMap((aspect) =>
      aspect.issues.map((issue) => ({ aspectName: aspect.aspectName, issue })),
    );
    const severityOrder: Record<string, number> = {
      critical: 0,
      high: 1,
      medium: 2,
      low: 3,
      info: 4,
    };
    const topIssues = allIssues
      .toSorted(
        (a, b) => (severityOrder[a.issue.severity] ?? 4) - (severityOrder[b.issue.severity] ?? 4),
      )
      .slice(0, 5);

    if (topIssues.length > 0) {
      lines.push('**Top Issues:**');
      for (const entry of topIssues) {
        const icon = this.getSeverityIcon(entry.issue.severity);
        lines.push(
          `- ${icon} **[${entry.issue.severity.toUpperCase()}]** ${entry.issue.message} _(${entry.aspectName})_`,
        );
      }
      lines.push('');
    }
  },

  addBeforeProductionChecklist(
    lines: Array<string>,
    result: AuditResult,
    aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
  ): void {
    const criticalAndHighIssues = result.aspects.flatMap((aspect) =>
      aspect.issues
        .filter((issue) => issue.severity === 'critical' || issue.severity === 'high')
        .map((issue) => ({
          category: aspectCategories?.get(aspect.aspectId) ?? 'quality',
          aspectName: aspect.aspectName,
          issue,
        })),
    );

    if (criticalAndHighIssues.length === 0) {
      return;
    }

    lines.push('## Before-Production Checklist', '');

    const byCategory = new Map<string, typeof criticalAndHighIssues>();
    for (const entry of criticalAndHighIssues) {
      const group = byCategory.get(entry.category) ?? [];
      group.push(entry);
      byCategory.set(entry.category, group);
    }

    for (const [category, entries] of byCategory) {
      lines.push(`### ${category.charAt(0).toUpperCase() + category.slice(1)}`, '');
      for (const entry of entries) {
        const lineSuffix = entry.issue.line === undefined ? '' : `:${entry.issue.line.toString()}`;
        const fileRef = entry.issue.filePath
          ? ` (${formatInlineCode(`${entry.issue.filePath}${lineSuffix}`)})`
          : '';
        lines.push(`- [ ] ${entry.issue.message}${fileRef}`);
      }
      lines.push('');
    }
  },

  addRoadmap(
    lines: Array<string>,
    result: AuditResult,
    aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
  ): void {
    const allIssues = result.aspects.flatMap((aspect) =>
      aspect.issues.map((issue) => ({
        category: aspectCategories?.get(aspect.aspectId) ?? 'quality',
        aspectName: aspect.aspectName,
        issue,
      })),
    );

    if (allIssues.length === 0) {
      return;
    }

    const beforeProduction = allIssues.filter(
      (entry) => entry.issue.severity === 'critical' || entry.issue.severity === 'high',
    );
    const nextSprint = allIssues.filter((entry) => entry.issue.severity === 'medium');
    const longTerm = allIssues.filter(
      (entry) => entry.issue.severity === 'low' || entry.issue.severity === 'info',
    );

    lines.push('## Roadmap', '');

    if (beforeProduction.length > 0) {
      lines.push(`### Before Production (${beforeProduction.length.toString()} issues)`, '');
      for (const entry of beforeProduction.slice(0, 10)) {
        lines.push(
          `- **[${entry.issue.severity.toUpperCase()}]** ${entry.issue.message} _(${entry.aspectName})_`,
        );
      }
      if (beforeProduction.length > 10) {
        lines.push(`- _... and ${(beforeProduction.length - 10).toString()} more_`);
      }
      lines.push('');
    }

    if (nextSprint.length > 0) {
      lines.push(`### Next Sprint (${nextSprint.length.toString()} issues)`, '');
      for (const entry of nextSprint.slice(0, 10)) {
        lines.push(
          `- **[${entry.issue.severity.toUpperCase()}]** ${entry.issue.message} _(${entry.aspectName})_`,
        );
      }
      if (nextSprint.length > 10) {
        lines.push(`- _... and ${(nextSprint.length - 10).toString()} more_`);
      }
      lines.push('');
    }

    if (longTerm.length > 0) {
      lines.push(`### Long-term (${longTerm.length.toString()} issues)`, '');
      for (const entry of longTerm.slice(0, 10)) {
        lines.push(
          `- **[${entry.issue.severity.toUpperCase()}]** ${entry.issue.message} _(${entry.aspectName})_`,
        );
      }
      if (longTerm.length > 10) {
        lines.push(`- _... and ${(longTerm.length - 10).toString()} more_`);
      }
      lines.push('');
    }
  },

  addPullRequestTypeSafetySection(lines: Array<string>, result: AuditResult): void {
    const delta = result.typeSafetyDelta;
    if (delta === undefined) return;
    lines.push('## 🛡️ Type Safety Change', '');
    if (isTypeSafetyRegression(delta)) {
      lines.push(
        `> ⚠️ **Type-safety regression:** this change adds ${describeTypeSafetyCounts(delta)} (added minus removed lines).`,
        '',
      );
    } else {
      lines.push(
        `This change does not add type-safety escapes: ${describeTypeSafetyCounts(delta)}.`,
        '',
      );
    }
  },

  addQualityBudgetSection(
    lines: Array<string>,
    qualityDebt: NonNullable<AuditResult['qualityDebt']>,
    budget: NonNullable<AuditConfig['gate']>['budget'],
  ): void {
    lines.push('## 💰 Quality Budget', '');

    let overallLine: string;
    if (budget?.overall === undefined) {
      overallLine = `**Overall debt:** ${qualityDebt.overall.toString()} (no budget configured)`;
    } else {
      const overSuffix = qualityDebt.overall > budget.overall ? ' ⚠️ over budget' : '';
      overallLine = `**Overall debt:** ${qualityDebt.overall.toString()} / ${budget.overall.toString()}${overSuffix}`;
    }
    lines.push(overallLine, '');

    const categories = Object.keys(qualityDebt.byCategory).toSorted((a, b) => a.localeCompare(b));
    if (categories.length > 0) {
      lines.push('| Category | Debt | Budget |', '|---|---|---|');
      for (const category of categories) {
        const debt = qualityDebt.byCategory[category as AuditCategory] ?? 0;
        const categoryBudget = budget?.categories?.[category as AuditCategory];
        const budgetDisplay = categoryBudget === undefined ? '—' : categoryBudget.toString();
        const isOverBudget = categoryBudget !== undefined && debt > categoryBudget;
        lines.push(
          `| ${category} | ${debt.toString()}${isOverBudget ? ' ⚠️' : ''} | ${budgetDisplay} |`,
        );
      }
      lines.push('');
    }
  },

  addPeerBenchmarkSection(lines: Array<string>, result: AuditResult): void {
    const benchmark = result.benchmark;
    if (benchmark === undefined) return;

    const cohortLabel = benchmark.isFallbackCohort
      ? `all projects (${benchmark.cohortSize.toString()}; your framework/size cohort is still too small)`
      : `${benchmark.cohort} (${benchmark.cohortSize.toString()} projects)`;
    const overallLine =
      benchmark.overallPercentile === undefined
        ? '**Overall:** not enough peers ran the same aspects yet'
        : `**Overall:** ${benchmark.overallPercentile.toString()}th percentile ` +
          '(unweighted mean of your benchmarked aspects, vs. peers that ran the same aspects)';
    lines.push('## 📊 Peer Benchmark', '', `**Cohort:** ${cohortLabel}`, overallLine, '');

    const rankedAspects = result.aspects.flatMap((aspect) => {
      const percentile = benchmark.aspectPercentiles[aspect.aspectId];
      return percentile === undefined ? [] : [{ name: aspect.aspectName, percentile }];
    });
    if (rankedAspects.length > 0) {
      lines.push('| Aspect | Percentile |', '|---|---|');
      for (const { name, percentile } of rankedAspects.toSorted(
        (a, b) => a.percentile - b.percentile,
      )) {
        lines.push(`| ${name} | ${percentile.toString()} |`);
      }
      lines.push(
        '',
        '_Percentile = share of peer projects scoring lower (ties count half). Lowest first: these are where peers do better._',
        '',
      );
    }
  },

  addTechDebtSection(
    lines: Array<string>,
    techDebt: TechDebtEstimate,
    scoreComparison?: ScoreComparison,
  ): void {
    const section: Array<string> = [
      '## 🧮 Tech Debt',
      '',
      `**Estimated remediation effort:** ${techDebt.totalHours.toString()} hours ` +
        `≈ ${formatCost(techDebt.totalCost, techDebt.currency)} ` +
        `(at ${formatCost(techDebt.hourlyRate, techDebt.currency)}/hour, ${techDebt.issueCount.toString()} issues)`,
    ];

    if (scoreComparison?.techDebtHoursDelta !== undefined) {
      const delta = scoreComparison.techDebtHoursDelta;
      let trendText: string;
      if (delta > 0) {
        trendText = `▲ ${delta.toString()} hours added since last audit`;
      } else if (delta < 0) {
        trendText = `▼ ${Math.abs(delta).toString()} hours paid down since last audit`;
      } else {
        trendText = 'unchanged since last audit';
      }
      section.push(`**Trend:** ${trendText}`);
    }
    section.push('');

    const severityRows: ReadonlyArray<Severity> = ['critical', 'high', 'medium', 'low', 'info'];
    const shownSeverities = severityRows.filter(
      (severity) => (techDebt.hoursBySeverity[severity] ?? 0) > 0,
    );
    if (shownSeverities.length > 0) {
      section.push('| Severity | Hours |', '|---|---|');
      for (const severity of shownSeverities) {
        section.push(`| ${severity} | ${(techDebt.hoursBySeverity[severity] ?? 0).toString()} |`);
      }
      section.push('');
    }

    const categories = Object.keys(techDebt.hoursByCategory).toSorted((a, b) => a.localeCompare(b));
    if (categories.length > 0) {
      const parts = categories.map(
        (category) =>
          `${category} ${(techDebt.hoursByCategory[category as AuditCategory] ?? 0).toString()}h`,
      );
      section.push(`**By category:** ${parts.join(' · ')}`, '');
    }

    lines.push(...section);
  },

  addThresholdWarnings(
    lines: Array<string>,
    result: AuditResult,
    thresholds: NonNullable<AuditConfig['thresholds']>,
    aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
  ): void {
    const warnings: Array<string> = [];

    if (thresholds.overall !== undefined && result.overallScore < thresholds.overall) {
      warnings.push(
        `⚠️ Overall score (${result.overallScore.toString()}) is below the configured threshold (${thresholds.overall.toString()})`,
      );
    }

    if (thresholds.critical !== undefined && aspectCategories !== undefined) {
      for (const aspect of result.aspects) {
        const aspectCategory = aspectCategories.get(aspect.aspectId);
        if (aspectCategory === undefined) {
          continue;
        }
        const threshold = thresholds.critical[aspectCategory];
        if (threshold !== undefined && aspect.score < threshold) {
          warnings.push(
            `⚠️ ${aspect.aspectName} score (${aspect.score.toString()}) is below the critical threshold for ${aspectCategory} (${threshold.toString()})`,
          );
        }
      }
    }

    if (warnings.length > 0) {
      lines.push('## ⚠️ Threshold Warnings', '');
      for (const warning of warnings) {
        lines.push(`- ${warning}`);
      }
      lines.push('');
    }
  },

  addTrendSection(lines: Array<string>, comparison: ScoreComparison): void {
    lines.push('## 📈 Score Trend', '');

    if (comparison.overallDelta !== undefined && comparison.previousOverallScore !== undefined) {
      const sign = comparison.overallDelta > 0 ? '+' : '';
      lines.push(
        `**Previous Overall Score:** ${comparison.previousOverallScore.toString()}/100`,
        `**Score Change:** ${sign}${comparison.overallDelta.toString()} points`,
        '',
      );
    }

    if (comparison.isRegression) {
      lines.push(
        `> ⚠️ **Regression Warning:** Overall score dropped by ${Math.abs(comparison.overallDelta ?? 0).toString()} points (threshold: ${comparison.regressionThreshold.toString()})`,
        '',
      );
    }

    if (comparison.typeSafetyTrend !== undefined) {
      lines.push(
        '### 🛡️ Type Safety',
        '',
        '| Metric | Previous | Current | Change |',
        '|---|---|---|---|',
      );
      for (const entry of comparison.typeSafetyTrend) {
        let icon = '➡️';
        if (entry.delta > 0) icon = '📈 ⚠️';
        else if (entry.delta < 0) icon = '📉';
        lines.push(
          `| ${typeSafetyLabels[entry.metric]} | ${entry.previous.toString()} | ${entry.current.toString()} | ${formatSignedCount(entry.delta)} ${icon} |`,
        );
      }
      lines.push('');
    }

    const hasDeltas = comparison.aspectDeltas.length > 0;
    if (hasDeltas) {
      lines.push('| Aspect | Score | Delta | Status |', '|---|---|---|---|');
      for (const delta of comparison.aspectDeltas) {
        const deltaText = this.formatDeltaText(delta.delta, delta.status);
        const statusIcon = this.getDeltaStatusIcon(delta.status);
        lines.push(
          `| ${delta.aspectName} | ${delta.currentScore.toString()}/100 | ${deltaText} | ${statusIcon} |`,
        );
      }
      lines.push('');
    }
  },

  formatDeltaText(delta: number | undefined, status: AspectDelta['status']): string {
    if (status === 'new') {
      return '🆕 new';
    }
    if (status === 'removed') {
      return '🗑️ removed';
    }
    if (delta === undefined || delta === 0) {
      return '0';
    }
    const sign = delta > 0 ? '+' : '';
    return `${sign}${delta.toString()}`;
  },

  getDeltaStatusIcon(status: AspectDelta['status']): string {
    switch (status) {
      case 'improved': {
        return '📈';
      }
      case 'declined': {
        return '📉';
      }
      case 'unchanged': {
        return '➡️';
      }
      case 'new': {
        return '🆕';
      }
      case 'removed': {
        return '🗑️';
      }
      default: {
        return '';
      }
    }
  },

  addSummaryTable(lines: Array<string>, aspects: ReadonlyArray<AspectResult>): void {
    lines.push('## Summary', '| Aspect | Score | Issues |', '|---|---|---|');
    for (const aspect of aspects) {
      lines.push(
        `| ${aspect.aspectName}${aspect.sampling === undefined ? '' : ' (sampled)'} | ${aspect.score.toString()}/100 | ${aspect.issues.length.toString()} |`,
      );
    }
    lines.push('');
  },

  addAspectSection(lines: Array<string>, aspect: AspectResult): void {
    lines.push(`### ${aspect.aspectName} (${aspect.score.toString()}/100)`, aspect.summary, '');

    const coverageGaps = describeCoverageGaps(aspect.aiCoverage);
    if (coverageGaps !== undefined) {
      const label = isCoverageIncomplete(aspect.aiCoverage)
        ? 'Partial AI analysis'
        : 'AI response check';
      lines.push(`> ⚠️ **${label}:** ${coverageGaps}`, '');
    }
    if (aspect.sampling !== undefined) {
      lines.push(`> ℹ️ **${formatSamplingNote(aspect.sampling)}**`, '');
    }

    if (aspect.details) {
      lines.push('**Details:**', aspect.details, '');
    }

    if (aspect.issues.length > 0) {
      lines.push('#### Issues');
      for (const issue of aspect.issues) {
        this.addIssueItem(lines, issue);
      }
      lines.push('');
    }
    lines.push('---', '');
  },

  addIssueItem(lines: Array<string>, issue: AuditIssue): void {
    const icon = this.getSeverityIcon(issue.severity);
    const confidence = this.formatConfidenceBadge(issue.confidence);
    lines.push(
      `- ${icon} **[${issue.severity.toUpperCase()}]**${confidence} ${issue.message}${formatConsensusNote(issue)}`,
    );

    if (issue.filePath) {
      const lineSuffix = issue.line === undefined ? '' : `:${issue.line.toString()}`;
      lines.push(`  - File: ${formatInlineCode(issue.filePath)}${lineSuffix}`);
    }

    if (issue.snippet) {
      lines.push(`  - Snippet: ${formatInlineCode(issue.snippet.trim())}`);
    }

    if (issue.details) {
      // Indent details for better readability
      const indentedDetails = issue.details
        .split('\n')
        .map((line: string) => `    ${line}`)
        .join('\n');
      lines.push(`  - Details:\n${indentedDetails}`);
    }

    if (issue.recommendation) {
      lines.push(`  - Recommendation: ${issue.recommendation}`);
    }
  },

  addAiUsageSection(lines: Array<string>, aiUsage: AiUsageReport): void {
    lines.push('## 🤖 AI Usage', '');
    if (aiUsage.aspects.length > 0) {
      lines.push(
        '| Aspect | Models | Calls | Input tokens | Output tokens | Cache read / write tokens | Estimated cost |',
        '|---|---|---|---|---|---|---|',
        ...aiUsage.aspects.map((aspect) =>
          formatAiUsageRow(
            this.escapeTableCell(aspect.aspectName),
            aspect,
            this.escapeTableCell(formatModels(aspect.models)),
            aspect.isLimitedByBudget ? ' ⚠️' : '',
          ),
        ),
        formatAiUsageRow(
          '**Total**',
          aiUsage.total,
          this.escapeTableCell(
            formatModels(
              [...new Set(aiUsage.aspects.flatMap((aspect) => aspect.models))].toSorted(
                (first, second) => first.localeCompare(second, 'en'),
              ),
            ),
          ),
        ),
        '',
      );
      const cacheReuse = describeCacheReuse(aiUsage.total);
      if (cacheReuse !== undefined) lines.push(`**Prompt cache:** ${cacheReuse}.`, '');
    } else {
      lines.push('No aspect made AI calls.', '');
    }

    const { budget } = aiUsage;
    if (budget !== undefined) {
      const spent = `${formatUsd(budget.spentUsd)} of ${formatUsd(budget.limitUsd)} used`;
      if (budget.isExhausted) {
        const blocked = budget.blockedCallCount;
        const callWord = blocked === 1 ? 'call was' : 'calls were';
        const refused = blocked === 0 ? '' : ` ${formatCount(blocked)} AI ${callWord} refused.`;
        lines.push(
          `⚠️ **AI budget used up:** ${spent}.${refused} Aspects marked ⚠️ ran without AI or were skipped.`,
          '',
        );
      } else {
        lines.push(`**AI budget:** ${spent}.`, '');
      }
    }

    const pending = aiUsage.pendingCallCount ?? 0;
    if (pending > 0) {
      lines.push(
        `⚠️ _Incomplete: ${formatCount(pending)} AI call${pending === 1 ? ' was' : 's were'} still in flight when this report was made (the aspect timed out first). The provider still bills ${pending === 1 ? 'it' : 'them'}, but the tokens and cost are not in the numbers above._`,
        '',
      );
    }

    const unpriced = aiUsage.total.unpricedCallCount;
    if (unpriced > 0) {
      lines.push(
        `_${formatCount(unpriced)} call${unpriced === 1 ? ' is' : 's are'} not in the estimated cost: the model has no known price (add it under \`aiCost.pricing\`) or the AI service did not report tokens._`,
        '',
      );
    }
  },

  /** States which base commit the PR diff was computed against, with a warning on fallback. */
  addPullRequestDiffBase(lines: Array<string>, result: AuditResult): void {
    if (result.pullRequestDiffBase === undefined) {
      return;
    }

    const { summary, warning } = describePullRequestDiffBase(result.pullRequestDiffBase);
    lines.push(`**Diff base:** ${summary}`);
    if (warning !== undefined) {
      lines.push('', `> ⚠️ ${warning}`);
    }
  },

  addFailedAspectsSection(lines: Array<string>, result: AuditResult): void {
    const failed = result.failedAspects;
    if (failed === undefined || failed.length === 0) {
      return;
    }

    lines.push(
      '## ❌ Failed Aspects',
      '',
      'These aspects threw an error or timed out, so this audit is incomplete. They are not included in the overall score.',
      '',
      '| Aspect | Reason |',
      '|---|---|',
      ...failed.map(
        (aspect) =>
          `| ${this.escapeTableCell(aspect.aspectName)} | ${this.escapeTableCell(aspect.reason)} |`,
      ),
      '',
    );
  },

  addSkippedAspectsSection(lines: Array<string>, result: AuditResult): void {
    const skipped = result.skippedAspects;
    if (skipped === undefined || skipped.length === 0) {
      return;
    }

    lines.push(
      '## ⏭️ Skipped Aspects',
      '',
      'These aspects were selected but did not run. They are not included in the overall score.',
      '',
      '| Aspect | Reason |',
      '|---|---|',
      ...skipped.map(
        (aspect) =>
          `| ${this.escapeTableCell(aspect.aspectName)} | ${this.escapeTableCell(aspect.reason)} |`,
      ),
      '',
    );
  },

  addCachedAspectsSection(lines: Array<string>, result: AuditResult, nowMs = Date.now()): void {
    const cached = result.cachedAspects;
    if (cached === undefined || cached.length === 0) {
      return;
    }

    lines.push(
      '## ♻️ Cached Aspects',
      '',
      'Nothing these aspects depend on changed since an earlier run, so their results were reused from the result cache instead of being re-run (`--no-cache` re-runs everything).',
      '',
      '| Aspect | Cached |',
      '|---|---|',
      ...cached.map((aspect) => {
        const age = formatCacheAge(Date.parse(aspect.cachedAt), nowMs);
        return `| ${this.escapeTableCell(aspect.aspectName)} | ${age} ago (${aspect.cachedAt}) |`;
      }),
      '',
    );
  },

  escapeTableCell(value: string): string {
    return value.replaceAll('|', String.raw`\|`).replaceAll(/\r\n|\n|\r/gu, ' ');
  },

  addFilesScannedSection(lines: Array<string>, result: AuditResult): void {
    const files = result.filesScanned;
    if (files === undefined || files.length === 0) {
      return;
    }

    lines.push(
      '',
      '## Files Scanned',
      '',
      `<details><summary>${files.length.toString()} files were included in this audit</summary>`,
      '',
      ...files.map((file) => `- ${formatInlineCode(file)}`),
      '',
      '</details>',
      '',
    );
  },

  /**
   * Renders a confidence badge, but only when an aspect explicitly set a
   * non-default value. Issues without a confidence (or with the assumed-default
   * `medium`) render nothing, so reports are not cluttered with redundant tags.
   */
  formatConfidenceBadge(confidence: Confidence | undefined): string {
    if (confidence === undefined || confidence === 'medium') {
      return '';
    }
    return ` _(confidence: ${confidence})_`;
  },

  getSeverityIcon(severity: Severity): string {
    switch (severity) {
      case 'critical': {
        return '🔴';
      }
      case 'high': {
        return '🟠';
      }
      case 'medium': {
        return '🟡';
      }
      case 'low': {
        return '🔵';
      }
      case 'info': {
        return 'ℹ️';
      }
      default: {
        return '•';
      }
    }
  },
};
