import { type AuditResult, type AspectResult, type AuditIssue } from '../types';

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

---

## 🚨 CRITICAL & HIGH PRIORITY ISSUES
${criticalIssues.length > 0 ? criticalIssues.join('\n') : 'No critical or high issues found. Great job!'}

---

## ⚠️ MEDIUM & LOW PRIORITY ISSUES
${otherIssues.length > 0 ? otherIssues.join('\n') : 'No medium or low issues found.'}

---

## End of Audit Report
Please confirm when you are ready to start with the first issue.
`;
  },

  collectIssues(result: AuditResult, severities: Array<string>): Array<string> {
    const issuesList: Array<string> = [];

    result.aspects.forEach((aspect: AspectResult) => {
      const relevantIssues = aspect.issues.filter((issue: AuditIssue) =>
        severities.includes(issue.severity),
      );
      if (relevantIssues.length === 0) return;

      issuesList.push(`\n### Aspect: ${aspect.aspectName}`);

      relevantIssues.forEach((issue: AuditIssue, index: number) => {
        issuesList.push(this.formatIssue(issue, index));
      });
    });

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
