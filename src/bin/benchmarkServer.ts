#!/usr/bin/env node
import { createBenchmarkServer } from '../server/benchmarkServer';
import { BenchmarkStore } from '../server/BenchmarkStore';
import { firstNonBlank } from '../services/aiProviderCredentials';

const defaultPort = 8787;
const defaultRetentionDays = 365;
const defaultMaxProjects = 100_000;
const pruneIntervalMs = 60 * 60 * 1000;

function parsePositiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

async function main(): Promise<void> {
  const port = parsePositiveInteger(process.env['PORT'], defaultPort);
  const dataFile = firstNonBlank(process.env['BENCHMARK_DATA_FILE']);
  const submitToken = firstNonBlank(process.env['BENCHMARK_SUBMIT_TOKEN']);
  const retentionDays = parsePositiveInteger(
    process.env['BENCHMARK_RETENTION_DAYS'],
    defaultRetentionDays,
  );

  const maxProjects = parsePositiveInteger(
    process.env['BENCHMARK_MAX_PROJECTS'],
    defaultMaxProjects,
  );
  const areOpenSubmissionsAllowed = process.env['BENCHMARK_ALLOW_OPEN_SUBMISSIONS'] === 'true';
  if (submitToken === undefined && !areOpenSubmissionsAllowed) {
    throw new Error(
      'Set BENCHMARK_SUBMIT_TOKEN, or BENCHMARK_ALLOW_OPEN_SUBMISSIONS=true to accept unauthenticated submissions.',
    );
  }

  const store = new BenchmarkStore({
    ...(dataFile === undefined ? {} : { filePath: dataFile }),
    retentionDays,
    maxProjects,
  });
  await store.load();
  // Enforce retention even when no submissions arrive.
  setInterval(() => {
    store.pruneExpired().catch((error: unknown) => {
      console.error('Failed to prune expired benchmark entries:', error);
    });
  }, pruneIntervalMs).unref();

  const server = createBenchmarkServer(
    submitToken === undefined ? { store, areOpenSubmissionsAllowed: true } : { store, submitToken },
  );
  server.listen(port, () => {
    console.warn(
      `Benchmark server listening on :${port.toString()} (${store.size.toString()} projects, ` +
        `${dataFile === undefined ? 'in-memory only' : `data: ${dataFile}`}, ` +
        `max ${maxProjects.toString()} projects, ` +
        `${submitToken === undefined ? 'OPEN submissions' : 'token required'})`,
    );
  });
}

// eslint-disable-next-line unicorn/prefer-top-level-await -- build output is CommonJS
main().catch((error: unknown) => {
  console.error('Failed to start benchmark server:', error);
  process.exit(1);
});
