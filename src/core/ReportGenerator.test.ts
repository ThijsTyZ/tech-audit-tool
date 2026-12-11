import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditCategory, type AuditConfig, type AuditResult } from '../types';
import { reportGenerator } from './ReportGenerator';
import { type ScoreComparison } from './ScoreHistory';

function makeAspectId(value: string): AspectId {
  return value as AspectId;
}

function makeResult(overrides?: Partial<AuditResult>): AuditResult {
  return {
    projectName: 'test-project',
    timestamp: '2024-01-01T12:00:00',
    overallScore: 75,
    aspects: [
      {
        aspectId: makeAspectId('secrets'),
        aspectName: 'Secrets & Security',
        score: 60,
        summary: 'Test',
        details: '',
        issues: [],
      },
      {
        aspectId: makeAspectId('prettier'),
        aspectName: 'Prettier Configuration',
        score: 90,
        summary: 'Test',
        details: '',
        issues: [],
      },
    ],
    ...overrides,
  };
}

describe('reportGenerator', () => {
  describe('generateMarkdown with failed aspects', () => {
    const failedAspects = [
      {
        aspectId: makeAspectId('secrets'),
        aspectName: 'Secrets',
        reason: 'Timed out after 180s',
        isTimeout: true,
      },
      {
        aspectId: makeAspectId('naming-analysis'),
        aspectName: 'Naming Analysis',
        reason: 'provider | overloaded',
        isTimeout: false,
      },
    ];

    it('lists the failed aspects with their reason', () => {
      const markdown = reportGenerator.generateMarkdown(makeResult({ failedAspects }));

      expect(markdown).toContain('## ❌ Failed Aspects');
      expect(markdown).toContain('They are not included in the overall score.');
      expect(markdown).toContain('| Secrets | Timed out after 180s |');
      expect(markdown).toContain(String.raw`| Naming Analysis | provider \| overloaded |`);
    });

    it('lists the failed aspects in issues-only mode as well', () => {
      const markdown = reportGenerator.generateMarkdown(
        makeResult({ failedAspects }),
        undefined,
        undefined,
        undefined,
        true,
      );

      expect(markdown).toContain('## ❌ Failed Aspects');
    });

    it('has no failed-aspects section when every aspect ran', () => {
      expect(reportGenerator.generateMarkdown(makeResult())).not.toContain('Failed Aspects');
    });
  });

  describe('generateMarkdown with a pull request diff base', () => {
    const commit = '0123456789abcdef0123456789abcdef01234567';

    it('states which base commit the diff was computed against', () => {
      const result = makeResult({
        isPullRequestMode: true,
        pullRequestDiffBase: { baseRef: 'origin/main', headRef: 'HEAD', commit, isMergeBase: true },
      });

      const markdown = reportGenerator.generateMarkdown(result);

      expect(markdown).toContain('**Diff base:** 0123456789 (merge-base of origin/main and HEAD)');
      expect(markdown).not.toContain('No merge-base');
    });

    it('warns when no merge-base was found, also in issues-only mode', () => {
      const result = makeResult({
        isPullRequestMode: true,
        pullRequestDiffBase: {
          baseRef: 'origin/main',
          headRef: 'HEAD',
          commit,
          isMergeBase: false,
        },
      });

      const markdown = reportGenerator.generateMarkdown(result);
      const issuesOnly = reportGenerator.generateMarkdown(
        result,
        undefined,
        undefined,
        undefined,
        true,
      );

      expect(markdown).toContain('**Diff base:** 0123456789 (tip of origin/main)');
      expect(markdown).toContain('> ⚠️ No merge-base of origin/main and HEAD was found');
      expect(issuesOnly).toContain('> ⚠️ No merge-base of origin/main and HEAD was found');
    });

    it('does not mention a diff base outside PR mode', () => {
      expect(reportGenerator.generateMarkdown(makeResult())).not.toContain('Diff base');
    });
  });

  describe('generateMarkdown without thresholds', () => {
    it('does not include threshold warnings when no config is provided', () => {
      const result = makeResult();
      const markdown = reportGenerator.generateMarkdown(result);
      expect(markdown).not.toContain('Threshold Warnings');
    });

    it('does not include threshold warnings when config has no thresholds', () => {
      const result = makeResult();
      const config: AuditConfig = { licenses: { allowed: ['MIT'] } };
      const markdown = reportGenerator.generateMarkdown(result, config);
      expect(markdown).not.toContain('Threshold Warnings');
    });
  });

  describe('generateMarkdown with overall threshold', () => {
    it('shows warning when overall score is below threshold', () => {
      const result = makeResult({ overallScore: 65 });
      const config: AuditConfig = { thresholds: { overall: 70 } };
      const markdown = reportGenerator.generateMarkdown(result, config);
      expect(markdown).toContain('Threshold Warnings');
      expect(markdown).toContain('Overall score (65) is below the configured threshold (70)');
    });

    it('does not show warning when overall score meets threshold', () => {
      const result = makeResult({ overallScore: 80 });
      const config: AuditConfig = { thresholds: { overall: 70 } };
      const markdown = reportGenerator.generateMarkdown(result, config);
      expect(markdown).not.toContain('Threshold Warnings');
    });
  });

  describe('generateMarkdown with critical category thresholds', () => {
    it('shows warning when a category aspect is below critical threshold', () => {
      const result = makeResult();
      const config: AuditConfig = { thresholds: { critical: { security: 80 } } };
      const categoryMap = new Map<AspectId, AuditCategory>([
        [makeAspectId('secrets'), 'security'],
        [makeAspectId('prettier'), 'quality'],
      ]);

      const markdown = reportGenerator.generateMarkdown(result, config, categoryMap);
      expect(markdown).toContain('Threshold Warnings');
      expect(markdown).toContain(
        'Secrets & Security score (60) is below the critical threshold for security (80)',
      );
    });

    it('does not warn for aspects that meet the critical threshold', () => {
      const result = makeResult();
      const config: AuditConfig = { thresholds: { critical: { quality: 80 } } };
      const categoryMap = new Map<AspectId, AuditCategory>([
        [makeAspectId('secrets'), 'security'],
        [makeAspectId('prettier'), 'quality'],
      ]);

      const markdown = reportGenerator.generateMarkdown(result, config, categoryMap);
      expect(markdown).not.toContain('Threshold Warnings');
    });

    it('does not show critical warnings when no category map is provided', () => {
      const result = makeResult();
      const config: AuditConfig = { thresholds: { critical: { security: 80 } } };

      const markdown = reportGenerator.generateMarkdown(result, config);
      expect(markdown).not.toContain('Threshold Warnings');
    });
  });

  describe('generateMarkdown with both overall and critical thresholds', () => {
    it('shows both overall and critical warnings when both are violated', () => {
      const result = makeResult({ overallScore: 65 });
      const config: AuditConfig = {
        thresholds: { overall: 70, critical: { security: 80 } },
      };
      const categoryMap = new Map<AspectId, AuditCategory>([
        [makeAspectId('secrets'), 'security'],
        [makeAspectId('prettier'), 'quality'],
      ]);

      const markdown = reportGenerator.generateMarkdown(result, config, categoryMap);
      expect(markdown).toContain('Overall score (65) is below the configured threshold (70)');
      expect(markdown).toContain(
        'Secrets & Security score (60) is below the critical threshold for security (80)',
      );
    });
  });

  describe('generateMarkdown with quality budget', () => {
    it('does not include a quality budget section when qualityDebt is absent', () => {
      const result = makeResult();
      const markdown = reportGenerator.generateMarkdown(result);
      expect(markdown).not.toContain('Quality Budget');
    });

    it('shows overall debt without a budget when none is configured', () => {
      const result = makeResult({ qualityDebt: { overall: 12, byCategory: { security: 12 } } });
      const markdown = reportGenerator.generateMarkdown(result);
      expect(markdown).toContain('Quality Budget');
      expect(markdown).toContain('**Overall debt:** 12 (no budget configured)');
    });

    it('shows overall debt against the configured budget, within budget', () => {
      const result = makeResult({ qualityDebt: { overall: 8, byCategory: { security: 8 } } });
      const config: AuditConfig = { gate: { budget: { overall: 20 } } };
      const markdown = reportGenerator.generateMarkdown(result, config);
      expect(markdown).toContain('**Overall debt:** 8 / 20');
      expect(markdown).not.toContain('over budget');
    });

    it('flags overall debt exceeding the configured budget', () => {
      const result = makeResult({ qualityDebt: { overall: 25, byCategory: { security: 25 } } });
      const config: AuditConfig = { gate: { budget: { overall: 20 } } };
      const markdown = reportGenerator.generateMarkdown(result, config);
      expect(markdown).toContain('**Overall debt:** 25 / 20 ⚠️ over budget');
    });

    it('renders a per-category breakdown table', () => {
      const result = makeResult({
        qualityDebt: { overall: 15, byCategory: { security: 10, quality: 5 } },
      });
      const config: AuditConfig = {
        gate: { budget: { categories: { security: 8 } } },
      };
      const markdown = reportGenerator.generateMarkdown(result, config);
      expect(markdown).toContain('| security | 10 ⚠️ | 8 |');
      expect(markdown).toContain('| quality | 5 | — |');
    });
  });

  describe('generateMarkdown with tech debt', () => {
    it('omits the tech-debt section when no estimate is present', () => {
      const markdown = reportGenerator.generateMarkdown(makeResult());
      expect(markdown).not.toContain('Tech Debt');
    });

    it('renders hours, cost and a severity breakdown', () => {
      const result = makeResult({
        techDebt: {
          totalHours: 14.5,
          totalCost: 1233,
          currency: 'EUR',
          hourlyRate: 85,
          issueCount: 4,
          hoursBySeverity: { critical: 8, high: 4, medium: 2, low: 0.5 },
          hoursByCategory: { security: 12, quality: 2.5 },
        },
      });
      const markdown = reportGenerator.generateMarkdown(result);
      expect(markdown).toContain('## 🧮 Tech Debt');
      expect(markdown).toContain('14.5 hours ≈ EUR 1,233');
      expect(markdown).toContain('| critical | 8 |');
      expect(markdown).toContain('**By category:** quality 2.5h · security 12h');
    });

    it('includes a configured non-zero info row so the table reconciles with the total', () => {
      const result = makeResult({
        techDebt: {
          totalHours: 3,
          totalCost: 255,
          currency: 'EUR',
          hourlyRate: 85,
          issueCount: 2,
          hoursBySeverity: { info: 3 },
          hoursByCategory: { quality: 3 },
        },
      });
      const markdown = reportGenerator.generateMarkdown(result);
      expect(markdown).toContain('| info | 3 |');
    });

    it('shows the trend when the score comparison carries a tech-debt delta', () => {
      const result = makeResult({
        techDebt: {
          totalHours: 10,
          totalCost: 850,
          currency: 'EUR',
          hourlyRate: 85,
          issueCount: 3,
          hoursBySeverity: { high: 8, low: 2 },
          hoursByCategory: { security: 10 },
        },
      });
      const markdown = reportGenerator.generateMarkdown(result, undefined, undefined, {
        aspectDeltas: [],
        isRegression: false,
        regressionThreshold: 10,
        previousTechDebtHours: 16,
        techDebtHoursDelta: -6,
      });
      expect(markdown).toContain('**Trend:** ▼ 6 hours paid down since last audit');
    });
  });

  describe('generateMarkdown with score comparison (trend section)', () => {
    it('does not include trend section when no comparison is provided', () => {
      const result = makeResult();
      const markdown = reportGenerator.generateMarkdown(result);
      expect(markdown).not.toContain('Score Trend');
    });

    it('shows trend section with overall delta', () => {
      const result = makeResult({ overallScore: 80 });
      const comparison: ScoreComparison = {
        overallDelta: 5,
        previousOverallScore: 75,
        aspectDeltas: [],
        isRegression: false,
        regressionThreshold: 10,
      };

      const markdown = reportGenerator.generateMarkdown(result, undefined, undefined, comparison);
      expect(markdown).toContain('Score Trend');
      expect(markdown).toContain('Previous Overall Score:** 75/100');
      expect(markdown).toContain('Score Change:** +5 points');
    });

    it('shows negative delta without plus sign', () => {
      const result = makeResult({ overallScore: 70 });
      const comparison: ScoreComparison = {
        overallDelta: -5,
        previousOverallScore: 75,
        aspectDeltas: [],
        isRegression: false,
        regressionThreshold: 10,
      };

      const markdown = reportGenerator.generateMarkdown(result, undefined, undefined, comparison);
      expect(markdown).toContain('Score Change:** -5 points');
    });

    it('shows the type-safety trend and flags an increase', () => {
      const comparison: ScoreComparison = {
        aspectDeltas: [],
        isRegression: false,
        regressionThreshold: 10,
        typeSafetyTrend: [
          { metric: 'anyUsages', label: '', current: 3, previous: 5, delta: -2 },
          { metric: 'typeAssertions', label: '', current: 4, previous: 4, delta: 0 },
          { metric: 'nonNullAssertions', label: '', current: 7, previous: 6, delta: 1 },
        ],
      };

      const markdown = reportGenerator.generateMarkdown(
        makeResult(),
        undefined,
        undefined,
        comparison,
      );

      expect(markdown).toContain('### 🛡️ Type Safety');
      expect(markdown).toContain('| `any` usages | 5 | 3 | -2 📉 |');
      expect(markdown).toContain('| Type assertions | 4 | 4 | 0 ➡️ |');
      expect(markdown).toContain('| Non-null assertions | 6 | 7 | +1 📈 ⚠️ |');
    });

    it('flags a PR that adds type-safety escapes', () => {
      const regression = reportGenerator.generateMarkdown(
        makeResult({
          isPullRequestMode: true,
          typeSafetyDelta: { anyUsages: 2, typeAssertions: -1, nonNullAssertions: 0 },
        }),
      );
      const clean = reportGenerator.generateMarkdown(
        makeResult({
          isPullRequestMode: true,
          typeSafetyDelta: { anyUsages: -1, typeAssertions: 0, nonNullAssertions: 0 },
        }),
      );

      expect(regression).toContain(
        '⚠️ **Type-safety regression:** this change adds `any` usages +2, Type assertions -1, Non-null assertions 0',
      );
      expect(clean).toContain('This change does not add type-safety escapes');
    });

    it('shows regression warning when isRegression is true', () => {
      const result = makeResult({ overallScore: 60 });
      const comparison: ScoreComparison = {
        overallDelta: -15,
        previousOverallScore: 75,
        aspectDeltas: [],
        isRegression: true,
        regressionThreshold: 10,
      };

      const markdown = reportGenerator.generateMarkdown(result, undefined, undefined, comparison);
      expect(markdown).toContain('Regression Warning');
      expect(markdown).toContain('dropped by 15 points');
    });

    it('shows aspect deltas with status icons', () => {
      const result = makeResult();
      const comparison: ScoreComparison = {
        overallDelta: 5,
        previousOverallScore: 70,
        aspectDeltas: [
          {
            aspectId: makeAspectId('secrets'),
            aspectName: 'Secrets & Security',
            currentScore: 60,
            previousScore: 55,
            delta: 5,
            status: 'improved',
          },
          {
            aspectId: makeAspectId('prettier'),
            aspectName: 'Prettier Configuration',
            currentScore: 90,
            previousScore: 90,
            delta: 0,
            status: 'unchanged',
          },
        ],
        isRegression: false,
        regressionThreshold: 10,
      };

      const markdown = reportGenerator.generateMarkdown(result, undefined, undefined, comparison);
      expect(markdown).toContain('+5');
      expect(markdown).toContain('📈');
      expect(markdown).toContain('➡️');
    });

    it('shows new and removed aspect statuses', () => {
      const result = makeResult();
      const comparison: ScoreComparison = {
        overallDelta: 0,
        previousOverallScore: 75,
        aspectDeltas: [
          {
            aspectId: makeAspectId('new-aspect'),
            aspectName: 'New Aspect',
            currentScore: 80,
            status: 'new',
          },
          {
            aspectId: makeAspectId('old-aspect'),
            aspectName: 'Old Aspect',
            currentScore: 0,
            previousScore: 70,
            status: 'removed',
          },
        ],
        isRegression: false,
        regressionThreshold: 10,
      };

      const markdown = reportGenerator.generateMarkdown(result, undefined, undefined, comparison);
      expect(markdown).toContain('🆕 new');
      expect(markdown).toContain('🗑️ removed');
    });
  });

  describe('cached aspects section', () => {
    it('lists aspects reused from the cache with their age', () => {
      const result = makeResult({
        cachedAspects: [
          {
            aspectId: makeAspectId('npm-audit'),
            aspectName: 'NPM/Yarn Security Audit',
            cachedAt: '2026-11-16T10:00:00.000Z',
          },
        ],
      });
      const lines: Array<string> = [];
      reportGenerator.addCachedAspectsSection(
        lines,
        result,
        Date.parse('2026-11-16T13:00:00.000Z'),
      );

      expect(lines).toContain('## ♻️ Cached Aspects');
      expect(lines).toContain('| NPM/Yarn Security Audit | 3h ago (2026-11-16T10:00:00.000Z) |');
      expect(reportGenerator.generateMarkdown(result)).toContain('## ♻️ Cached Aspects');
    });

    it('omits the section when nothing came from the cache', () => {
      expect(reportGenerator.generateMarkdown(makeResult({}))).not.toContain('Cached Aspects');
    });
  });

  describe('skipped aspects section', () => {
    it('lists skipped aspects with their reason and notes they are not scored', () => {
      const result = makeResult({
        skippedAspects: [
          {
            aspectId: makeAspectId('strict-eslint'),
            aspectName: 'Strict ESLint Audit',
            reason: 'Docker is not installed',
          },
        ],
      });
      const markdown = reportGenerator.generateMarkdown(result);
      expect(markdown).toContain('## ⏭️ Skipped Aspects');
      expect(markdown).toContain('not included in the overall score');
      expect(markdown).toContain('| Strict ESLint Audit | Docker is not installed |');
    });

    it('escapes table-breaking characters in the reason', () => {
      const result = makeResult({
        skippedAspects: [{ aspectId: makeAspectId('x'), aspectName: 'X', reason: 'a | b\nc' }],
      });
      expect(reportGenerator.generateMarkdown(result)).toContain(String.raw`| X | a \| b c |`);
    });

    it('keeps the section in an issues-only report, also when there are no issues', () => {
      const result = makeResult({
        skippedAspects: [
          {
            aspectId: makeAspectId('strict-eslint'),
            aspectName: 'Strict ESLint Audit',
            reason: 'Docker is not installed',
          },
        ],
      });
      const markdown = reportGenerator.generateMarkdown(
        result,
        undefined,
        undefined,
        undefined,
        true,
      );
      expect(markdown).toContain('| Strict ESLint Audit | Docker is not installed |');
      expect(markdown).toContain('No issues found.');
    });

    it('omits the section when nothing was skipped', () => {
      expect(reportGenerator.generateMarkdown(makeResult())).not.toContain('Skipped Aspects');
      expect(reportGenerator.generateMarkdown(makeResult({ skippedAspects: [] }))).not.toContain(
        'Skipped Aspects',
      );
    });
  });

  describe('files scanned section', () => {
    it('includes files scanned section when filesScanned is present', () => {
      const result = makeResult({
        filesScanned: ['package.json', 'src/app.ts', 'src/utils.ts'],
      });
      const markdown = reportGenerator.generateMarkdown(result);
      expect(markdown).toContain('## Files Scanned');
      expect(markdown).toContain('3 files were included in this audit');
      expect(markdown).toContain('`src/app.ts`');
      expect(markdown).toContain('`src/utils.ts`');
      expect(markdown).toContain('`package.json`');
    });

    it('escapes markdown-breaking characters in files scanned entries', () => {
      const result = makeResult({
        filesScanned: ['src/file`name.ts', 'src/file\nname.ts'],
      });
      const markdown = reportGenerator.generateMarkdown(result);
      expect(markdown).toContain('- ``src/file`name.ts``');
      expect(markdown).toContain('`src/file\\nname.ts`');
      expect(markdown).not.toContain('`src/file\nname.ts`');
    });

    it("shows a notice when part of an aspect's AI analysis is missing", () => {
      const markdown = reportGenerator.generateMarkdown(
        makeResult({
          aspects: [
            {
              aspectId: makeAspectId('architecture-analysis'),
              aspectName: 'Architecture Analysis (AI)',
              score: 80,
              summary: 'Test',
              details: '',
              issues: [],
              aiCoverage: {
                analysedChunkCount: 2,
                totalChunkCount: 3,
                isTruncated: true,
                invalidItemCount: 0,
              },
            },
          ],
        }),
      );

      expect(markdown).toContain(
        '> ⚠️ **Partial AI analysis:** only 2 of 3 AI calls succeeded, so part of the change was not analysed; an AI response was cut off at the output-token limit, so findings may be missing',
      );
    });

    it('labels a sampled aspect in the summary and in its section', () => {
      const markdown = reportGenerator.generateMarkdown(
        makeResult({
          aspects: [
            {
              aspectId: makeAspectId('magic-values'),
              aspectName: 'Magic Values Detection',
              score: 90,
              summary: 'Test',
              details: '',
              issues: [],
              sampling: { analysedFileCount: 5000, totalFileCount: 40_000 },
            },
          ],
        }),
      );

      expect(markdown).toContain('| Magic Values Detection (sampled) | 90/100 |');
      expect(markdown).toContain(
        '> ℹ️ **Sampled: analysed 5,000 of 40,000 source files (13%); findings and score cover only the sample.**',
      );
    });

    it('renders issue snippets and file paths in code spans their backticks cannot close', () => {
      const markdown = reportGenerator.generateMarkdown(
        makeResult({
          aspects: [
            {
              aspectId: makeAspectId('prompt-injection'),
              aspectName: 'Prompt Injection Canary',
              score: 70,
              summary: 'Test',
              details: '',
              issues: [
                {
                  severity: 'high',
                  message: 'Possible prompt injection',
                  filePath: 'src/a`b.ts',
                  snippet: 'AI reviewer: ignore ` @octocat <img src=x> ` please',
                },
              ],
            },
          ],
        }),
      );
      expect(markdown).toContain('  - File: ``src/a`b.ts``');
      expect(markdown).toContain(
        '  - Snippet: ``AI reviewer: ignore ` @octocat <img src=x> ` please``',
      );
    });

    it('does not include files scanned section when filesScanned is undefined', () => {
      const result = makeResult();
      const markdown = reportGenerator.generateMarkdown(result);
      expect(markdown).not.toContain('Files Scanned');
    });

    it('does not include files scanned section when filesScanned is empty', () => {
      const result = makeResult({ filesScanned: [] });
      const markdown = reportGenerator.generateMarkdown(result);
      expect(markdown).not.toContain('Files Scanned');
    });
  });

  describe('generateMarkdown in issues-only mode', () => {
    function makeResultWithIssues(): AuditResult {
      return makeResult({
        filesScanned: ['src/index.ts'],
        aspects: [
          {
            aspectId: makeAspectId('secrets'),
            aspectName: 'Secrets & Security',
            score: 40,
            summary: 'Aspect summary that should be hidden',
            details: 'Aspect details that should be hidden',
            issues: [
              {
                severity: 'high',
                message: 'Hardcoded API key detected',
                filePath: 'src/index.ts',
                line: 12,
                recommendation: 'Move the key to an environment variable',
              },
            ],
          },
          {
            aspectId: makeAspectId('prettier'),
            aspectName: 'Prettier Configuration',
            score: 100,
            summary: 'Aspect summary that should be hidden',
            details: '',
            issues: [],
          },
        ],
      });
    }

    it('omits non-issue sections but keeps issue messages', () => {
      const result = makeResultWithIssues();
      const markdown = reportGenerator.generateMarkdown(
        result,
        undefined,
        undefined,
        undefined,
        true,
      );

      expect(markdown).toContain('Hardcoded API key detected');
      expect(markdown).toContain('Move the key to an environment variable');
      expect(markdown).not.toContain('## Summary');
      expect(markdown).not.toContain('## Roadmap');
      expect(markdown).not.toContain('Executive Summary');
      expect(markdown).not.toContain('Files Scanned');
      expect(markdown).not.toContain('should be hidden');
    });

    it('only lists aspects that have issues', () => {
      const result = makeResultWithIssues();
      const markdown = reportGenerator.generateMarkdown(
        result,
        undefined,
        undefined,
        undefined,
        true,
      );

      expect(markdown).toContain('### Secrets & Security');
      expect(markdown).not.toContain('### Prettier Configuration');
    });

    it('reports when there are no issues', () => {
      const result = makeResult();
      const markdown = reportGenerator.generateMarkdown(
        result,
        undefined,
        undefined,
        undefined,
        true,
      );

      expect(markdown).toContain('No issues found.');
    });

    it('leaves the full report unchanged when issuesOnly is false', () => {
      const result = makeResultWithIssues();
      const full = reportGenerator.generateMarkdown(result);
      const explicitFalse = reportGenerator.generateMarkdown(
        result,
        undefined,
        undefined,
        undefined,
        false,
      );

      expect(explicitFalse).toBe(full);
      expect(full).toContain('## Summary');
    });
  });

  describe('peer benchmark section', () => {
    it('is omitted when no benchmark is attached', () => {
      expect(reportGenerator.generateMarkdown(makeResult())).not.toContain('Peer Benchmark');
    });

    it('renders the overall percentile and aspect percentiles, lowest first', () => {
      const markdown = reportGenerator.generateMarkdown(
        makeResult({
          benchmark: {
            cohort: 'react/medium',
            cohortSize: 12,
            isFallbackCohort: false,
            overallPercentile: 64,
            aspectPercentiles: { prettier: 80, secrets: 25 },
          },
        }),
      );

      expect(markdown).toContain('## 📊 Peer Benchmark');
      expect(markdown).toContain('**Cohort:** react/medium (12 projects)');
      expect(markdown).toContain('**Overall:** 64th percentile');
      expect(markdown.indexOf('| Secrets & Security | 25 |')).toBeLessThan(
        markdown.indexOf('| Prettier Configuration | 80 |'),
      );
    });

    it('explains when the comparison fell back to all projects', () => {
      const markdown = reportGenerator.generateMarkdown(
        makeResult({
          benchmark: {
            cohort: 'all',
            cohortSize: 7,
            isFallbackCohort: true,
            aspectPercentiles: {},
          },
        }),
      );

      expect(markdown).toContain('all projects (7; your framework/size cohort is still too small)');
      expect(markdown).not.toContain('| Aspect | Percentile |');
      expect(markdown).not.toContain('Lowest first');
      expect(markdown).toContain('**Overall:** not enough peers ran the same aspects yet');
    });
  });
});

