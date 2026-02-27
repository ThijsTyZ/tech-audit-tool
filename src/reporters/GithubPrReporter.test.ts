import { exec } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { GithubPrReporter } from './GithubPrReporter';
import { type AuditResult } from '../types';

const { mockGenerateMarkdown } = vi.hoisted(() => ({
  mockGenerateMarkdown: vi.fn<() => string>().mockReturnValue('# Mock Report'),
}));

vi.mock('node:child_process', () => ({
  exec: vi.fn(),
}));

vi.mock('../core/ReportGenerator', () => ({
  reportGenerator: {
    generateMarkdown: mockGenerateMarkdown,
  },
}));

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

const mockExec = exec as unknown as ReturnType<typeof vi.fn>;

const mockAuditResult: AuditResult = {
  projectName: 'TestProject',
  timestamp: '2024-01-01T00:00:00Z',
  aspects: [],
  overallScore: 80,
};

function makeOkResponse(): Response {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
  } as Response;
}

function makeErrorResponse(status: number, statusText: string, errorText: string): Response {
  return {
    ok: false,
    status,
    statusText,
    text: vi.fn().mockResolvedValue(errorText),
  } as unknown as Response;
}

describe('GithubPrReporter', () => {
  const token = 'test-token';
  const prNumber = '42';

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env['GITHUB_REPOSITORY'];
    mockFetch.mockResolvedValue(makeOkResponse());
  });

  afterEach(() => {
    delete process.env['GITHUB_REPOSITORY'];
  });

  describe('postComment - owner/repo from git remote URL', () => {
    it('extracts owner/repo from HTTPS git remote URL', async () => {
      mockExec.mockImplementation(
        (_command: string, callback: (error: null, result: { stdout: string }) => void) => {
          callback(null, { stdout: 'https://github.com/myorg/myrepo.git\n' });
        },
      );

      const reporter = new GithubPrReporter(token, prNumber);
      await reporter.postComment(mockAuditResult);

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.github.com/repos/myorg/myrepo/issues/42/comments',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('extracts owner/repo from SSH git remote URL', async () => {
      mockExec.mockImplementation(
        (_command: string, callback: (error: null, result: { stdout: string }) => void) => {
          callback(null, { stdout: 'git@github.com:myorg/myrepo.git\n' });
        },
      );

      const reporter = new GithubPrReporter(token, prNumber);
      await reporter.postComment(mockAuditResult);

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.github.com/repos/myorg/myrepo/issues/42/comments',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('extracts owner/repo from HTTPS git remote URL without .git suffix', async () => {
      mockExec.mockImplementation(
        (_command: string, callback: (error: null, result: { stdout: string }) => void) => {
          callback(null, { stdout: 'https://github.com/myorg/myrepo\n' });
        },
      );

      const reporter = new GithubPrReporter(token, prNumber);
      await reporter.postComment(mockAuditResult);

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.github.com/repos/myorg/myrepo/issues/42/comments',
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });

  describe('postComment - fallback to GITHUB_REPOSITORY env var', () => {
    it('falls back to GITHUB_REPOSITORY when git command fails', async () => {
      mockExec.mockImplementation((_command: string, callback: (error: Error) => void) => {
        callback(new Error('git command failed'));
      });

      process.env['GITHUB_REPOSITORY'] = 'envorg/envrepo';

      const reporter = new GithubPrReporter(token, prNumber);
      await reporter.postComment(mockAuditResult);

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.github.com/repos/envorg/envrepo/issues/42/comments',
        expect.objectContaining({ method: 'POST' }),
      );
    });

    it('falls back to GITHUB_REPOSITORY when git remote URL does not match', async () => {
      mockExec.mockImplementation(
        (_command: string, callback: (error: null, result: { stdout: string }) => void) => {
          callback(null, { stdout: 'https://gitlab.com/myorg/myrepo.git\n' });
        },
      );

      process.env['GITHUB_REPOSITORY'] = 'envorg/envrepo';

      const reporter = new GithubPrReporter(token, prNumber);
      await reporter.postComment(mockAuditResult);

      expect(mockFetch).toHaveBeenCalledWith(
        'https://api.github.com/repos/envorg/envrepo/issues/42/comments',
        expect.objectContaining({ method: 'POST' }),
      );
    });
  });

  describe('postComment - error when owner/repo cannot be determined', () => {
    it('throws error when git fails and GITHUB_REPOSITORY is not set', async () => {
      mockExec.mockImplementation((_command: string, callback: (error: Error) => void) => {
        callback(new Error('git command failed'));
      });

      const reporter = new GithubPrReporter(token, prNumber);
      await expect(reporter.postComment(mockAuditResult)).rejects.toThrow(
        'Could not determine GitHub owner/repo from git remote or GITHUB_REPOSITORY.',
      );
    });

    it('throws error when git remote URL does not match and GITHUB_REPOSITORY is not set', async () => {
      mockExec.mockImplementation(
        (_command: string, callback: (error: null, result: { stdout: string }) => void) => {
          callback(null, { stdout: 'https://gitlab.com/myorg/myrepo.git\n' });
        },
      );

      const reporter = new GithubPrReporter(token, prNumber);
      await expect(reporter.postComment(mockAuditResult)).rejects.toThrow(
        'Could not determine GitHub owner/repo from git remote or GITHUB_REPOSITORY.',
      );
    });

    it('throws error when GITHUB_REPOSITORY has invalid format', async () => {
      mockExec.mockImplementation((_command: string, callback: (error: Error) => void) => {
        callback(new Error('git command failed'));
      });

      process.env['GITHUB_REPOSITORY'] = 'invalid-no-slash';

      const reporter = new GithubPrReporter(token, prNumber);
      await expect(reporter.postComment(mockAuditResult)).rejects.toThrow(
        'Could not determine GitHub owner/repo from git remote or GITHUB_REPOSITORY.',
      );
    });
  });

  describe('postComment - API request construction', () => {
    beforeEach(() => {
      mockExec.mockImplementation(
        (_command: string, callback: (error: null, result: { stdout: string }) => void) => {
          callback(null, { stdout: 'https://github.com/myorg/myrepo.git\n' });
        },
      );
    });

    it('sends POST request with correct headers', async () => {
      const reporter = new GithubPrReporter(token, prNumber);
      await reporter.postComment(mockAuditResult);

      expect(mockFetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          method: 'POST',
          headers: {
            Accept: 'application/vnd.github.v3+json',
            Authorization: `token ${token}`,
            'Content-Type': 'application/json',
            'User-Agent': 'tech-audit-tool',
          },
        }),
      );
    });

    it('sends request body with correct comment format', async () => {
      const reporter = new GithubPrReporter(token, prNumber);
      await reporter.postComment(mockAuditResult);

      const callArguments = mockFetch.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(callArguments[1].body as string) as { body: string };
      expect(body.body).toContain('<details>');
      expect(body.body).toContain('🤖 Tech Audit Report: TestProject');
      expect(body.body).toContain('</details>');
      expect(body.body).toContain('# Mock Report');
    });

    it('calls reportGenerator.generateMarkdown with the audit result', async () => {
      const reporter = new GithubPrReporter(token, prNumber);
      await reporter.postComment(mockAuditResult);

      expect(mockGenerateMarkdown).toHaveBeenCalledWith(mockAuditResult);
    });

    it('uses projectName in the comment summary', async () => {
      const resultWithName: AuditResult = { ...mockAuditResult, projectName: 'MyService' };

      const reporter = new GithubPrReporter(token, prNumber);
      await reporter.postComment(resultWithName);

      const callArguments = mockFetch.mock.calls[0] as [string, RequestInit];
      const body = JSON.parse(callArguments[1].body as string) as { body: string };
      expect(body.body).toContain('🤖 Tech Audit Report: MyService');
    });
  });

  describe('postComment - error handling for failed API responses', () => {
    beforeEach(() => {
      mockExec.mockImplementation(
        (_command: string, callback: (error: null, result: { stdout: string }) => void) => {
          callback(null, { stdout: 'https://github.com/myorg/myrepo.git\n' });
        },
      );
    });

    it('throws error when API responds with 401 Unauthorized', async () => {
      mockFetch.mockResolvedValue(makeErrorResponse(401, 'Unauthorized', 'Bad credentials'));

      const reporter = new GithubPrReporter(token, prNumber);
      await expect(reporter.postComment(mockAuditResult)).rejects.toThrow(
        'Failed to post PR comment: 401 Unauthorized - Bad credentials',
      );
    });

    it('throws error when API responds with 404 Not Found', async () => {
      mockFetch.mockResolvedValue(makeErrorResponse(404, 'Not Found', 'Resource not found'));

      const reporter = new GithubPrReporter(token, prNumber);
      await expect(reporter.postComment(mockAuditResult)).rejects.toThrow(
        'Failed to post PR comment: 404 Not Found - Resource not found',
      );
    });

    it('throws error when API responds with 500 Internal Server Error', async () => {
      mockFetch.mockResolvedValue(
        makeErrorResponse(500, 'Internal Server Error', 'Server error occurred'),
      );

      const reporter = new GithubPrReporter(token, prNumber);
      await expect(reporter.postComment(mockAuditResult)).rejects.toThrow(
        'Failed to post PR comment: 500 Internal Server Error - Server error occurred',
      );
    });

    it('does not throw when API responds with 201 Created', async () => {
      mockFetch.mockResolvedValue({ ok: true, status: 201, statusText: 'Created' } as Response);

      const reporter = new GithubPrReporter(token, prNumber);
      await expect(reporter.postComment(mockAuditResult)).resolves.toBeUndefined();
    });
  });
});
