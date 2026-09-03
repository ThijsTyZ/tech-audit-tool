import { type AuditIssue, type AuditResult, type Severity } from '../types';

export interface SlackBlock {
  readonly type: string;
  readonly text?: { readonly type: string; readonly text: string };
  readonly fields?: ReadonlyArray<{ readonly type: string; readonly text: string }>;
  readonly elements?: ReadonlyArray<{ readonly type: string; readonly text: string }>;
}

export interface SlackWebhookPayload {
  readonly text: string;
  readonly blocks: ReadonlyArray<SlackBlock>;
}

const severityOrder: Readonly<Record<Severity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

const severityEmoji: Readonly<Record<Severity, string>> = {
  critical: '🔴',
  high: '🟠',
  medium: '🟡',
  low: '🔵',
  info: 'ℹ️',
};

function getScoreEmoji(score: number): string {
  if (score >= 70) return '🟢';
  if (score >= 50) return '🟡';
  return '🔴';
}

/**
 * Escapes Slack's `mrkdwn` control characters. Issue messages and aspect names
 * originate from the audited project's source, so a finding containing e.g.
 * `<!channel>` or `<@user>` must not be interpreted as a link or mention.
 */
function escapeSlackText(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const webhookRequestTimeoutMs = 10_000;
const slackSectionTextLimit = 3000;

/** Truncates to Slack's 3,000-character section text limit, keeping whole lines. */
function truncateForSlack(text: string): string {
  if (text.length <= slackSectionTextLimit) return text;
  const truncationSuffix = '\n_… truncated_';
  const truncated = text.slice(0, slackSectionTextLimit - truncationSuffix.length);
  const lastNewline = truncated.lastIndexOf('\n');
  const safeTruncated = lastNewline > 0 ? truncated.slice(0, lastNewline) : truncated;
  return `${safeTruncated}${truncationSuffix}`;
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

export const slackNotifier = {
  /** Builds a Slack Block Kit payload summarizing the audit result for an incoming webhook. */
  buildMessage(result: AuditResult, reportUrl?: string): SlackWebhookPayload {
    const scoreEmoji = getScoreEmoji(result.overallScore);
    const prSuffix = result.isPullRequestMode === true ? ' (PR review)' : '';
    const headerText = `Tech Audit: ${result.projectName}${prSuffix}`;

    const blocks: Array<SlackBlock> = [
      { type: 'header', text: { type: 'plain_text', text: headerText } },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `${scoreEmoji} *Overall Score:* ${result.overallScore.toString()}/100`,
        },
      },
    ];

    const topIssues = collectTopIssues(result, 5);
    if (topIssues.length > 0) {
      const issueLines = topIssues.map(({ aspectName, issue }) => {
        const emoji = severityEmoji[issue.severity];
        const message = escapeSlackText(issue.message);
        const name = escapeSlackText(aspectName);
        return `${emoji} *[${issue.severity.toUpperCase()}]* ${message} _(${name})_`;
      });
      blocks.push({
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: truncateForSlack(`*Top Issues:*\n${issueLines.join('\n')}`),
        },
      });
    } else {
      blocks.push({ type: 'section', text: { type: 'mrkdwn', text: 'No issues found. ✅' } });
    }

    if (reportUrl !== undefined) {
      blocks.push({
        type: 'context',
        elements: [{ type: 'mrkdwn', text: `<${reportUrl}|View full report>` }],
      });
    }

    return {
      text: `${headerText} — Overall Score: ${result.overallScore.toString()}/100`,
      blocks,
    };
  },

  /** Posts the audit summary to a Slack incoming webhook URL. */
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
        `Failed to post Slack notification: ${response.status.toString()} ${response.statusText} - ${errorText}`,
      );
    }
  },
};
