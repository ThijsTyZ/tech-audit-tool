import { describe, expect, it } from 'vitest';

import { type AuditResult } from '../types';
import { badgeReporter, type ShieldsIoEndpointBadge } from './BadgeReporter';

function makeResult(overallScore: number): AuditResult {
  return {
    projectName: 'test-project',
    timestamp: '2024-01-01T00:00:00.000Z',
    overallScore,
    aspects: [],
  };
}

describe('badgeReporter', () => {
  describe('generateBadge', () => {
    it('produces valid JSON matching the shields.io endpoint schema', () => {
      const output = badgeReporter.generateBadge(makeResult(85));
      const parsed = JSON.parse(output) as ShieldsIoEndpointBadge;
      expect(parsed.schemaVersion).toBe(1);
      expect(parsed.label).toBe('tech-audit');
      expect(parsed.message).toBe('85/100');
    });

    it('uses brightgreen for scores 90 and above', () => {
      const parsed = JSON.parse(
        badgeReporter.generateBadge(makeResult(95)),
      ) as ShieldsIoEndpointBadge;
      expect(parsed.color).toBe('brightgreen');
    });

    it('uses green for scores between 70 and 89', () => {
      const parsed = JSON.parse(
        badgeReporter.generateBadge(makeResult(70)),
      ) as ShieldsIoEndpointBadge;
      expect(parsed.color).toBe('green');
    });

    it('uses yellow for scores between 50 and 69', () => {
      const parsed = JSON.parse(
        badgeReporter.generateBadge(makeResult(50)),
      ) as ShieldsIoEndpointBadge;
      expect(parsed.color).toBe('yellow');
    });

    it('uses orange for scores between 30 and 49', () => {
      const parsed = JSON.parse(
        badgeReporter.generateBadge(makeResult(30)),
      ) as ShieldsIoEndpointBadge;
      expect(parsed.color).toBe('orange');
    });

    it('uses red for scores below 30', () => {
      const parsed = JSON.parse(
        badgeReporter.generateBadge(makeResult(10)),
      ) as ShieldsIoEndpointBadge;
      expect(parsed.color).toBe('red');
    });

    it('uses red for a score of exactly 0', () => {
      const parsed = JSON.parse(
        badgeReporter.generateBadge(makeResult(0)),
      ) as ShieldsIoEndpointBadge;
      expect(parsed.color).toBe('red');
      expect(parsed.message).toBe('0/100');
    });
  });
});
