import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditResult } from '../types';
import { jsonReporter } from './JsonReporter';

const mockAuditResult: AuditResult = {
  projectName: 'test-project',
  timestamp: '2024-01-01T00:00:00.000Z',
  overallScore: 75,
  isPullRequestMode: false,
  aspects: [
    {
      aspectId: 'code-quality' as AspectId,
      aspectName: 'Code Quality',
      score: 80,
      summary: 'Code quality is good.',
      details: 'No major issues found.',
      issues: [
        {
          severity: 'medium',
          message: 'Function is too complex',
          filePath: 'src/utils/helper.ts',
          line: 42,
          recommendation: 'Refactor into smaller functions',
        },
      ],
    },
    {
      aspectId: 'security' as AspectId,
      aspectName: 'Security',
      score: 70,
      summary: 'Some security concerns found.',
      details: 'Dependency vulnerabilities detected.',
      issues: [
        {
          severity: 'high',
          message: 'Vulnerable dependency',
          filePath: 'package.json',
          recommendation: 'Update dependency to latest version',
        },
        {
          severity: 'low',
          message: 'Missing security header',
          recommendation: 'Add Content-Security-Policy header',
        },
      ],
    },
  ],
};

describe('jsonReporter', () => {
  describe('generateJson', () => {
    it('should produce valid JSON output', () => {
      const output = jsonReporter.generateJson(mockAuditResult);
      expect((): void => {
        JSON.parse(output);
      }).not.toThrow();
    });

    it('should include the project name', () => {
      const output = jsonReporter.generateJson(mockAuditResult);
      const parsed = JSON.parse(output) as AuditResult;
      expect(parsed.projectName).toBe('test-project');
    });

    it('should include the overall score', () => {
      const output = jsonReporter.generateJson(mockAuditResult);
      const parsed = JSON.parse(output) as AuditResult;
      expect(parsed.overallScore).toBe(75);
    });

    it('should include the timestamp', () => {
      const output = jsonReporter.generateJson(mockAuditResult);
      const parsed = JSON.parse(output) as AuditResult;
      expect(parsed.timestamp).toBe('2024-01-01T00:00:00.000Z');
    });

    it('should include isPullRequestMode flag', () => {
      const output = jsonReporter.generateJson(mockAuditResult);
      const parsed = JSON.parse(output) as AuditResult;
      expect(parsed.isPullRequestMode).toBe(false);
    });

    it('should include the failed aspects with their reason', () => {
      const failedAspects = [
        {
          aspectId: 'secrets' as AspectId,
          aspectName: 'Secrets',
          reason: 'Timed out after 180s',
          isTimeout: true,
        },
      ];
      const output = jsonReporter.generateJson({ ...mockAuditResult, failedAspects });
      const parsed = JSON.parse(output) as AuditResult;
      expect(parsed.failedAspects).toEqual(failedAspects);
    });

    it('should include all aspects', () => {
      const output = jsonReporter.generateJson(mockAuditResult);
      const parsed = JSON.parse(output) as AuditResult;
      expect(parsed.aspects).toHaveLength(2);
    });

    it('should include aspect fields', () => {
      const output = jsonReporter.generateJson(mockAuditResult);
      const parsed = JSON.parse(output) as AuditResult;
      const firstAspect = parsed.aspects[0];
      expect(firstAspect).toBeDefined();
      expect(firstAspect?.aspectId).toBe('code-quality');
      expect(firstAspect?.aspectName).toBe('Code Quality');
      expect(firstAspect?.score).toBe(80);
      expect(firstAspect?.summary).toBe('Code quality is good.');
    });

    it('should include all issues within aspects', () => {
      const output = jsonReporter.generateJson(mockAuditResult);
      const parsed = JSON.parse(output) as AuditResult;
      const secondAspect = parsed.aspects[1];
      expect(secondAspect?.issues).toHaveLength(2);
    });

    it('should include issue fields including optional ones', () => {
      const output = jsonReporter.generateJson(mockAuditResult);
      const parsed = JSON.parse(output) as AuditResult;
      const issue = parsed.aspects[0]?.issues[0];
      expect(issue?.severity).toBe('medium');
      expect(issue?.message).toBe('Function is too complex');
      expect(issue?.filePath).toBe('src/utils/helper.ts');
      expect(issue?.line).toBe(42);
      expect(issue?.recommendation).toBe('Refactor into smaller functions');
    });

    it('should output pretty-printed JSON with 2-space indentation', () => {
      const output = jsonReporter.generateJson(mockAuditResult);
      expect(output).toContain('\n  ');
    });

    it('should preserve issues without file path', () => {
      const output = jsonReporter.generateJson(mockAuditResult);
      const parsed = JSON.parse(output) as AuditResult;
      const issue = parsed.aspects[1]?.issues[1];
      expect(issue?.filePath).toBeUndefined();
      expect(issue?.message).toBe('Missing security header');
    });
  });
});
