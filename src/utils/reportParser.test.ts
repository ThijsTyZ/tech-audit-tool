import { describe, expect, it } from 'vitest';

import { reportGenerator } from '../core/ReportGenerator';
import { type AspectId, type AuditResult } from '../types';
import { parseAuditReport } from './reportParser';

describe('parseAuditReport', () => {
  const sampleResult: AuditResult = {
    projectName: 'test-project',
    timestamp: '2024-01-15T10:30:00.000Z',
    overallScore: 75,
    aspects: [
      {
        aspectId: 'code-quality' as AspectId,
        aspectName: 'Code Quality',
        score: 80,
        summary: 'Code quality is generally good with some minor issues.',
        details: 'The codebase follows most best practices.',
        issues: [
          {
            severity: 'high',
            message: 'Function complexity exceeds threshold',
            filePath: 'src/utils/parser.ts',
            line: 42,
            snippet: 'function parseData(input: string)',
            recommendation: 'Break this function into smaller units',
          },
          {
            severity: 'medium',
            message: 'Missing error handling in async function',
            details:
              'The async function does not have a try-catch block.\n' +
              'This can cause unhandled promise rejections.\n' +
              'Wrap the body in a try-catch and handle errors appropriately.',
          },
          {
            severity: 'info',
            message: 'Consider using const instead of let',
          },
        ],
      },
      {
        aspectId: 'security' as AspectId,
        aspectName: 'Security',
        score: 90,
        summary: 'No critical security issues found.',
        details: '',
        issues: [
          {
            severity: 'low',
            message: 'Dependency has known vulnerability',
            recommendation: 'Update to latest version',
          },
        ],
      },
    ],
  };

  it('should roundtrip: generate markdown then parse it back', () => {
    const markdown = reportGenerator.generateMarkdown(sampleResult);
    const parsed = parseAuditReport(markdown);

    expect(parsed.projectName).toBe('test-project');
    expect(parsed.overallScore).toBe(75);
    expect(parsed.aspects).toHaveLength(2);
  });

  describe('report header', () => {
    it.each([
      ['# Tech Audit Report: my-app', 'my-app', false],
      ['# Tech Audit Report: my-app **[PR Review Mode]**', 'my-app', true],
      ['# Tech Audit Report: my app  **[PR Review Mode]**', 'my app', true],
      ['# Tech Audit Report: my-app**[PR Review Mode]**', 'my-app**[PR Review Mode]**', true],
      ['# Tech Audit Report: ', 'Unknown', false],
      ['# Something else', 'Unknown', false],
    ])('parses %j', (header, projectName, isPullRequestMode) => {
      const parsed = parseAuditReport(`${header}\n`);

      expect(parsed.projectName).toBe(projectName);
      expect(parsed.isPullRequestMode === true).toBe(isPullRequestMode);
    });
  });

  it('should parse aspect names and scores correctly', () => {
    const markdown = reportGenerator.generateMarkdown(sampleResult);
    const parsed = parseAuditReport(markdown);

    expect(parsed.aspects[0]?.aspectName).toBe('Code Quality');
    expect(parsed.aspects[0]?.score).toBe(80);
    expect(parsed.aspects[1]?.aspectName).toBe('Security');
    expect(parsed.aspects[1]?.score).toBe(90);
  });

  it('should parse issues with correct severity', () => {
    const markdown = reportGenerator.generateMarkdown(sampleResult);
    const parsed = parseAuditReport(markdown);

    const codeQualityIssues = parsed.aspects[0]?.issues ?? [];
    expect(codeQualityIssues).toHaveLength(3);
    expect(codeQualityIssues[0]?.severity).toBe('high');
    expect(codeQualityIssues[1]?.severity).toBe('medium');
    expect(codeQualityIssues[2]?.severity).toBe('info');
  });

  it('should parse issue messages', () => {
    const markdown = reportGenerator.generateMarkdown(sampleResult);
    const parsed = parseAuditReport(markdown);

    const codeQualityIssues = parsed.aspects[0]?.issues ?? [];
    expect(codeQualityIssues[0]?.message).toBe('Function complexity exceeds threshold');
    expect(codeQualityIssues[1]?.message).toBe('Missing error handling in async function');
  });

  it('should parse file path and line number', () => {
    const markdown = reportGenerator.generateMarkdown(sampleResult);
    const parsed = parseAuditReport(markdown);

    const firstIssue = parsed.aspects[0]?.issues[0];
    expect(firstIssue?.filePath).toBe('src/utils/parser.ts');
    expect(firstIssue?.line).toBe(42);
  });

  it('should parse snippet', () => {
    const markdown = reportGenerator.generateMarkdown(sampleResult);
    const parsed = parseAuditReport(markdown);

    const firstIssue = parsed.aspects[0]?.issues[0];
    expect(firstIssue?.snippet).toBe('function parseData(input: string)');
  });

  it('should parse recommendation', () => {
    const markdown = reportGenerator.generateMarkdown(sampleResult);
    const parsed = parseAuditReport(markdown);

    const firstIssue = parsed.aspects[0]?.issues[0];
    expect(firstIssue?.recommendation).toBe('Break this function into smaller units');
  });

  it('should parse aspect summaries', () => {
    const markdown = reportGenerator.generateMarkdown(sampleResult);
    const parsed = parseAuditReport(markdown);

    expect(parsed.aspects[0]?.summary).toBe(
      'Code quality is generally good with some minor issues.',
    );
    expect(parsed.aspects[1]?.summary).toBe('No critical security issues found.');
  });

  it('should detect PR mode', () => {
    const pullRequestResult: AuditResult = {
      ...sampleResult,
      isPullRequestMode: true,
    };
    const markdown = reportGenerator.generateMarkdown(pullRequestResult);
    const parsed = parseAuditReport(markdown);

    expect(parsed.isPullRequestMode).toBe(true);
  });

  it('should handle report without PR mode', () => {
    const markdown = reportGenerator.generateMarkdown(sampleResult);
    const parsed = parseAuditReport(markdown);

    expect(parsed.isPullRequestMode).toBeUndefined();
  });

  it('should handle empty aspects list', () => {
    const emptyResult: AuditResult = {
      ...sampleResult,
      aspects: [],
    };
    const markdown = reportGenerator.generateMarkdown(emptyResult);
    const parsed = parseAuditReport(markdown);

    expect(parsed.aspects).toHaveLength(0);
  });

  it('should handle aspects with no issues', () => {
    const noIssuesResult: AuditResult = {
      ...sampleResult,
      aspects: [
        {
          aspectId: 'clean-code' as AspectId,
          aspectName: 'Clean Code',
          score: 100,
          summary: 'Perfect score.',
          details: '',
          issues: [],
        },
      ],
    };
    const markdown = reportGenerator.generateMarkdown(noIssuesResult);
    const parsed = parseAuditReport(markdown);

    expect(parsed.aspects[0]?.issues).toHaveLength(0);
    expect(parsed.aspects[0]?.score).toBe(100);
  });
  it('parses multi-line issue details correctly', () => {
    const report: string = reportGenerator.generateMarkdown(sampleResult);
    const parsed: AuditResult = parseAuditReport(report);

    const originalDetails: string | undefined = sampleResult.aspects[0]?.issues[1]?.details;
    const parsedDetails: string | undefined = parsed.aspects[0]?.issues[1]?.details;

    expect(parsedDetails).toBe(originalDetails);
  });
});
