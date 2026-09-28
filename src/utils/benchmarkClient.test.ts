import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveProjectIdentity, runPeerBenchmark } from './benchmarkClient';
import { type AspectId, type AuditResult } from '../types';

const execFileAsync = promisify(execFile);

describe('benchmarkClient', () => {
  let temporaryDirectory: string;

  beforeEach(async () => {
    temporaryDirectory = await fs.realpath(
      await fs.mkdtemp(path.join(os.tmpdir(), 'benchmark-client-')),
    );
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  });

  describe('resolveProjectIdentity', () => {
    it('falls back to the absolute path outside a git repository with a remote', async () => {
      expect(await resolveProjectIdentity(temporaryDirectory)).toBe(temporaryDirectory);
    });

    it('uses the normalized origin remote plus the sub-project path', async () => {
      await execFileAsync('git', ['init', '-q'], { cwd: temporaryDirectory });
      await execFileAsync(
        'git',
        ['remote', 'add', 'origin', 'https://token@github.com/Org/Mono.git'],
        { cwd: temporaryDirectory },
      );
      const packageDirectory = path.join(temporaryDirectory, 'packages', 'web');
      await fs.mkdir(packageDirectory, { recursive: true });

      expect(await resolveProjectIdentity(temporaryDirectory)).toBe('github.com/org/mono');
      expect(await resolveProjectIdentity(packageDirectory)).toBe(
        'github.com/org/mono#packages/web',
      );
    });
  });

  describe('runPeerBenchmark', () => {
    it('sends only the anonymous submission, never names or paths', async () => {
      await fs.writeFile(
        path.join(temporaryDirectory, 'package.json'),
        JSON.stringify({ name: 'secret-project', dependencies: { react: '^19.0.0' } }),
      );
      const fetchMock = vi.fn(async (): Promise<Response> => Response.json({ benchmark: null }));
      vi.stubGlobal('fetch', fetchMock);
      const result: AuditResult = {
        projectName: 'secret-project',
        timestamp: '2026-09-28T12:00:00',
        overallScore: 70,
        filesScanned: ['src/secret.ts'],
        aspects: [
          {
            aspectId: 'security' as AspectId,
            aspectName: 'Security',
            score: 70,
            summary: 'Issue in src/secret.ts',
            details: '',
            issues: [{ severity: 'high', message: 'x', filePath: 'src/secret.ts' }],
          },
        ],
      };

      const comparison = await runPeerBenchmark(result, temporaryDirectory, {
        serverUrl: 'https://bench.example.com',
        salt: 'org-salt',
      });

      expect(comparison).toBeUndefined();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toBe('https://bench.example.com/v1/submissions');
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      expect(Object.keys(body).toSorted((a, b) => a.localeCompare(b))).toEqual([
        'aspectScores',
        'cohort',
        'projectId',
        'schemaVersion',
      ]);
      expect(body['cohort']).toEqual({ framework: 'react', sizeBucket: 'small' });
      expect(init.body).not.toContain('secret');
      expect(init.body).not.toContain(temporaryDirectory);
    });

    it('throws on a malformed server response', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (): Promise<Response> => Response.json({ benchmark: { cohort: 1 } })),
      );
      const result: AuditResult = {
        projectName: 'p',
        timestamp: '2026-09-28T12:00:00',
        overallScore: 70,
        aspects: [
          {
            aspectId: 'security' as AspectId,
            aspectName: 'Security',
            score: 70,
            summary: '',
            details: '',
            issues: [],
          },
        ],
      };

      await expect(
        runPeerBenchmark(result, temporaryDirectory, { serverUrl: 'https://b', salt: '' }),
      ).rejects.toThrow('malformed');
    });

    it('refuses to submit when no aspect ran successfully', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const result: AuditResult = {
        projectName: 'p',
        timestamp: '2026-09-28T12:00:00',
        overallScore: 0,
        aspects: [],
      };

      await expect(
        runPeerBenchmark(result, temporaryDirectory, { serverUrl: 'https://b', salt: '' }),
      ).rejects.toThrow('No successfully executed aspects');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
