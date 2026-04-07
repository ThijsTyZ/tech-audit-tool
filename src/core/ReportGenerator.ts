import {
  type AuditConfig,
  type AuditResult,
  type Severity,
  type AspectResult,
  type AspectId,
  type AuditIssue,
  type AuditCategory,
} from '../types';
import { type AspectDelta, type ScoreComparison } from './ScoreHistory';

export const reportGenerator = {
  generateMarkdown(
    result: AuditResult,
    config?: AuditConfig,
    aspectCategories?: ReadonlyMap<AspectId, AuditCategory>,
    scoreComparison?: ScoreComparison,
  ): string {
    const prBadge = result.isPullRequestMode ? ' **[PR Review Mode]**' : '';
    const lines: Array<string> = [`# Tech Audit Report: ${result.projectName}${prBadge}`];

    // Header

    // Date (Handling potential local ISO string without Z)
    const dateDisplay = result.timestamp.endsWith('Z')
      ? new Date(result.timestamp).toLocaleString()
      : result.timestamp.replace('T', ' ').split('.')[0];

    lines.push(
      `**Date:** ${dateDisplay}`,
      `**Overall Score:** ${result.overallScore.toString()}/100`,
      '',
    );

    // Trend comparison
    if (scoreComparison !== undefined) {
      this.addTrendSection(lines, scoreComparison);
    }

    // Threshold warnings
    if (config?.thresholds !== undefined) {
      this.addThresholdWarnings(lines, result, config.thresholds, aspectCategories);
    }

    // Summary Table
    this.addSummaryTable(lines, result.aspects);

    // Detailed Results
    lines.push('## Detailed Results');
    for (const aspect of result.aspects) {
      this.addAspectSection(lines, aspect);
    }

    return lines.join('\n');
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
        `| ${aspect.aspectName} | ${aspect.score.toString()}/100 | ${aspect.issues.length.toString()} |`,
      );
    }
    lines.push('');
  },

  addAspectSection(lines: Array<string>, aspect: AspectResult): void {
    lines.push(`### ${aspect.aspectName} (${aspect.score.toString()}/100)`, aspect.summary, '');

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
    lines.push(`- ${icon} **[${issue.severity.toUpperCase()}]** ${issue.message}`);

    if (issue.filePath) {
      const lineSuffix = issue.line === undefined ? '' : `:${issue.line.toString()}`;
      lines.push(`  - File: \`${issue.filePath}\`${lineSuffix}`);
    }

    if (issue.snippet) {
      lines.push(`  - Snippet: \`${issue.snippet.trim()}\``);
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
