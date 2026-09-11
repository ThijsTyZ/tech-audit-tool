import { type AchievementSummary } from '../core/Achievements';
import { type AuditResult } from '../types';

const scoreColorThresholds: ReadonlyArray<{ readonly minimum: number; readonly color: string }> = [
  { minimum: 90, color: '#2EA043' },
  { minimum: 70, color: '#3FB950' },
  { minimum: 50, color: '#D29922' },
  { minimum: 30, color: '#DB6D28' },
  { minimum: 0, color: '#F85149' },
];

const cardWidth = 520;
const cardHeight = 320;
const maxAchievements = 4;
const chipMargin = 32;
const chipHeight = 30;
const chipGap = 10;
const chipRowWidth = cardWidth - chipMargin * 2;

function getScoreColor(score: number): string {
  return scoreColorThresholds.find((threshold) => score >= threshold.minimum)?.color ?? '#F85149';
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function truncate(value: string, maximumLength: number): string {
  return value.length <= maximumLength ? value : `${value.slice(0, maximumLength - 1)}…`;
}

function formatDelta(summary: AchievementSummary): string {
  if (summary.scoreDelta === undefined) {
    return 'First recorded audit';
  }
  if (summary.scoreDelta > 0) {
    return `▲ +${summary.scoreDelta.toString()} since last audit`;
  }
  if (summary.scoreDelta < 0) {
    return `▼ ${summary.scoreDelta.toString()} since last audit`;
  }
  return 'No change since last audit';
}

function deltaColor(summary: AchievementSummary): string {
  if (summary.scoreDelta === undefined || summary.scoreDelta === 0) {
    return '#8B949E';
  }
  return summary.scoreDelta > 0 ? '#3FB950' : '#F85149';
}

interface AchievementChipsLayout {
  readonly svg: string;
  /** Number of chip rows rendered, used to grow the card to fit them. */
  readonly rowCount: number;
}

/**
 * Lays out achievement chips left-to-right, wrapping onto a new row whenever
 * the next chip would extend past the card's width. The returned coordinates
 * are relative to the translated group the caller wraps this output in.
 */
function renderAchievementChips(summary: AchievementSummary): AchievementChipsLayout {
  const chips = summary.achievements.slice(0, maxAchievements);
  if (chips.length === 0) {
    return {
      svg: `<text x="0" y="16" font-size="13" fill="#8B949E">No achievements unlocked yet — keep improving.</text>`,
      rowCount: 1,
    };
  }

  let offsetX = 0;
  let row = 0;
  const parts: Array<string> = [];
  for (const chip of chips) {
    const label = `${chip.icon} ${chip.label}`;
    const chipWidth = 22 + label.length * 7.4;
    if (offsetX > 0 && offsetX + chipWidth > chipRowWidth) {
      row += 1;
      offsetX = 0;
    }
    const offsetY = row * (chipHeight + chipGap);
    parts.push(
      `<g transform="translate(${offsetX.toFixed(0)}, ${offsetY.toString()})">` +
        `<rect width="${chipWidth.toFixed(0)}" height="${chipHeight.toString()}" rx="15" fill="#21262D" stroke="#30363D"/>` +
        `<text x="${(chipWidth / 2).toFixed(0)}" y="20" font-size="12.5" fill="#E6EDF3" text-anchor="middle">${escapeXml(label)}</text>` +
        `</g>`,
    );
    offsetX += chipWidth + chipGap;
  }
  return { svg: parts.join(''), rowCount: row + 1 };
}

export const scorecardReporter = {
  /**
   * Renders a shareable SVG scorecard for an audit: the overall score and
   * letter grade, the score-improvement streak, the delta versus the previous
   * audit, and up to four unlocked achievement badges. Written to disk via
   * `--scorecard-output` and intended for embedding in a PR description or a
   * team channel.
   */
  generateScorecard(result: AuditResult, summary: AchievementSummary): string {
    const scoreColor = getScoreColor(summary.currentScore);
    const projectName = escapeXml(truncate(result.projectName, 40));
    const streakLine =
      summary.improvementStreak > 0
        ? `🔥 ${summary.improvementStreak.toString()}-audit improvement streak`
        : 'No active improvement streak';
    const footerLine = escapeXml(
      `${summary.totalAudits.toString()} audit${summary.totalAudits === 1 ? '' : 's'} · ` +
        `best ${summary.bestScore.toString()}/100${result.isPullRequestMode === true ? ' · PR review' : ''}`,
    );
    const chips = renderAchievementChips(summary);
    const extraChipRowsHeight = (chips.rowCount - 1) * (chipHeight + chipGap);
    const totalHeight = cardHeight + extraChipRowsHeight;
    const dividerY = 286 + extraChipRowsHeight;
    const footerY = 306 + extraChipRowsHeight;

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${cardWidth.toString()}" height="${totalHeight.toString()}" viewBox="0 0 ${cardWidth.toString()} ${totalHeight.toString()}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif">
  <rect width="${cardWidth.toString()}" height="${totalHeight.toString()}" rx="14" fill="#0D1117" stroke="#30363D"/>
  <text x="32" y="46" font-size="12" letter-spacing="2" fill="#8B949E">TECH AUDIT SCORECARD</text>
  <text x="32" y="74" font-size="20" font-weight="700" fill="#E6EDF3">${projectName}</text>
  <text x="32" y="150" font-size="66" font-weight="800" fill="${scoreColor}">${summary.currentScore.toString()}</text>
  <text x="${(32 + summary.currentScore.toString().length * 40).toString()}" y="150" font-size="24" font-weight="600" fill="#8B949E">/100</text>
  <text x="32" y="178" font-size="13" fill="${deltaColor(summary)}">${escapeXml(formatDelta(summary))}</text>
  <circle cx="452" cy="118" r="40" fill="none" stroke="${scoreColor}" stroke-width="4"/>
  <text x="452" y="128" font-size="30" font-weight="800" fill="${scoreColor}" text-anchor="middle">${escapeXml(summary.grade)}</text>
  <text x="452" y="176" font-size="12" fill="#8B949E" text-anchor="middle">GRADE</text>
  <text x="32" y="212" font-size="15" font-weight="600" fill="#E6EDF3">${escapeXml(streakLine)}</text>
  <g transform="translate(32, 236)">${chips.svg}</g>
  <line x1="32" y1="${dividerY.toString()}" x2="${(cardWidth - 32).toString()}" y2="${dividerY.toString()}" stroke="#21262D"/>
  <text x="32" y="${footerY.toString()}" font-size="12" fill="#8B949E">${footerLine}</text>
</svg>
`;
  },
};
