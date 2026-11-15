import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditResult } from '../types';
import { promptReporter } from './PromptReporter';

const mockAuditResult: AuditResult = {
  projectName: 'test-project',
  timestamp: '2024-01-01T00:00:00.000Z',
  overallScore: 60,
  isPullRequestMode: false,
  aspects: [
    {
      aspectId: 'security' as AspectId,
      aspectName: 'Security',
      score: 40,
      summary: 'Security issues found.',
      details: 'Several vulnerabilities detected.',
      issues: [
        {
          severity: 'critical',
          message: 'SQL injection vulnerability',
          filePath: 'src/db/query.ts',
          line: 42,
          recommendation: 'Use parameterized queries',
          snippet: "db.query('SELECT * FROM users WHERE id = ' + id)",
        },
        {
          severity: 'high',
          message: 'Hardcoded secret',
          filePath: 'src/config.ts',
          recommendation: 'Move secret to environment variable',
        },
        {
          severity: 'medium',
          message: 'Missing CSRF protection',
          recommendation: 'Add CSRF middleware',
        },
        {
          severity: 'low',
          message: 'Insecure cookie attributes',
          recommendation: 'Set HttpOnly and Secure flags',
        },
      ],
    },
    {
      aspectId: 'quality' as AspectId,
      aspectName: 'Code Quality',
      score: 80,
      summary: 'Code quality is acceptable.',
      details: 'Minor issues found.',
      issues: [],
    },
  ],
};

const emptyAuditResult: AuditResult = {
  projectName: 'empty-project',
  timestamp: '2024-01-01T00:00:00.000Z',
  overallScore: 100,
  isPullRequestMode: false,
  aspects: [],
};

