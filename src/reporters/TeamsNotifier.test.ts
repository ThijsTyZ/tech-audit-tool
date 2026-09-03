import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AspectId, type AuditResult } from '../types';
import { teamsNotifier } from './TeamsNotifier';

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

describe('teamsNotifier', () => {
  describe('buildMessage', () => {
    it('builds a valid MessageCard payload', () => {
      const card = teamsNotifier.buildMessage(makeResult());
      expect(card['@type']).toBe('MessageCard');
      expect(card.title).toContain('test-project');
      expect(card.summary).toContain('65/100');
    });

    it('lists top issues in the second section', () => {
      const card = teamsNotifier.buildMessage(makeResult());
      expect(card.sections[1]?.text).toContain('CRITICAL');
      expect(card.sections[1]?.text).toContain('LOW');
    });

    it('reports no issues found when there are none', () => {
      const card = teamsNotifier.buildMessage(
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
      expect(card.sections[1]?.text).toContain('No issues found');
    });

    it('includes an OpenUri action when a report URL is provided', () => {
      const card = teamsNotifier.buildMessage(makeResult(), 'https://example.com/report.html');
      expect(card.potentialAction?.[0]?.targets[0]?.uri).toBe('https://example.com/report.html');
    });

    it('omits potentialAction when no report URL is provided', () => {
      const card = teamsNotifier.buildMessage(makeResult());
      expect(card.potentialAction).toBeUndefined();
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
      await teamsNotifier.sendNotification('https://outlook.office.com/webhook/xxx', makeResult());

      expect(fetch).toHaveBeenCalledWith(
        'https://outlook.office.com/webhook/xxx',
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
        }),
      );
      const [, options] = vi.mocked(fetch).mock.calls[0] ?? [];
      const requestBody = (options as { body?: string } | undefined)?.body ?? '';
      const body = JSON.parse(requestBody) as { title: string };
      expect(body.title).toContain('test-project');
    });

    it('bounds the request with a timeout signal', async () => {
      await teamsNotifier.sendNotification('https://outlook.office.com/webhook/xxx', makeResult());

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
        teamsNotifier.sendNotification('https://outlook.office.com/webhook/xxx', makeResult()),
      ).rejects.toThrow(/invalid_payload/);
    });
  });
});
