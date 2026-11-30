import fs from 'node:fs/promises';
import { type Server } from 'node:http';
import net, { type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createBenchmarkServer } from './benchmarkServer';
import { BenchmarkStore, type BenchmarkStoreOptions } from './BenchmarkStore';
import { type BenchmarkSubmission, createAnonymousProjectId } from '../core/Benchmark';
import { requestBenchmark } from '../utils/benchmarkClient';

function makeSubmission(seed: string, securityScore: number): BenchmarkSubmission {
  return {
    schemaVersion: 1,
    projectId: createAnonymousProjectId(seed, 'salt'),
    cohort: { framework: 'react', sizeBucket: 'medium' },
    aspectScores: { security: securityScore },
  };
}

function makeStore(overrides?: Partial<BenchmarkStoreOptions>): BenchmarkStore {
  return new BenchmarkStore({ retentionDays: 365, maxProjects: 1000, ...overrides });
}

async function startServer(store: BenchmarkStore, submitToken?: string): Promise<Server> {
  const server = createBenchmarkServer(
    submitToken === undefined ? { store, areOpenSubmissionsAllowed: true } : { store, submitToken },
  );
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return server;
}

function getBaseUrl(server: Server): string {
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port.toString()}`;
}

async function postRaw(
  server: Server,
  body: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${getBaseUrl(server)}/v1/submissions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

describe('benchmark server', () => {
  let temporaryDirectory: string;
  let server: Server | undefined;

  beforeEach(async () => {
    temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'benchmark-server-'));
  });

  afterEach(async () => {
    if (server !== undefined) {
      const runningServer = server;
      await new Promise<void>((resolve) => {
        runningServer.close(() => {
          resolve();
        });
      });
      server = undefined;
    }
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  });

  it('withholds percentiles until the cohort reaches the k-anonymity floor', async () => {
    server = await startServer(makeStore());
    const serverUrl = getBaseUrl(server);

    for (const [index, score] of [10, 30, 50, 70].entries()) {
      const comparison = await requestBenchmark({
        serverUrl,
        submission: makeSubmission(`peer-${index.toString()}`, score),
      });
      expect(comparison).toBeUndefined();
    }

    const comparison = await requestBenchmark({
      serverUrl: `${serverUrl}/`,
      submission: makeSubmission('me', 90),
    });
    expect(comparison).toEqual({
      cohort: 'react/medium',
      cohortSize: 5,
      isFallbackCohort: false,
      overallPercentile: 90,
      aspectPercentiles: { security: 90 },
    });
  });

  it('keeps one entry per project so re-submissions cannot inflate the cohort', async () => {
    const store = makeStore();
    server = await startServer(store);

    for (let run = 0; run < 6; run++) {
      await requestBenchmark({
        serverUrl: getBaseUrl(server),
        submission: makeSubmission('a', 50),
      });
    }

    expect(store.size).toBe(1);
  });

  it('rejects invalid submissions with 400', async () => {
    server = await startServer(makeStore());

    const invalid = await postRaw(
      server,
      JSON.stringify({ ...makeSubmission('a', 50), aspectScores: { security: 500 } }),
    );
    const malformed = await postRaw(server, '{not json');

    const invalidBody = (await invalid.json()) as { readonly error: string };
    expect(invalid.status).toBe(400);
    expect(invalidBody.error).toContain('aspectScores');
    expect(malformed.status).toBe(400);
  });

  it('rejects oversized bodies with 413', async () => {
    server = await startServer(makeStore());

    const response = await postRaw(server, JSON.stringify({ padding: 'x'.repeat(32 * 1024) }));

    expect(response.status).toBe(413);
  });

  it('rejects new projects once the store is full, but still accepts updates', async () => {
    server = await startServer(makeStore({ maxProjects: 2 }));
    const serverUrl = getBaseUrl(server);
    await requestBenchmark({ serverUrl, submission: makeSubmission('a', 50) });
    await requestBenchmark({ serverUrl, submission: makeSubmission('b', 50) });

    await expect(
      requestBenchmark({ serverUrl, submission: makeSubmission('c', 50) }),
    ).rejects.toThrow('503');
    await expect(
      requestBenchmark({ serverUrl, submission: makeSubmission('a', 60) }),
    ).resolves.toBeUndefined();
  });

  it('requires the bearer token when one is configured', async () => {
    server = await startServer(makeStore(), 'org-token');
    const serverUrl = getBaseUrl(server);
    const submission = makeSubmission('a', 50);

    await expect(requestBenchmark({ serverUrl, submission })).rejects.toThrow('401');
    await expect(requestBenchmark({ serverUrl, submission, token: 'wrong-token' })).rejects.toThrow(
      '401',
    );
    await expect(
      requestBenchmark({ serverUrl, submission, token: 'org-token' }),
    ).resolves.toBeUndefined();
  });

  it('answers a malformed request target with 400 instead of crashing', async () => {
    server = await startServer(makeStore());
    const { port } = server.address() as AddressInfo;

    const statusLine = await new Promise<string>((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write('GET http://[ HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
      });
      socket.once('data', (data: Buffer) => {
        resolve(data.toString('utf8').split('\r\n', 1)[0] ?? '');
        socket.destroy();
      });
      socket.once('error', reject);
    });
    const health = await fetch(`${getBaseUrl(server)}/health`);

    expect(statusLine).toBe('HTTP/1.1 400 Bad Request');
    expect(health.status).toBe(200);
  });

  it('serves health and rejects unknown routes and methods', async () => {
    server = await startServer(makeStore());
    const baseUrl = getBaseUrl(server);

    const health = await fetch(`${baseUrl}/health`);
    expect(await health.json()).toEqual({ status: 'ok', projects: 0 });
    const wrongMethod = await fetch(`${baseUrl}/v1/submissions`);
    const unknownRoute = await fetch(`${baseUrl}/nope`);
    expect(wrongMethod.status).toBe(405);
    expect(unknownRoute.status).toBe(404);
  });

  describe('BenchmarkStore persistence', () => {
    it('persists submissions and reloads them, skipping invalid entries', async () => {
      const dataFile = path.join(temporaryDirectory, 'data', 'benchmark.json');
      const store = makeStore({ filePath: dataFile });
      await store.add(makeSubmission('a', 40));
      await store.add(makeSubmission('b', 60));

      const savedContent = await fs.readFile(dataFile);
      const saved = JSON.parse(savedContent.toString('utf8')) as { entries: Array<unknown> };
      saved.entries.push(
        { receivedAt: 'not-a-date', submission: makeSubmission('c', 10) },
        { receivedAt: new Date().toISOString(), submission: { bogus: true } },
      );
      await fs.writeFile(dataFile, JSON.stringify(saved));

      const reloaded = makeStore({ filePath: dataFile });
      await reloaded.load();

      expect(
        reloaded.getSubmissions().map((submission) => submission.aspectScores['security']),
      ).toEqual([40, 60]);
    });

    it('drops submissions older than the retention window', async () => {
      const store = makeStore({ retentionDays: 30 });
      await store.add(makeSubmission('old', 40), new Date('2026-01-01T00:00:00Z'));

      const peers = await store.add(makeSubmission('new', 60), new Date('2026-03-01T00:00:00Z'));

      expect(peers.map((submission) => submission.aspectScores['security'])).toEqual([60]);
    });

    it('prunes expired entries on load and persists the result', async () => {
      const dataFile = path.join(temporaryDirectory, 'benchmark.json');
      const store = makeStore({ filePath: dataFile, retentionDays: 30 });
      await store.add(makeSubmission('old', 40), new Date('2026-01-01T00:00:00Z'));

      const reloaded = makeStore({ filePath: dataFile, retentionDays: 30 });
      await reloaded.load(new Date('2026-03-01T00:00:00Z'));

      expect(reloaded.size).toBe(0);
      const savedContent = await fs.readFile(dataFile);
      expect(JSON.parse(savedContent.toString('utf8'))).toEqual({ entries: [] });
    });

    it('prunes expired entries without a new submission', async () => {
      const store = makeStore({ retentionDays: 30 });
      await store.add(makeSubmission('old', 40), new Date('2026-01-01T00:00:00Z'));

      const removedCount = await store.pruneExpired(new Date('2026-03-01T00:00:00Z'));

      expect(removedCount).toBe(1);
      expect(store.size).toBe(0);
    });

    it('enforces maxProjects on load, keeping the most recent projects', async () => {
      const dataFile = path.join(temporaryDirectory, 'benchmark.json');
      const store = makeStore({ filePath: dataFile });
      await store.add(makeSubmission('oldest', 10), new Date('2026-01-01T00:00:00Z'));
      await store.add(makeSubmission('middle', 20), new Date('2026-01-02T00:00:00Z'));
      await store.add(makeSubmission('newest', 30), new Date('2026-01-03T00:00:00Z'));

      const reloaded = makeStore({ filePath: dataFile, maxProjects: 2 });
      await reloaded.load(new Date('2026-01-04T00:00:00Z'));

      expect(
        reloaded.getSubmissions().map((submission) => submission.aspectScores['security']),
      ).toEqual([20, 30]);
      const savedContent = await fs.readFile(dataFile);
      const saved = JSON.parse(savedContent.toString('utf8')) as { entries: Array<unknown> };
      expect(saved.entries).toHaveLength(2);
    });

    it('starts empty when the data file does not exist yet', async () => {
      const store = makeStore({ filePath: path.join(temporaryDirectory, 'missing.json') });
      await store.load();
      expect(store.size).toBe(0);
    });
  });
});
