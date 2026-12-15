import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditCategory, type AuditIssue, type AuditResult } from '../types';
import { htmlReporter } from './HtmlReporter';

const mockAuditResult: AuditResult = {
  projectName: 'test-project',
  timestamp: '2024-01-01T00:00:00.000Z',
  overallScore: 65,
  isPullRequestMode: false,
  aspects: [
    {
      aspectId: 'typescript' as AspectId,
      aspectName: 'TypeScript Configuration',
      score: 90,
      summary: 'TypeScript is well configured.',
      details: 'Strict mode is enabled.',
      issues: [],
    },
    {
      aspectId: 'npm-audit' as AspectId,
      aspectName: 'NPM Audit',
      score: 40,
      summary: 'Vulnerable dependencies found.',
      details: 'Run npm audit for details.',
      issues: [
        {
          severity: 'critical',
          message: 'Critical vulnerability in lodash',
          filePath: 'package.json',
          recommendation: 'Update lodash to 4.17.21',
        },
        {
          severity: 'high',
          message: 'High severity issue in axios',
          filePath: 'package.json',
        },
      ],
    },
    {
      aspectId: 'eslint' as AspectId,
      aspectName: 'ESLint Configuration',
      score: 70,
      summary: 'ESLint is configured.',
      details: 'Some rules are missing.',
      issues: [
        {
          severity: 'medium',
          message: 'Missing recommended rules',
          recommendation: 'Add recommended ruleset',
        },
      ],
    },
  ],
};

const mockAspectCategories = new Map<AspectId, AuditCategory>([
  ['typescript' as AspectId, 'typescript'],
  ['npm-audit' as AspectId, 'security'],
  ['eslint' as AspectId, 'eslint'],
]);

