import { timingSafeEqual } from 'node:crypto';
import http from 'node:http';

import { type BenchmarkStore } from './BenchmarkStore';
import { computeBenchmarkComparison, parseBenchmarkSubmission } from '../core/Benchmark';

/**
 * Submissions require a bearer token unless open submissions are explicitly
 * enabled: an unauthenticated public endpoint lets anyone poison the percentiles.
 */
export type BenchmarkServerAuthentication =
  | { readonly submitToken: string; readonly areOpenSubmissionsAllowed?: false }
  | { readonly submitToken?: undefined; readonly areOpenSubmissionsAllowed: true };

export type BenchmarkServerOptions = BenchmarkServerAuthentication & {
  readonly store: BenchmarkStore;
};

/** Submissions are a few hundred bytes; anything much larger is not a real client. */
const maximumBodyBytes = 16 * 1024;

class HttpError extends Error {
  public constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

function sendJson(response: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload).toString(),
    'cache-control': 'no-store',
  });
  response.end(payload);
}

function readJsonBody(request: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = [];
    let receivedBytes = 0;
    request.on('data', (chunk: Buffer) => {
      receivedBytes += chunk.length;
      if (receivedBytes > maximumBodyBytes) {
        // Stop reading; the connection is closed once the 413 response is sent.
        request.pause();
        request.removeAllListeners('data');
        reject(new HttpError(413, 'Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new HttpError(400, 'Request body must be valid JSON'));
      }
    });
    request.on('error', reject);
  });
}

function isAuthorized(request: http.IncomingMessage, submitToken: string | undefined): boolean {
  if (submitToken === undefined) return true;
  const expected = Buffer.from(`Bearer ${submitToken}`);
  const actual = Buffer.from(request.headers.authorization ?? '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function handleSubmission(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  options: BenchmarkServerOptions,
): Promise<void> {
  if (!isAuthorized(request, options.submitToken)) {
    throw new HttpError(401, 'Missing or invalid bearer token');
  }
  const parsed = parseBenchmarkSubmission(await readJsonBody(request));
  if (!parsed.isValid) {
    throw new HttpError(400, parsed.error);
  }
  if (!options.store.canAccept(parsed.submission.projectId)) {
    throw new HttpError(503, 'Benchmark store is full; not accepting new projects');
  }
  const peers = await options.store.add(parsed.submission);
  // `null` (not an omitted key) tells the client the cohort is still below the k-anonymity floor.
  sendJson(response, 200, {
    benchmark: computeBenchmarkComparison(parsed.submission, peers) ?? null,
  });
}

function parsePathname(requestUrl: string | undefined): string {
  try {
    return new URL(requestUrl ?? '/', 'http://localhost').pathname;
  } catch {
    throw new HttpError(400, 'Malformed request target');
  }
}

/**
 * Minimal, dependency-free aggregation server for anonymous peer benchmarks.
 * - `POST /v1/submissions` stores a submission and returns its percentiles.
 * - `GET /health` reports liveness and the number of stored projects.
 * Intended to run behind a TLS-terminating reverse proxy.
 */
export function createBenchmarkServer(options: BenchmarkServerOptions): http.Server {
  return http.createServer((request, response) => {
    const route = async (): Promise<void> => {
      // Parsed inside `route` so a malformed request target (e.g. `GET http://[`) becomes a 400
      // instead of a synchronous throw that would crash the process.
      const pathname = parsePathname(request.url);
      if (pathname === '/health') {
        if (request.method !== 'GET') throw new HttpError(405, 'Method not allowed');
        sendJson(response, 200, { status: 'ok', projects: options.store.size });
        return;
      }
      if (pathname === '/v1/submissions') {
        if (request.method !== 'POST') throw new HttpError(405, 'Method not allowed');
        await handleSubmission(request, response, options);
        return;
      }
      throw new HttpError(404, 'Not found');
    };

    route().catch((error: unknown) => {
      if (response.headersSent) return;
      if (error instanceof HttpError) {
        if (error.status === 413) {
          response.shouldKeepAlive = false;
        }
        sendJson(response, error.status, { error: error.message });
        return;
      }
      console.error('Benchmark server error:', error);
      sendJson(response, 500, { error: 'Internal server error' });
    });
  });
}
