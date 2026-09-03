import { type AuditIssue, type AuditResult, type Severity } from '../types';

export interface TeamsMessageCardFact {
  readonly name: string;
  readonly value: string;
}

export interface TeamsMessageCardSection {
  readonly activityTitle?: string;
  readonly text?: string;
  readonly facts?: ReadonlyArray<TeamsMessageCardFact>;
}

export interface TeamsMessageCard {
  readonly '@type': 'MessageCard';
  // eslint-disable-next-line sonarjs/no-clear-text-protocols -- fixed schema URL required by the MessageCard spec
  readonly '@context': 'http://schema.org/extensions';
  readonly summary: string;
  readonly themeColor: string;
  readonly title: string;
  readonly sections: ReadonlyArray<TeamsMessageCardSection>;
  readonly potentialAction?: ReadonlyArray<{
    readonly '@type': 'OpenUri';
    readonly name: string;
    readonly targets: ReadonlyArray<{ readonly os: 'default'; readonly uri: string }>;
  }>;
}

const severityOrder: Readonly<Record<Severity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

const webhookRequestTimeoutMs = 10_000;

function getThemeColor(score: number): string {
  if (score >= 70) return '2EB67D';
  if (score >= 50) return 'ECB22E';
  return 'E01E5A';
}

function collectTopIssues(
  result: AuditResult,
  limit: number,
): ReadonlyArray<{ readonly aspectName: string; readonly issue: AuditIssue }> {
  const allIssues = result.aspects.flatMap((aspect) =>
    aspect.issues.map((issue) => ({ aspectName: aspect.aspectName, issue })),
  );
  return allIssues
    .toSorted((a, b) => severityOrder[a.issue.severity] - severityOrder[b.issue.severity])
    .slice(0, limit);
}

export const teamsNotifier = {
  /** Builds a Teams "MessageCard" payload summarizing the audit result for an incoming webhook. */
  buildMessage(result: AuditResult, reportUrl?: string): TeamsMessageCard {
    const prSuffix = result.isPullRequestMode === true ? ' (PR review)' : '';
    const title = `Tech Audit: ${result.projectName}${prSuffix}`;

    const topIssues = collectTopIssues(result, 5);
    const issuesText =
      topIssues.length === 0
        ? 'No issues found. ✅'
        : topIssues
            .map(
              ({ aspectName, issue }) =>
                `**[${issue.severity.toUpperCase()}]** ${issue.message} _(${aspectName})_`,
            )
            .join('\n\n');

    const card: TeamsMessageCard = {
      '@type': 'MessageCard',
      // eslint-disable-next-line sonarjs/no-clear-text-protocols -- fixed schema URL required by the MessageCard spec
      '@context': 'http://schema.org/extensions',
      summary: `${title} — Overall Score: ${result.overallScore.toString()}/100`,
      themeColor: getThemeColor(result.overallScore),
      title,
      sections: [
        { activityTitle: `Overall Score: ${result.overallScore.toString()}/100` },
        { text: issuesText },
      ],
      ...(reportUrl === undefined
        ? {}
        : {
            potentialAction: [
              {
                '@type': 'OpenUri',
                name: 'View full report',
                targets: [{ os: 'default', uri: reportUrl }],
              },
            ],
          }),
    };
    return card;
  },

  /** Posts the audit summary to a Microsoft Teams incoming webhook URL. */
  async sendNotification(
    webhookUrl: string,
    result: AuditResult,
    reportUrl?: string,
  ): Promise<void> {
    const payload = this.buildMessage(result, reportUrl);
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(webhookRequestTimeoutMs),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `Failed to post Teams notification: ${response.status.toString()} ${response.statusText} - ${errorText}`,
      );
    }
  },
};
