import { type AuditResult, type Severity } from '../types';

export const reportGenerator = {
  generateMarkdown(result: AuditResult): string {
    const lines: Array<string> = [];

    // Header
    lines.push(`# Tech Audit Report: ${result.projectName}`);
    lines.push(`**Date:** ${new Date(result.timestamp).toLocaleString()}`);
    lines.push(`**Overall Score:** ${result.overallScore.toString()}/100`);
    lines.push('');

    // Summary Table
    lines.push('## Summary');
    lines.push('| Aspect | Score | Issues |');
    lines.push('|---|---|---|');
    for (const aspect of result.aspects) {
      lines.push(
        `| ${aspect.aspectName} | ${aspect.score.toString()}/100 | ${aspect.issues.length.toString()} |`,
      );
    }
    lines.push('');

    // Detailed Results
    lines.push('## Detailed Results');

    for (const aspect of result.aspects) {
      lines.push(`### ${aspect.aspectName} (${aspect.score.toString()}/100)`);
      lines.push(aspect.summary);
      lines.push('');

      if (aspect.details) {
        lines.push('**Details:**');
        lines.push(aspect.details);
        lines.push('');
      }

      if (aspect.issues.length > 0) {
        lines.push('#### Issues');
        for (const issue of aspect.issues) {
          const icon = this.getSeverityIcon(issue.severity);
          lines.push(`- ${icon} **[${issue.severity.toUpperCase()}]** ${issue.message}`);
          if (issue.filePath) {
            lines.push(
              `  - File: \`${issue.filePath}\`${issue.line ? `:${issue.line.toString()}` : ''}`,
            );
          }
          if (issue.details) {
            // Indent details for better readability
            const indentedDetails = issue.details
              .split('\n')
              .map((line) => `    ${line}`)
              .join('\n');
            lines.push(`  - Details:\n${indentedDetails}`);
          }
          if (issue.recommendation) {
            lines.push(`  - Recommendation: ${issue.recommendation}`);
          }
        }
        lines.push('');
      }
      lines.push('---');
      lines.push('');
    }

    return lines.join('\n');
  },

  getSeverityIcon(severity: Severity): string {
    switch (severity) {
      case 'critical':
        return '🔴';
      case 'high':
        return '🟠';
      case 'medium':
        return '🟡';
      case 'low':
        return '🔵';
      case 'info':
        return 'ℹ️';
      default:
        return '•';
    }
  },
};