describe('htmlReporter', () => {
  describe('generateHtml', () => {
    it('should produce a string containing doctype', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('<!DOCTYPE html>');
    });

    it('labels a sampled aspect', () => {
      const [firstAspect, ...otherAspects] = mockAuditResult.aspects;
      if (firstAspect === undefined) throw new Error('fixture has no aspects');
      const output = htmlReporter.generateHtml({
        ...mockAuditResult,
        aspects: [
          { ...firstAspect, sampling: { analysedFileCount: 10, totalFileCount: 40 } },
          ...otherAspects,
        ],
      });

      expect(output).toContain('Sampled: analysed 10 of 40 source files (25%)');
    });

    it('should include the project name', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('test-project');
    });

    it('should include the overall score', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('65');
    });

    it('should include all aspect names', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('TypeScript Configuration');
      expect(output).toContain('NPM Audit');
      expect(output).toContain('ESLint Configuration');
    });

    it('should include severity filter control', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('id="severity-filter"');
    });

    it('should include search control', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('id="issue-search"');
    });

    it('should include sort by score button', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('id="sort-score-btn"');
    });

    it('should include expand all and collapse all buttons', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('id="expand-all-btn"');
      expect(output).toContain('id="collapse-all-btn"');
    });

    it('should include inline JavaScript for interactivity', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('<script>');
      expect(output).toContain('applyFilters');
      expect(output).toContain('applySorting');
    });

    it('should include data-score attributes on aspect details', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('data-score="90"');
      expect(output).toContain('data-score="40"');
      expect(output).toContain('data-score="70"');
    });

    it('should include collapsible header elements', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('class="aspect-detail-header"');
      expect(output).toContain('aria-expanded="true"');
    });

    it('should include aspect-body wrapper for collapsible content', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('class="aspect-body"');
    });

    it('should not include category filter when no aspectCategories provided', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).not.toContain('id="category-filter"');
    });

    it('should include category filter when aspectCategories provided', () => {
      const output = htmlReporter.generateHtml(mockAuditResult, mockAspectCategories);
      expect(output).toContain('id="category-filter"');
    });

    it('should include category options when aspectCategories provided', () => {
      const output = htmlReporter.generateHtml(mockAuditResult, mockAspectCategories);
      expect(output).toContain('<option value="eslint">Eslint</option>');
      expect(output).toContain('<option value="security">Security</option>');
      expect(output).toContain('<option value="typescript">Typescript</option>');
    });

    it('should include data-category attributes on aspect details', () => {
      const output = htmlReporter.generateHtml(mockAuditResult, mockAspectCategories);
      expect(output).toContain('data-category="typescript"');
      expect(output).toContain('data-category="security"');
      expect(output).toContain('data-category="eslint"');
    });

    it('should include data-aspect-name attributes on aspect details', () => {
      const output = htmlReporter.generateHtml(mockAuditResult, mockAspectCategories);
      expect(output).toContain('data-aspect-name="TypeScript Configuration"');
      expect(output).toContain('data-aspect-name="NPM Audit"');
    });

    it('should include details-container wrapper', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).toContain('id="details-container"');
    });

    it('should display PR mode tag when isPullRequestMode is true', () => {
      const prResult: AuditResult = { ...mockAuditResult, isPullRequestMode: true };
      const output = htmlReporter.generateHtml(prResult);
      expect(output).toContain('PR Mode');
    });

    it('should include editor selector when projectRoot is provided', () => {
      const output = htmlReporter.generateHtml(mockAuditResult, undefined, '/Users/dev/project');
      expect(output).toContain('id="editor-select"');
      expect(output).toContain('VS Code');
      expect(output).toContain('Cursor');
      expect(output).toContain('WebStorm');
    });

    it('should not include editor selector when projectRoot is not provided', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).not.toContain('id="editor-select"');
    });

    it('should escape HTML special characters in project name', () => {
      const xssResult: AuditResult = {
        ...mockAuditResult,
        projectName: '<script>alert("xss")</script>',
      };
      const output = htmlReporter.generateHtml(xssResult);
      expect(output).not.toContain('<script>alert("xss")</script>');
      expect(output).toContain('&lt;script&gt;');
    });
  });

  describe('generateHtml in issues-only mode', () => {
    it('omits the score card, summary grid and executive summary', () => {
      const output = htmlReporter.generateHtml(
        mockAuditResult,
        mockAspectCategories,
        undefined,
        true,
      );
      expect(output).not.toContain('class="score-card"');
      expect(output).not.toContain('class="summary-grid"');
      expect(output).not.toContain('Executive Summary');
    });

    it('keeps the detailed findings with issue messages', () => {
      const output = htmlReporter.generateHtml(
        mockAuditResult,
        mockAspectCategories,
        undefined,
        true,
      );
      expect(output).toContain('Detailed Findings');
      expect(output).toContain('Critical vulnerability in lodash');
    });

    it('only renders aspects that have issues', () => {
      const output = htmlReporter.generateHtml(
        mockAuditResult,
        mockAspectCategories,
        undefined,
        true,
      );
      expect(output).toContain('NPM Audit');
      expect(output).not.toContain('TypeScript Configuration');
    });

    it('omits the files scanned section', () => {
      const result: AuditResult = { ...mockAuditResult, filesScanned: ['src/index.ts'] };
      const output = htmlReporter.generateHtml(result, mockAspectCategories, undefined, true);
      expect(output).not.toContain('Files Scanned');
    });

    it('renders the full report when issuesOnly is false', () => {
      const output = htmlReporter.generateHtml(
        mockAuditResult,
        mockAspectCategories,
        undefined,
        false,
      );
      expect(output).toContain('class="score-card"');
      expect(output).toContain('class="summary-grid"');
    });
  });

  describe('generateHtml with a pull request diff base', () => {
    it('states the diff base and escapes the fallback warning', () => {
      const result: AuditResult = {
        ...mockAuditResult,
        isPullRequestMode: true,
        pullRequestDiffBase: {
          baseRef: 'origin/<main>',
          headRef: 'HEAD',
          commit: '0123456789abcdef0123456789abcdef01234567',
          isMergeBase: false,
        },
      };

      const output = htmlReporter.generateHtml(result);

      expect(output).toContain('Diff base: 0123456789 (tip of origin/&lt;main&gt;)');
      expect(output).toContain('⚠️ No merge-base of origin/&lt;main&gt; and HEAD was found');
    });

    it('omits the diff base outside PR mode', () => {
      expect(htmlReporter.generateHtml(mockAuditResult)).not.toContain('Diff base');
    });
  });

  describe('generateHtml with failed aspects', () => {
    const result: AuditResult = {
      ...mockAuditResult,
      failedAspects: [
        {
          aspectId: 'secrets' as AspectId,
          aspectName: 'Secrets',
          reason: 'Timed out <after> 180s',
          isTimeout: true,
        },
      ],
    };

    it('renders the failed aspects with an escaped reason', () => {
      const output = htmlReporter.generateHtml(result);

      expect(output).toContain('❌ Failed Aspects');
      expect(output).toContain('<td>Secrets</td><td>Timed out &lt;after&gt; 180s</td>');
    });

    it('renders the failed aspects in issues-only mode as well', () => {
      const output = htmlReporter.generateHtml(result, undefined, undefined, true);

      expect(output).toContain('❌ Failed Aspects');
    });

    it('has no failed-aspects section when every aspect ran', () => {
      expect(htmlReporter.generateHtml(mockAuditResult)).not.toContain('Failed Aspects');
    });
  });

  describe('generateHtml with skipped aspects', () => {
    it('renders the skipped aspects with an escaped reason', () => {
      const result: AuditResult = {
        ...mockAuditResult,
        skippedAspects: [
          {
            aspectId: 'strict-eslint' as AspectId,
            aspectName: 'Strict ESLint Audit',
            reason: 'Docker <missing>',
          },
        ],
      };
      const output = htmlReporter.generateHtml(result);
      expect(output).toContain('Skipped Aspects');
      expect(output).toContain('<td>Strict ESLint Audit</td><td>Docker &lt;missing&gt;</td>');
      expect(output).toContain('not included in the overall score');
    });

    it('keeps the section in an issues-only report', () => {
      const result: AuditResult = {
        ...mockAuditResult,
        skippedAspects: [
          {
            aspectId: 'strict-eslint' as AspectId,
            aspectName: 'Strict ESLint Audit',
            reason: 'Docker is not installed',
          },
        ],
      };
      const output = htmlReporter.generateHtml(result, mockAspectCategories, undefined, true);
      expect(output).toContain('<td>Strict ESLint Audit</td><td>Docker is not installed</td>');
      expect(output).not.toContain('class="score-card"');
    });

    it('omits the section when nothing was skipped', () => {
      expect(htmlReporter.generateHtml(mockAuditResult)).not.toContain('Skipped Aspects');
    });
  });

  describe('generateHtml with quality budget', () => {
    it('does not include a quality budget section when qualityDebt is absent', () => {
      const output = htmlReporter.generateHtml(mockAuditResult);
      expect(output).not.toContain('Quality Budget');
    });

    it('shows overall debt without a budget when none is configured', () => {
      const result: AuditResult = {
        ...mockAuditResult,
        qualityDebt: { overall: 12, byCategory: { security: 12 } },
      };
      const output = htmlReporter.generateHtml(result);
      expect(output).toContain('Quality Budget');
      expect(output).toContain('Overall debt: 12 (no budget configured)');
    });

    it('flags overall debt exceeding the configured budget', () => {
      const result: AuditResult = {
        ...mockAuditResult,
        qualityDebt: { overall: 25, byCategory: { security: 25 } },
      };
      const output = htmlReporter.generateHtml(result, undefined, undefined, false, {
        gate: { budget: { overall: 20 } },
      });
      expect(output).toContain('Overall debt: 25 / 20 ⚠️ over budget');
    });

    it('renders a per-category breakdown table', () => {
      const result: AuditResult = {
        ...mockAuditResult,
        qualityDebt: { overall: 15, byCategory: { security: 10, quality: 5 } },
      };
      const output = htmlReporter.generateHtml(result, undefined, undefined, false, {
        gate: { budget: { categories: { security: 8 } } },
      });
      expect(output).toContain('<td>security</td><td>10 ⚠️</td><td>8</td>');
      expect(output).toContain('<td>quality</td><td>5</td><td>—</td>');
    });
  });

  describe('renderAspectSummary', () => {
    it('should include the aspect name', () => {
      const aspect = mockAuditResult.aspects[0];
      if (!aspect) throw new Error('No aspect found');
      const output = htmlReporter.renderAspectSummary(aspect);
      expect(output).toContain('TypeScript Configuration');
    });

    it('should include the score', () => {
      const aspect = mockAuditResult.aspects[0];
      if (!aspect) throw new Error('No aspect found');
      const output = htmlReporter.renderAspectSummary(aspect);
      expect(output).toContain('90');
    });

    it('should include issue count', () => {
      const aspect = mockAuditResult.aspects[1];
      if (!aspect) throw new Error('No aspect found');
      const output = htmlReporter.renderAspectSummary(aspect);
      expect(output).toContain('2 issues found');
    });

    it('should include category badge when category is provided', () => {
      const aspect = mockAuditResult.aspects[1];
      if (!aspect) throw new Error('No aspect found');
      const output = htmlReporter.renderAspectSummary(aspect, 'security');
      expect(output).toContain('category-badge');
      expect(output).toContain('security');
    });

    it('should not include category badge when category is not provided', () => {
      const aspect = mockAuditResult.aspects[0];
      if (!aspect) throw new Error('No aspect found');
      const output = htmlReporter.renderAspectSummary(aspect);
      expect(output).not.toContain('category-badge');
    });
  });

  describe('renderAspectDetail', () => {
    it('should include data-score attribute', () => {
      const aspect = mockAuditResult.aspects[1];
      if (!aspect) throw new Error('No aspect found');
      const output = htmlReporter.renderAspectDetail(aspect);
      expect(output).toContain('data-score="40"');
    });

    it('should include collapsible header', () => {
      const aspect = mockAuditResult.aspects[0];
      if (!aspect) throw new Error('No aspect found');
      const output = htmlReporter.renderAspectDetail(aspect);
      expect(output).toContain('aspect-detail-header');
      expect(output).toContain('aria-expanded="true"');
    });

    it('should include aspect-body wrapper', () => {
      const aspect = mockAuditResult.aspects[0];
      if (!aspect) throw new Error('No aspect found');
      const output = htmlReporter.renderAspectDetail(aspect);
      expect(output).toContain('class="aspect-body"');
    });

    it('should include category in data-category when provided', () => {
      const aspect = mockAuditResult.aspects[1];
      if (!aspect) throw new Error('No aspect found');
      const output = htmlReporter.renderAspectDetail(aspect, 'security');
      expect(output).toContain('data-category="security"');
    });

    it('should include empty data-category when no category provided', () => {
      const aspect = mockAuditResult.aspects[0];
      if (!aspect) throw new Error('No aspect found');
      const output = htmlReporter.renderAspectDetail(aspect);
      expect(output).toContain('data-category=""');
    });

    it('should render issues with severity classes', () => {
      const aspect = mockAuditResult.aspects[1];
      if (!aspect) throw new Error('No aspect found');
      const output = htmlReporter.renderAspectDetail(aspect);
      expect(output).toContain('class="issue critical"');
      expect(output).toContain('class="issue high"');
    });
  });

  describe('renderIssue', () => {
    it('should include severity class on issue div', () => {
      const issue = mockAuditResult.aspects[1]?.issues[0];
      if (!issue) throw new Error('No issue found');
      const output = htmlReporter.renderIssue(issue);
      expect(output).toContain('class="issue critical"');
    });

    it('should include severity tag', () => {
      const issue = mockAuditResult.aspects[1]?.issues[0];
      if (!issue) throw new Error('No issue found');
      const output = htmlReporter.renderIssue(issue);
      expect(output).toContain('class="tag critical"');
    });

    it('should include the issue message', () => {
      const issue = mockAuditResult.aspects[1]?.issues[0];
      if (!issue) throw new Error('No issue found');
      const output = htmlReporter.renderIssue(issue);
      expect(output).toContain('Critical vulnerability in lodash');
    });

    it('should include file path when present', () => {
      const issue = mockAuditResult.aspects[1]?.issues[0];
      if (!issue) throw new Error('No issue found');
      const output = htmlReporter.renderIssue(issue);
      expect(output).toContain('package.json');
    });

    it('should include recommendation when present', () => {
      const issue = mockAuditResult.aspects[1]?.issues[0];
      if (!issue) throw new Error('No issue found');
      const output = htmlReporter.renderIssue(issue);
      expect(output).toContain('Update lodash to 4.17.21');
    });

    it('should render code context table when codeContext is present', () => {
      const issue: AuditIssue = {
        severity: 'high',
        message: 'Unused variable',
        filePath: 'src/app.ts',
        line: 3,
        codeContext: {
          lines: [
            { lineNumber: 1, content: 'import React from "react";', isIssueLine: false },
            { lineNumber: 2, content: '', isIssueLine: false },
            { lineNumber: 3, content: 'const unused = 42;', isIssueLine: true },
            { lineNumber: 4, content: '', isIssueLine: false },
          ],
        },
      };
      const output = htmlReporter.renderIssue(issue);
      expect(output).toContain('class="code-context"');
      expect(output).toContain('<table>');
      expect(output).toContain('class="issue-line"');
      expect(output).toContain('class="line-number"');
      expect(output).toContain('class="line-content"');
    });

    it('should mark only the issue line with issue-line class', () => {
      const issue: AuditIssue = {
        severity: 'medium',
        message: 'test',
        filePath: 'src/app.ts',
        line: 2,
        codeContext: {
          lines: [
            { lineNumber: 1, content: 'line one', isIssueLine: false },
            { lineNumber: 2, content: 'line two', isIssueLine: true },
            { lineNumber: 3, content: 'line three', isIssueLine: false },
          ],
        },
      };
      const output = htmlReporter.renderIssue(issue);
      const issueLineMatches = output.match(/class="issue-line"/g);
      expect(issueLineMatches).toHaveLength(1);
    });

    it('should fall back to pre snippet when no codeContext', () => {
      const issue: AuditIssue = {
        severity: 'medium',
        message: 'test',
        snippet: 'const x = 1;',
      };
      const output = htmlReporter.renderIssue(issue);
      expect(output).toContain('<pre>const x = 1;</pre>');
      expect(output).not.toContain('code-context');
    });

    it('should escape HTML in code context content', () => {
      const issue: AuditIssue = {
        severity: 'medium',
        message: 'test',
        filePath: 'src/app.ts',
        line: 1,
        codeContext: {
          lines: [{ lineNumber: 1, content: '<script>alert("xss")</script>', isIssueLine: true }],
        },
      };
      const output = htmlReporter.renderIssue(issue);
      expect(output).toContain('&lt;script&gt;');
      expect(output).not.toContain('<script>alert');
    });

    it('should render file link with data attributes when projectRoot is provided', () => {
      const issue: AuditIssue = {
        severity: 'high',
        message: 'test',
        filePath: 'src/app.ts',
        line: 10,
      };
      const output = htmlReporter.renderIssue(issue, '/Users/dev/my-project');
      expect(output).toContain('class="file-link"');
      expect(output).toContain('data-file="/Users/dev/my-project/src/app.ts"');
      expect(output).toContain('data-line="10"');
    });

    it('should render file link without data-line when line is absent', () => {
      const issue: AuditIssue = {
        severity: 'high',
        message: 'test',
        filePath: 'src/app.ts',
      };
      const output = htmlReporter.renderIssue(issue, '/Users/dev/my-project');
      expect(output).toContain('data-file="/Users/dev/my-project/src/app.ts"');
      expect(output).not.toContain('data-line');
    });

    it('should preserve absolute issue file path when projectRoot is provided', () => {
      const issue: AuditIssue = {
        severity: 'high',
        message: 'test',
        filePath: '/Users/dev/other-project/src/app.ts',
      };
      const output = htmlReporter.renderIssue(issue, '/Users/dev/my-project');
      expect(output).toContain('data-file="/Users/dev/other-project/src/app.ts"');
      expect(output).not.toContain(
        'data-file="/Users/dev/my-project/Users/dev/other-project/src/app.ts"',
      );
    });

    it('should not render link when projectRoot is not provided', () => {
      const issue: AuditIssue = {
        severity: 'high',
        message: 'test',
        filePath: 'src/app.ts',
        line: 10,
      };
      const output = htmlReporter.renderIssue(issue);
      expect(output).not.toContain('file-link');
      expect(output).not.toContain('data-file');
      expect(output).toContain('src/app.ts:10');
    });
  });

  describe('getScoreColor', () => {
    it('should return high color for scores >= 80', () => {
      expect(htmlReporter.getScoreColor(80)).toBe('var(--score-high)');
      expect(htmlReporter.getScoreColor(100)).toBe('var(--score-high)');
    });

    it('should return medium color for scores 50-79', () => {
      expect(htmlReporter.getScoreColor(50)).toBe('var(--score-medium)');
      expect(htmlReporter.getScoreColor(79)).toBe('var(--score-medium)');
    });

    it('should return low color for scores < 50', () => {
      expect(htmlReporter.getScoreColor(0)).toBe('var(--score-low)');
      expect(htmlReporter.getScoreColor(49)).toBe('var(--score-low)');
    });
  });

  describe('escapeHtml', () => {
    it('should escape ampersands', () => {
      expect(htmlReporter.escapeHtml('a & b')).toBe('a &amp; b');
    });

    it('should escape angle brackets', () => {
      expect(htmlReporter.escapeHtml('<script>')).toBe('&lt;script&gt;');
    });

    it('should escape double quotes', () => {
      expect(htmlReporter.escapeHtml('"hello"')).toBe('&quot;hello&quot;');
    });

    it('should escape single quotes', () => {
      expect(htmlReporter.escapeHtml("it's")).toBe('it&#039;s');
    });
  });

  describe('sanitizeId', () => {
    it('should convert to lowercase', () => {
      expect(htmlReporter.sanitizeId('TypeScript')).toBe('typescript');
    });

    it('should replace spaces and special chars with hyphens', () => {
      expect(htmlReporter.sanitizeId('Code Quality')).toBe('code-quality');
    });

    it('should strip leading and trailing hyphens', () => {
      expect(htmlReporter.sanitizeId(' test ')).toBe('test');
    });
  });

  describe('renderFilesScanned', () => {
    it('should render files scanned section when files are present', () => {
      const result: AuditResult = {
        ...mockAuditResult,
        filesScanned: ['src/app.ts', 'src/utils.ts', 'package.json'],
      };
      const html = htmlReporter.renderFilesScanned(result);
      expect(html).toContain('Files Scanned (3)');
      expect(html).toContain('src/app.ts');
      expect(html).toContain('src/utils.ts');
      expect(html).toContain('package.json');
      expect(html).toContain('files-search');
    });

    it('should return empty string when filesScanned is undefined', () => {
      const html = htmlReporter.renderFilesScanned(mockAuditResult);
      expect(html).toBe('');
    });

    it('should return empty string when filesScanned is empty', () => {
      const result: AuditResult = { ...mockAuditResult, filesScanned: [] };
      const html = htmlReporter.renderFilesScanned(result);
      expect(html).toBe('');
    });

    it('should escape HTML in file paths', () => {
      const result: AuditResult = {
        ...mockAuditResult,
        filesScanned: ['src/<script>.ts'],
      };
      const html = htmlReporter.renderFilesScanned(result);
      expect(html).toContain('&lt;script&gt;');
      expect(html).not.toContain('<script>');
    });

    it('should include files scanned section in full HTML output', () => {
      const result: AuditResult = {
        ...mockAuditResult,
        filesScanned: ['src/index.ts'],
      };
      const html = htmlReporter.generateHtml(result);
      expect(html).toContain('Files Scanned (1)');
      expect(html).toContain('src/index.ts');
    });
  });

  describe('type safety', () => {
    it('renders the trend versus the previous audit', () => {
      const output = htmlReporter.generateHtml(
        mockAuditResult,
        undefined,
        undefined,
        false,
        undefined,
        {
          aspectDeltas: [],
          isRegression: false,
          regressionThreshold: 10,
          typeSafetyTrend: [
            { metric: 'anyUsages', label: '', current: 6, previous: 4, delta: 2 },
            { metric: 'typeAssertions', label: '', current: 1, previous: 1, delta: 0 },
            { metric: 'nonNullAssertions', label: '', current: 0, previous: 3, delta: -3 },
          ],
        },
      );

      expect(output).toContain('Type Safety Trend');
      expect(output).toContain('<td>any usages</td><td>4</td><td>6</td><td>+2 ⚠️</td>');
      expect(output).toContain('<td>Non-null assertions</td><td>3</td><td>0</td><td>-3</td>');
    });

    it('flags a PR that adds type-safety escapes', () => {
      const output = htmlReporter.generateHtml({
        ...mockAuditResult,
        isPullRequestMode: true,
        typeSafetyDelta: { anyUsages: 0, typeAssertions: 0, nonNullAssertions: 2 },
      });

      expect(output).toContain('Type-safety regression:</strong> this change adds');
      expect(output).toContain('Non-null assertions +2');
    });
  });
});
