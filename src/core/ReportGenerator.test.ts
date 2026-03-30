import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditCategory, type AuditConfig, type AuditResult } from '../types';
import { reportGenerator } from './ReportGenerator';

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
});
