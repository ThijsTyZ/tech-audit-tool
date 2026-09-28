#!/usr/bin/env node
import { createBenchmarkServer } from '../server/benchmarkServer';
import { BenchmarkStore } from '../server/BenchmarkStore';
import { firstNonBlank } from '../services/aiProviderCredentials';

const defaultPort = 8787;
const defaultRetentionDays = 365;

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

  const store = new BenchmarkStore(dataFile, retentionDays);
  await store.load();

  const server = createBenchmarkServer(
    submitToken === undefined ? { store } : { store, submitToken },
  );
  server.listen(port, () => {
    console.warn(
      `Benchmark server listening on :${port.toString()} (${store.size.toString()} projects, ` +
        `${dataFile === undefined ? 'in-memory only' : `data: ${dataFile}`}, ` +
        `${submitToken === undefined ? 'open submissions' : 'token required'})`,
    );
  });
}

// eslint-disable-next-line unicorn/prefer-top-level-await -- build output is CommonJS
main().catch((error: unknown) => {
  console.error('Failed to start benchmark server:', error);
  process.exit(1);
});
