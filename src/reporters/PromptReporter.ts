import { type AuditResult, type AuditIssue } from '../types';

function hasFailedAspects(result: AuditResult): boolean {
  return (result.failedAspects?.length ?? 0) > 0;
}

export const promptReporter = {
  generatePrompt(result: AuditResult): string {
    const criticalIssues = this.collectIssues(result, ['critical', 'high']);
    const otherIssues = this.collectIssues(result, ['medium', 'low']);

    return `# AI Coding Assistant Task: Fix Audit Issues for ${result.projectName}

You are an expert software software engineer and code quality specialist.
You have been tasked with fixing the issues identified in a technical audit of the project "${result.projectName}".

## Instructions
1. Review the issues listed below.
2. Prioritize "CRITICAL" and "HIGH" severity issues.
3. Fix the issues by modifying the code.
4. If a fix requires a trade-off or is not straightforward, add a comment explaining your interaction.
5. Do not introduce new linting errors or bugs.
6. Follow the existing coding style of the project.

## Summary
- Overall Score: ${result.overallScore}/100
- Total Issues: ${this.countIssues(result)}
${this.formatFailedAspects(result)}
---

## 🚨 CRITICAL & HIGH PRIORITY ISSUES
${criticalIssues.length > 0 ? criticalIssues.join('\n') : this.describeNoIssues(result, 'No critical or high issues found. Great job!', 'critical or high')}

---

## ⚠️ MEDIUM & LOW PRIORITY ISSUES
${otherIssues.length > 0 ? otherIssues.join('\n') : this.describeNoIssues(result, 'No medium or low issues found.', 'medium or low')}

---

## End of Audit Report
Please confirm when you are ready to start with the first issue.
`;
  },

  /**
   * Names the aspects that threw or timed out. They are tool failures, not findings about
   * the code, so the prompt marks the audit as incomplete instead of listing them as issues.
   */
  formatFailedAspects(result: AuditResult): string {
    const failed = result.failedAspects;
    if (failed === undefined || failed.length === 0) return '';

    return `- Audit incomplete: ${failed.length.toString()} aspect(s) failed to run

## ❌ Aspects That Did Not Run
These aspects threw an error or timed out, so this audit is incomplete and the issue lists below do not cover them. They are not included in the overall score. These are failures of the audit tool, not issues in the code: do not try to fix them by changing the code.

${failed.map((aspect) => `- ${aspect.aspectName}: ${aspect.reason}`).join('\n')}
`;
  },

  describeNoIssues(result: AuditResult, complete: string, severityLabel: string): string {
    return hasFailedAspects(result)
      ? `No ${severityLabel} issues found in the aspects that ran; the audit is incomplete.`
      : complete;
  },

  collectIssues(result: AuditResult, severities: Array<string>): Array<string> {
    const issuesList: Array<string> = [];

    for (const aspect of result.aspects) {
      const relevantIssues = aspect.issues.filter((issue: AuditIssue) =>
        severities.includes(issue.severity),
      );
      if (relevantIssues.length === 0) continue;

      issuesList.push(`\n### Aspect: ${aspect.aspectName}`);

      for (const [index, issue] of relevantIssues.entries()) {
        issuesList.push(this.formatIssue(issue, index));
      }
    }

    return issuesList;
  },

  formatIssue(issue: AuditIssue, index: number): string {
    let location = 'Project Level';
    if (issue.filePath) {
      location = `File: ${issue.filePath}`;
      if (issue.line) {
        location += `:${issue.line.toString()}`;
      }
    }

    let snippetPart = '';
    if (issue.snippet) {
      snippetPart = `- Snippet:\n\`\`\`\n${issue.snippet.trim()}\n\`\`\``;
    }

    return `
${(index + 1).toString()}. [${issue.severity.toUpperCase()}] ${issue.message}
   - Location: ${location}
   - Recommendation: ${issue.recommendation || 'N/A'}
   ${snippetPart}
`;
  },

  countIssues(result: AuditResult): number {
    return result.aspects.reduce((accumulator, aspect) => accumulator + aspect.issues.length, 0);
  },
};
