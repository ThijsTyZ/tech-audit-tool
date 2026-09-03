import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditCategory, type AuditResult } from '../types';
import { pdfReporter } from './PdfReporter';

function makeResult(overrides: Partial<AuditResult> = {}): AuditResult {
  return {
    projectName: 'test-project',
    timestamp: '2024-01-01T00:00:00.000Z',
    overallScore: 65,
    aspects: [
      {
        aspectId: 'typescript' as AspectId,
        aspectName: 'TypeScript Configuration',
        score: 90,
        summary: 'Well configured.',
        details: '',
        issues: [],
      },
      {
        aspectId: 'npm-audit' as AspectId,
        aspectName: 'NPM Audit',
        score: 40,
        summary: 'Vulnerable dependencies found.',
        details: '',
        issues: [
          {
            severity: 'critical',
            message: 'Critical vulnerability in lodash',
            filePath: 'package.json',
            line: 12,
          },
          {
            severity: 'medium',
            message: 'Outdated dependency',
          },
        ],
      },
    ],
    ...overrides,
  };
}

describe('pdfReporter', () => {
  describe('generatePdf', () => {
    it('produces a valid PDF buffer', async () => {
      const buffer = await pdfReporter.generatePdf(makeResult());
      expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(buffer.length).toBeGreaterThan(100);
    });

    it('resolves with a non-trivial buffer for a project with no issues', async () => {
      const buffer = await pdfReporter.generatePdf(
        makeResult({
          aspects: [
            {
              aspectId: 'typescript' as AspectId,
              aspectName: 'TypeScript Configuration',
              score: 100,
              summary: 'Perfect.',
              details: '',
              issues: [],
            },
          ],
        }),
      );
      expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    });

    it('accepts aspect category metadata without throwing', async () => {
      const aspectCategories = new Map<AspectId, AuditCategory>([
        ['typescript' as AspectId, 'typescript'],
        ['npm-audit' as AspectId, 'security'],
      ]);
      const buffer = await pdfReporter.generatePdf(makeResult(), aspectCategories);
      expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    });

    it('includes production readiness details when present', async () => {
      const buffer = await pdfReporter.generatePdf(
        makeResult({
          productionReadiness: {
            level: 4,
            label: 'Needs Work',
            mustFixCount: 2,
            shouldImproveCount: 1,
            blockers: ['Critical vulnerability must be fixed'],
          },
        }),
      );
      expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(buffer.length).toBeGreaterThan(100);
    });

    it('handles a large number of issues by paginating', async () => {
      const manyIssues = Array.from({ length: 60 }, (_unused, index) => ({
        severity: 'low' as const,
        message: `Issue number ${index.toString()}`,
      }));
      const buffer = await pdfReporter.generatePdf(
        makeResult({
          aspects: [
            {
              aspectId: 'quality' as AspectId,
              aspectName: 'Quality',
              score: 50,
              summary: 'Many issues.',
              details: '',
              issues: manyIssues,
            },
          ],
        }),
      );
      expect(buffer.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    });
  });
});
