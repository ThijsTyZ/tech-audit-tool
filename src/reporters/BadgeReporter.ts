import { type AuditResult } from '../types';

export interface ShieldsIoEndpointBadge {
  readonly schemaVersion: 1;
  readonly label: string;
  readonly message: string;
  readonly color: string;
}

const scoreColorThresholds: ReadonlyArray<{ readonly minimum: number; readonly color: string }> = [
  { minimum: 90, color: 'brightgreen' },
  { minimum: 70, color: 'green' },
  { minimum: 50, color: 'yellow' },
  { minimum: 30, color: 'orange' },
  { minimum: 0, color: 'red' },
];

function getScoreColor(score: number): string {
  const match = scoreColorThresholds.find((threshold) => score >= threshold.minimum);
  return match?.color ?? 'red';
}

export const badgeReporter = {
  /**
   * Generates a shields.io "endpoint" badge JSON (schemaVersion 1) reflecting the
   * audit's overall score. Consumers render it via
   * `https://img.shields.io/endpoint?url=<raw-url-to-this-json>`.
   */
  generateBadge(result: AuditResult): string {
    const badge: ShieldsIoEndpointBadge = {
      schemaVersion: 1,
      label: 'tech-audit',
      message: `${result.overallScore.toString()}/100`,
      color: getScoreColor(result.overallScore),
    };
    return JSON.stringify(badge, null, 2);
  },
};
