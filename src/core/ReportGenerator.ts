import { type AuditResult, type Severity, type AspectResult, type AuditIssue } from '../types';

export const reportGenerator = {
  generateMarkdown(result: AuditResult): string {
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

    // Summary Table
    this.addSummaryTable(lines, result.aspects);

    // Detailed Results
    lines.push('## Detailed Results');
    for (const aspect of result.aspects) {
      this.addAspectSection(lines, aspect);
    }

    return lines.join('\n');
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