describe('promptReporter', () => {
  describe('generatePrompt', () => {
    it('includes the project name in the output', () => {
      const output = promptReporter.generatePrompt(mockAuditResult);
      expect(output).toContain('test-project');
    });

    it('includes the overall score in the summary', () => {
      const output = promptReporter.generatePrompt(mockAuditResult);
      expect(output).toContain('60/100');
    });

    it('includes instructions section', () => {
      const output = promptReporter.generatePrompt(mockAuditResult);
      expect(output).toContain('## Instructions');
    });

    it('includes critical and high priority section heading', () => {
      const output = promptReporter.generatePrompt(mockAuditResult);
      expect(output).toContain('CRITICAL & HIGH PRIORITY ISSUES');
    });

    it('includes medium and low priority section heading', () => {
      const output = promptReporter.generatePrompt(mockAuditResult);
      expect(output).toContain('MEDIUM & LOW PRIORITY ISSUES');
    });

    it('includes the aspect name for aspects with relevant issues', () => {
      const output = promptReporter.generatePrompt(mockAuditResult);
      expect(output).toContain('### Aspect: Security');
    });

    it('displays total issue count', () => {
      const output = promptReporter.generatePrompt(mockAuditResult);
      expect(output).toContain('Total Issues: 4');
    });

    it('shows fallback message when no critical or high issues exist', () => {
      const lowOnlyResult: AuditResult = {
        ...mockAuditResult,
        aspects: [
          {
            aspectId: 'quality' as AspectId,
            aspectName: 'Code Quality',
            score: 80,
            summary: 'Minor issues.',
            details: '',
            issues: [
              {
                severity: 'low',
                message: 'Minor style issue',
                recommendation: 'Apply formatting',
              },
            ],
          },
        ],
      };
      const output = promptReporter.generatePrompt(lowOnlyResult);
      expect(output).toContain('No critical or high issues found. Great job!');
    });

    it('shows fallback message when no medium or low issues exist', () => {
      const criticalOnlyResult: AuditResult = {
        ...mockAuditResult,
        aspects: [
          {
            aspectId: 'security' as AspectId,
            aspectName: 'Security',
            score: 40,
            summary: 'Critical issues.',
            details: '',
            issues: [
              {
                severity: 'critical',
                message: 'SQL injection',
                recommendation: 'Use parameterized queries',
              },
            ],
          },
        ],
      };
      const output = promptReporter.generatePrompt(criticalOnlyResult);
      expect(output).toContain('No medium or low issues found.');
    });

    it('ends with confirmation request', () => {
      const output = promptReporter.generatePrompt(mockAuditResult);
      expect(output).toContain('Please confirm when you are ready to start with the first issue.');
    });
  });

  describe('collectIssues', () => {
    it('returns only issues with the specified severities', () => {
      const issues = promptReporter.collectIssues(mockAuditResult, ['critical', 'high']);
      const combined = issues.join('\n');
      expect(combined).toContain('SQL injection vulnerability');
      expect(combined).toContain('Hardcoded secret');
      expect(combined).not.toContain('Missing CSRF protection');
      expect(combined).not.toContain('Insecure cookie attributes');
    });

    it('returns medium and low issues when requested', () => {
      const issues = promptReporter.collectIssues(mockAuditResult, ['medium', 'low']);
      const combined = issues.join('\n');
      expect(combined).toContain('Missing CSRF protection');
      expect(combined).toContain('Insecure cookie attributes');
      expect(combined).not.toContain('SQL injection vulnerability');
    });

    it('returns empty array when no aspects have matching issues', () => {
      const issues = promptReporter.collectIssues(emptyAuditResult, ['critical', 'high']);
      expect(issues).toEqual([]);
    });

    it('skips aspects with no matching issues', () => {
      const issues = promptReporter.collectIssues(mockAuditResult, ['critical', 'high']);
      // Code Quality aspect has no issues so no heading should appear for it
      const combined = issues.join('\n');
      expect(combined).not.toContain('### Aspect: Code Quality');
    });

    it('includes aspect name heading for aspects with matching issues', () => {
      const issues = promptReporter.collectIssues(mockAuditResult, ['critical']);
      const combined = issues.join('\n');
      expect(combined).toContain('### Aspect: Security');
    });
  });

  describe('formatIssue', () => {
    it('formats issue with file path and line number', () => {
      const issue = mockAuditResult.aspects[0]?.issues[0];
      if (!issue) throw new Error('No issue found');
      const output = promptReporter.formatIssue(issue, 0);
      expect(output).toContain('src/db/query.ts:42');
    });

    it('formats issue with file path and no line number', () => {
      const issue = mockAuditResult.aspects[0]?.issues[1];
      if (!issue) throw new Error('No issue found');
      const output = promptReporter.formatIssue(issue, 0);
      expect(output).toContain('File: src/config.ts');
      expect(output).not.toContain(':undefined');
    });

    it('formats issue with no file path as project level', () => {
      const issue = mockAuditResult.aspects[0]?.issues[2];
      if (!issue) throw new Error('No issue found');
      const output = promptReporter.formatIssue(issue, 0);
      expect(output).toContain('Project Level');
    });

    it('includes severity in uppercase', () => {
      const issue = mockAuditResult.aspects[0]?.issues[0];
      if (!issue) throw new Error('No issue found');
      const output = promptReporter.formatIssue(issue, 0);
      expect(output).toContain('[CRITICAL]');
    });

    it('includes the issue message', () => {
      const issue = mockAuditResult.aspects[0]?.issues[0];
      if (!issue) throw new Error('No issue found');
      const output = promptReporter.formatIssue(issue, 0);
      expect(output).toContain('SQL injection vulnerability');
    });

    it('includes the recommendation', () => {
      const issue = mockAuditResult.aspects[0]?.issues[0];
      if (!issue) throw new Error('No issue found');
      const output = promptReporter.formatIssue(issue, 0);
      expect(output).toContain('Use parameterized queries');
    });

    it('shows N/A when no recommendation is provided', () => {
      const issueWithoutRec = {
        severity: 'low' as const,
        message: 'Minor issue',
      };
      const output = promptReporter.formatIssue(issueWithoutRec, 0);
      expect(output).toContain('N/A');
    });

    it('includes code snippet when present', () => {
      const issue = mockAuditResult.aspects[0]?.issues[0];
      if (!issue) throw new Error('No issue found');
      const output = promptReporter.formatIssue(issue, 0);
      expect(output).toContain('Snippet:');
      expect(output).toContain('SELECT * FROM users WHERE id = ');
    });

    it('omits snippet block when no snippet is present', () => {
      const issue = mockAuditResult.aspects[0]?.issues[1];
      if (!issue) throw new Error('No issue found');
      const output = promptReporter.formatIssue(issue, 0);
      expect(output).not.toContain('Snippet:');
    });

    it('uses 1-based index in formatted output', () => {
      const issue = mockAuditResult.aspects[0]?.issues[0];
      if (!issue) throw new Error('No issue found');
      const firstItem = promptReporter.formatIssue(issue, 0);
      const secondItem = promptReporter.formatIssue(issue, 1);
      expect(firstItem).toContain('1. [CRITICAL]');
      expect(secondItem).toContain('2. [CRITICAL]');
    });
  });

  describe('failed aspects', () => {
    const incompleteResult: AuditResult = {
      ...emptyAuditResult,
      failedAspects: [
        {
          aspectId: 'secrets' as AspectId,
          aspectName: 'Secrets',
          reason: 'Timed out after 60s',
          isTimeout: true,
        },
      ],
    };

    it('names the failed aspects and marks the audit as incomplete', () => {
      const prompt = promptReporter.generatePrompt(incompleteResult);

      expect(prompt).toContain('Audit incomplete: 1 aspect(s) failed to run');
      expect(prompt).toContain('- Secrets: Timed out after 60s');
      expect(prompt).toContain('No critical or high issues found in the aspects that ran');
      expect(prompt).not.toContain('Great job!');
    });

    it('does not count failed aspects as issues', () => {
      expect(promptReporter.countIssues(incompleteResult)).toBe(0);
    });

    it('leaves the prompt of a complete audit unchanged', () => {
      const prompt = promptReporter.generatePrompt(emptyAuditResult);

      expect(prompt).not.toContain('incomplete');
      expect(prompt).toContain('No critical or high issues found. Great job!');
    });
  });

  describe('countIssues', () => {
    it('returns total number of issues across all aspects', () => {
      expect(promptReporter.countIssues(mockAuditResult)).toBe(4);
    });

    it('returns zero when there are no aspects', () => {
      expect(promptReporter.countIssues(emptyAuditResult)).toBe(0);
    });

    it('returns zero when all aspects have empty issue lists', () => {
      const noIssuesResult: AuditResult = {
        ...mockAuditResult,
        aspects: [
          {
            aspectId: 'quality' as AspectId,
            aspectName: 'Code Quality',
            score: 100,
            summary: 'No issues.',
            details: '',
            issues: [],
          },
        ],
      };
      expect(promptReporter.countIssues(noIssuesResult)).toBe(0);
    });
  });
});