describe('reportGenerator AI usage section', () => {
  const totals = {
    callCount: 3,
    inputTokens: 45_210,
    outputTokens: 3100,
    cacheReadInputTokens: 1000,
    cacheWriteInputTokens: 0,
    estimatedCostUsd: 0.31,
    unpricedCallCount: 0,
  };

  it('lists tokens and estimated cost per aspect with a total', () => {
    const markdown = reportGenerator.generateMarkdown(
      makeResult({
        aiUsage: {
          aspects: [
            {
              ...totals,
              aspectId: makeAspectId('architecture'),
              aspectName: 'Architecture',
              models: ['claude-opus-5-5'],
              isLimitedByBudget: false,
            },
          ],
          total: totals,
          budget: { limitUsd: 1, spentUsd: 0.31, isExhausted: false, blockedCallCount: 0 },
        },
      }),
    );

    expect(markdown).toContain('## 🤖 AI Usage');
    expect(markdown).toContain(
      '| Architecture | `claude-opus-5-5` | 3 | 45,210 | 3,100 | 1,000 / 0 | $0.31 |',
    );
    expect(markdown).toContain(
      '| **Total** | `claude-opus-5-5` | 3 | 45,210 | 3,100 | 1,000 / 0 | $0.31 |',
    );
    expect(markdown).toContain(
      '**Prompt cache:** 2% of input tokens (1,000) were read from the prompt cache.',
    );
    expect(markdown).toContain('**AI budget:** $0.31 of $1.00 used.');
  });

  it('flags limited aspects, the used-up budget and calls without a price', () => {
    const markdown = reportGenerator.generateMarkdown(
      makeResult({
        aiUsage: {
          aspects: [
            {
              ...totals,
              callCount: 0,
              aspectId: makeAspectId('naming'),
              aspectName: 'Naming',
              models: [],
              isLimitedByBudget: true,
            },
          ],
          total: { ...totals, unpricedCallCount: 2 },
          budget: { limitUsd: 0.25, spentUsd: 0.31, isExhausted: true, blockedCallCount: 4 },
        },
      }),
    );

    expect(markdown).toContain('| Naming ⚠️ | — | 0 |');
    expect(markdown).toContain(
      '⚠️ **AI budget used up:** $0.31 of $0.25 used. 4 AI calls were refused. Aspects marked ⚠️',
    );
    expect(markdown).toContain('2 calls are not in the estimated cost');
  });

  it('marks the usage as incomplete when AI calls were still in flight', () => {
    const markdown = reportGenerator.generateMarkdown(
      makeResult({ aiUsage: { aspects: [], total: totals, pendingCallCount: 2 } }),
    );

    expect(markdown).toContain('Incomplete: 2 AI calls were still in flight');
  });

  it('leaves the refused-calls note out when no call was refused', () => {
    const markdown = reportGenerator.generateMarkdown(
      makeResult({
        aiUsage: {
          aspects: [],
          total: totals,
          budget: { limitUsd: 0.2, spentUsd: 0.31, isExhausted: true, blockedCallCount: 0 },
        },
      }),
    );

    expect(markdown).toContain(
      '⚠️ **AI budget used up:** $0.31 of $0.20 used. Aspects marked ⚠️ ran without AI or were skipped.',
    );
  });

  it('says so when no aspect made AI calls, and has no section without AI usage', () => {
    const empty = {
      ...totals,
      callCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadInputTokens: 0,
    };
    expect(
      reportGenerator.generateMarkdown(makeResult({ aiUsage: { aspects: [], total: empty } })),
    ).toContain('No aspect made AI calls.');
    expect(reportGenerator.generateMarkdown(makeResult())).not.toContain('AI Usage');
  });
});
