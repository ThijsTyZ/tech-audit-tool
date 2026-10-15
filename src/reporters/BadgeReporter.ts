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

// Hex values of the shields.io named colors used above, for the self-rendered SVG badge.
const shieldsColorHex: Readonly<Record<string, string>> = {
  brightgreen: '#4c1',
  green: '#97ca00',
  yellow: '#dfb317',
  orange: '#fe7d37',
  red: '#e05d44',
};

const badgeLabel = 'tech-audit';
const badgeFontSize = 11;
const badgeHeight = 20;
const badgeHorizontalPadding = 6;
// Approximate average glyph width of 11px Verdana; precise enough for short ASCII labels.
const averageCharacterWidth = 7;

function getScoreColor(score: number): string {
  const match = scoreColorThresholds.find((threshold) => score >= threshold.minimum);
  return match?.color ?? 'red';
}

function getTextWidth(text: string): number {
  return text.length * averageCharacterWidth;
}

function escapeXml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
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

  /**
   * Renders the same badge as a self-contained flat SVG, so it can be embedded
   * where shields.io cannot fetch the endpoint JSON (e.g. a private repository,
   * where the image is served to signed-in viewers via `github.com/<owner>/<repo>/raw/...`).
   */
  generateSvgBadge(result: AuditResult): string {
    const message = `${result.overallScore.toString()}/100`;
    const color = shieldsColorHex[getScoreColor(result.overallScore)] ?? '#e05d44';
    const labelWidth = getTextWidth(badgeLabel) + badgeHorizontalPadding * 2;
    const messageWidth = getTextWidth(message) + badgeHorizontalPadding * 2;
    const totalWidth = labelWidth + messageWidth;
    const textBaseline = 14;
    const label = escapeXml(badgeLabel);
    const value = escapeXml(message);

    return [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth.toString()}" height="${badgeHeight.toString()}" role="img" aria-label="${label}: ${value}">`,
      `  <title>${label}: ${value}</title>`,
      `  <rect width="${labelWidth.toString()}" height="${badgeHeight.toString()}" fill="#555"/>`,
      `  <rect x="${labelWidth.toString()}" width="${messageWidth.toString()}" height="${badgeHeight.toString()}" fill="${color}"/>`,
      `  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="${badgeFontSize.toString()}">`,
      `    <text x="${(labelWidth / 2).toString()}" y="${textBaseline.toString()}">${label}</text>`,
      `    <text x="${(labelWidth + messageWidth / 2).toString()}" y="${textBaseline.toString()}">${value}</text>`,
      '  </g>',
      '</svg>',
      '',
    ].join('\n');
  },
};
