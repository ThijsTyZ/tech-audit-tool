import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AspectId, type AuditResult } from '../types';
import { slackNotifier } from './SlackNotifier';

function makeResult(overrides: Partial<AuditResult> = {}): AuditResult {
  return {
    projectName: 'test-project',
    timestamp: '2024-01-01T00:00:00.000Z',
    overallScore: 65,
    aspects: [
      {
        aspectId: 'npm-audit' as AspectId,
        aspectName: 'NPM Audit',
        score: 40,
        summary: 'Vulnerable dependencies found.',
        details: '',
        issues: [
          { severity: 'critical', message: 'Critical vulnerability in lodash' },
          { severity: 'low', message: 'Minor style nit' },
        ],
      },
    ],
    ...overrides,
  };
}

describe('slackNotifier', () => {
  describe('buildMessage', () => {
    it('includes the project name and overall score', () => {
      const payload = slackNotifier.buildMessage(makeResult());
      expect(payload.text).toContain('test-project');
      expect(payload.text).toContain('65/100');
    });

    it('lists top issues ordered by severity', () => {
      const payload = slackNotifier.buildMessage(makeResult());
      const issuesBlock = payload.blocks.find((block) => block.text?.text.includes('Top Issues'));
      expect(issuesBlock?.text?.text.indexOf('CRITICAL')).toBeLessThan(
        issuesBlock?.text?.text.indexOf('LOW') ?? -1,
      );
    });

    it('reports no issues found when there are none', () => {
      const payload = slackNotifier.buildMessage(
        makeResult({
          aspects: [
            {
              aspectId: 'npm-audit' as AspectId,
              aspectName: 'NPM Audit',
              score: 100,
              summary: 'Clean.',
              details: '',
              issues: [],
            },
          ],
        }),
      );
      const summarySection = payload.blocks.find((block) =>
        block.text?.text.includes('No issues found'),
      );
      expect(summarySection).toBeDefined();
    });

    it('includes a report link when a URL is provided', () => {
      const payload = slackNotifier.buildMessage(makeResult(), 'https://example.com/report.html');
      const contextBlock = payload.blocks.find((block) => block.type === 'context');
      expect(contextBlock?.elements?.[0]?.text).toContain('https://example.com/report.html');
    });

    it('marks PR review mode in the header', () => {
      const payload = slackNotifier.buildMessage(makeResult({ isPullRequestMode: true }));
      expect(payload.text).toContain('PR review');
    });

    it('escapes Slack mrkdwn control characters in issue messages and aspect names', () => {
      const payload = slackNotifier.buildMessage(
        makeResult({
          aspects: [
            {
              aspectId: 'npm-audit' as AspectId,
              aspectName: '<!channel> Audit',
              score: 40,
              summary: '',
              details: '',
              issues: [{ severity: 'critical', message: 'Ping <@U123> & fix this' }],
            },
          ],
        }),
      );
      const issuesBlock = payload.blocks.find((block) => block.text?.text.includes('Top Issues'));
      const text = issuesBlock?.text?.text ?? '';
      expect(text).not.toContain('<!channel>');
      expect(text).not.toContain('<@U123>');
      expect(text).toContain('&lt;!channel&gt;');
      expect(text).toContain('&lt;@U123&gt;');
      expect(text).toContain('&amp;');
    });

    it('truncates the top-issues section to stay under Slack’s 3,000-character limit', () => {
      const manyIssues = Array.from({ length: 5 }, (_unused, index) => ({
        severity: 'low' as const,
        message: `Issue number ${index.toString()} `.repeat(50),
      }));
      const payload = slackNotifier.buildMessage(
        makeResult({
          aspects: [
            {
              aspectId: 'npm-audit' as AspectId,
              aspectName: 'NPM Audit',
              score: 40,
              summary: '',
              details: '',
              issues: manyIssues,
            },
          ],
        }),
      );
      const issuesBlock = payload.blocks.find((block) => block.text?.text.includes('Top Issues'));
      expect(issuesBlock?.text?.text.length ?? 0).toBeLessThanOrEqual(3000);
    });
  });

  describe('sendNotification', () => {
    beforeEach(() => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          statusText: 'OK',
          text: vi.fn<() => Promise<string>>().mockResolvedValue(''),
        } as unknown as Response),
      );
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('posts the built payload as JSON to the webhook URL', async () => {
      await slackNotifier.sendNotification('https://hooks.slack.com/services/xxx', makeResult());

      expect(fetch).toHaveBeenCalledWith(
        'https://hooks.slack.com/services/xxx',
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const [, options] = vi.mocked(fetch).mock.calls[0] ?? [];
      const requestBody = (options as { body?: string } | undefined)?.body ?? '';
      const body = JSON.parse(requestBody) as { text: string };
      expect(body.text).toContain('test-project');
    });

    it('bounds the request with a timeout signal', async () => {
      await slackNotifier.sendNotification('https://hooks.slack.com/services/xxx', makeResult());

      const [, options] = vi.mocked(fetch).mock.calls[0] ?? [];
      expect((options as { signal?: AbortSignal } | undefined)?.signal).toBeInstanceOf(AbortSignal);
    });

    it('throws when the webhook responds with a non-ok status', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          text: vi.fn<() => Promise<string>>().mockResolvedValue('invalid_payload'),
        } as unknown as Response),
      );

      await expect(
        slackNotifier.sendNotification('https://hooks.slack.com/services/xxx', makeResult()),
      ).rejects.toThrow(/invalid_payload/);
    });
  });
});
