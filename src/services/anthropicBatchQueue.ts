import type Anthropic from '@anthropic-ai/sdk';
import { setTimeout as delay } from 'node:timers/promises';

/** Tuning for `AnthropicBatchQueue`; the defaults suit a full audit. */
export interface AnthropicBatchQueueOptions {
  /** How long the first queued request waits for others to join its batch. */
  readonly collectWindowMs?: number;
  /** Time between status checks of a submitted batch. */
  readonly pollIntervalMs?: number;
  /** Requests per batch; a full queue is submitted at once. */
  readonly maxBatchSize?: number;
  /**
   * Failed status or result checks in a row after which an accepted batch is given up on.
   * Monitoring failures never resubmit the batch: it may still run and be billed.
   */
  readonly maxMonitoringFailures?: number;
}

/** The Message Batches part of the Anthropic client that the queue uses. */
export type AnthropicBatchClient = Pick<Anthropic, 'messages'>;

const defaultCollectWindowMs = 2000;
const defaultPollIntervalMs = 15_000;
/** Well below the API limit of 100,000 requests (and 256 MB) per batch. */
const defaultMaxBatchSize = 1000;
const defaultMaxMonitoringFailures = 5;

/** HTTP status of each API error type, so batch errors are handled like direct-call errors. */
const statusByErrorType: Readonly<Record<string, number>> = {
  invalid_request_error: 400,
  authentication_error: 401,
  billing_error: 402,
  permission_error: 403,
  not_found_error: 404,
  request_too_large: 413,
  rate_limit_error: 429,
  api_error: 500,
  timeout_error: 504,
  overloaded_error: 529,
};

/**
 * A request in a batch that did not succeed. `status` carries the HTTP status the same error
 * gets on a direct call, so callers can adapt (for example to a 400 for an unsupported
 * parameter) exactly as they do without batching.
 */
export class AnthropicBatchRequestError extends Error {
  public readonly status: number | undefined;
  /**
   * False when the request sat in a batch that was accepted and may still run: retrying would
   * pay for the same prompts twice. Read through `isNonRetryableAiFailure`.
   */
  public readonly isRetryable: boolean;

  public constructor(message: string, status?: number, isRetryable = true) {
    super(message);
    this.name = 'AnthropicBatchRequestError';
    this.status = status;
    this.isRetryable = isRetryable;
  }
}

interface QueuedRequest {
  readonly customId: string;
  readonly params: Anthropic.MessageCreateParamsNonStreaming;
  readonly resolve: (message: Anthropic.Message) => void;
  readonly reject: (error: unknown) => void;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function errorFromResult(result: Anthropic.Messages.MessageBatchResult): Error {
  if (result.type === 'errored') {
    const { type, message } = result.error.error;
    return new AnthropicBatchRequestError(message, statusByErrorType[type]);
  }
  if (result.type === 'succeeded') {
    return new AnthropicBatchRequestError('Batch request succeeded without a message');
  }
  return new AnthropicBatchRequestError(`Batch request ${result.type} before it was processed`);
}

function rejectAbandoned(batchId: string, byCustomId: ReadonlyMap<string, QueuedRequest>): void {
  const reason = new AnthropicBatchRequestError(
    `AI batch ${batchId} was abandoned at the end of the run`,
    undefined,
    false,
  );
  for (const request of byCustomId.values()) request.reject(reason);
}

/**
 * Fails the requests of an accepted batch that could not be followed. The error has no status
 * and is not retryable: callers must not resubmit the same prompts in a new batch.
 */
function rejectUnmonitored(
  batchId: string,
  byCustomId: ReadonlyMap<string, QueuedRequest>,
  error: unknown,
): void {
  const reason = new AnthropicBatchRequestError(
    `Lost track of AI batch ${batchId}: ${describeError(error)}`,
    undefined,
    false,
  );
  for (const request of byCustomId.values()) request.reject(reason);
}

/**
 * Sends Messages API requests through the Message Batches API, which bills them at half price
 * but answers asynchronously (usually within an hour, at most 24 hours). Requests made while a
 * batch is being collected join it; each caller gets its own message back, as `create` would
 * return it. Meant for non-interactive runs, where waiting is cheaper than paying full price.
 */
export class AnthropicBatchQueue {
  private readonly collectWindowMs: number;
  private readonly pollIntervalMs: number;
  private readonly maxBatchSize: number;
  private readonly maxMonitoringFailures: number;
  private pending: Array<QueuedRequest> = [];
  private collectTimer: ReturnType<typeof setTimeout> | undefined;
  private requestCount = 0;
  /** Aborts the polling waits of running batches when the queue is closed. */
  private readonly closing = new AbortController();
  /** Batches that were accepted and have not ended yet, to cancel on close. */
  private readonly activeBatchIds = new Set<string>();

  public constructor(
    private readonly client: AnthropicBatchClient,
    options: AnthropicBatchQueueOptions = {},
  ) {
    this.collectWindowMs = options.collectWindowMs ?? defaultCollectWindowMs;
    this.pollIntervalMs = options.pollIntervalMs ?? defaultPollIntervalMs;
    this.maxBatchSize = options.maxBatchSize ?? defaultMaxBatchSize;
    this.maxMonitoringFailures = options.maxMonitoringFailures ?? defaultMaxMonitoringFailures;
  }

  /**
   * Stops the queue at the end of a run: requests still queued or waiting fail, polling stops so
   * it no longer keeps the process alive, and batches that have not ended are canceled, so work
   * nobody waits for any more (an aspect that timed out) is not billed in full. Later submits
   * fail at once.
   */
  public async close(): Promise<void> {
    if (this.closing.signal.aborted) return;
    this.closing.abort();
    this.flush();
    await Promise.all([...this.activeBatchIds].map((batchId) => this.cancelBatch(batchId)));
  }

  /** Queues one request and resolves with its message once its batch has ended. */
  public submit(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> {
    if (this.closing.signal.aborted) {
      return Promise.reject(new AnthropicBatchRequestError('The AI batch queue is closed'));
    }
    return new Promise<Anthropic.Message>((resolve, reject) => {
      this.requestCount += 1;
      this.pending.push({
        customId: `request-${this.requestCount.toString()}`,
        params,
        resolve,
        reject,
      });
      if (this.pending.length >= this.maxBatchSize) {
        this.flush();
      } else {
        this.collectTimer ??= setTimeout(() => {
          this.flush();
        }, this.collectWindowMs);
      }
    });
  }

  private flush(): void {
    clearTimeout(this.collectTimer);
    this.collectTimer = undefined;
    const requests = this.pending;
    this.pending = [];
    if (requests.length === 0) return;
    if (this.closing.signal.aborted) {
      const closed = new AnthropicBatchRequestError('The AI batch queue is closed');
      for (const request of requests) request.reject(closed);
      return;
    }
    // runBatch settles every request itself; this only guards against a bug escaping it.
    this.runBatch(requests).catch((error: unknown) => {
      for (const request of requests) request.reject(error);
    });
  }

  private async runBatch(requests: ReadonlyArray<QueuedRequest>): Promise<void> {
    let batch: Anthropic.Messages.MessageBatch;
    try {
      batch = await this.client.messages.batches.create({
        requests: requests.map(({ customId, params }) => ({ custom_id: customId, params })),
      });
    } catch (error: unknown) {
      // Nothing was accepted: every request fails with the error, keeping its status so a 429
      // is retried like on a direct call.
      for (const request of requests) request.reject(error);
      return;
    }

    const byCustomId = new Map(requests.map((request) => [request.customId, request]));
    // Kept until the batch has ended, also after a monitoring failure: close() cancels every
    // batch in it that may still run.
    this.activeBatchIds.add(batch.id);
    if (this.isClosed()) {
      // close() ran while the batch was being created, so its cancellations missed this one.
      await this.cancelBatch(batch.id);
      rejectAbandoned(batch.id, byCustomId);
      return;
    }
    console.warn(
      `AI batch ${batch.id} submitted with ${requests.length.toString()} request(s); waiting for it to end...`,
    );
    try {
      await this.waitUntilEnded(batch);
    } catch (error: unknown) {
      if (this.isClosed()) {
        rejectAbandoned(batch.id, byCustomId);
      } else {
        rejectUnmonitored(batch.id, byCustomId, error);
      }
      return;
    }
    this.activeBatchIds.delete(batch.id);
    try {
      await this.monitored(batch.id, () => this.settleFromResults(batch.id, byCustomId));
    } catch (error: unknown) {
      // The batch has ended and was billed: its prompts must not be sent again either.
      rejectUnmonitored(batch.id, byCustomId, error);
      return;
    }
    for (const request of byCustomId.values()) {
      request.reject(new AnthropicBatchRequestError(`No result for batch request in ${batch.id}`));
    }
  }

  private async cancelBatch(batchId: string): Promise<void> {
    try {
      await this.client.messages.batches.cancel(batchId);
    } catch (error: unknown) {
      console.warn(`Could not cancel AI batch ${batchId}: ${describeError(error)}`);
    }
  }

  /** A method, not a field read: the queue can close while a batch is awaited. */
  private isClosed(): boolean {
    return this.closing.signal.aborted;
  }

  private async waitUntilEnded(batch: Anthropic.Messages.MessageBatch): Promise<void> {
    let status = batch.processing_status;
    while (status !== 'ended') {
      await delay(this.pollIntervalMs, undefined, { signal: this.closing.signal });
      const current = await this.monitored(batch.id, () =>
        this.client.messages.batches.retrieve(batch.id),
      );
      status = current.processing_status;
    }
  }

  /** Settles the waiting requests from the batch results, matched by custom_id. */
  private async settleFromResults(
    batchId: string,
    byCustomId: Map<string, QueuedRequest>,
  ): Promise<void> {
    // Results arrive in any order: match them by custom_id, never by position. A retry after a
    // failure part-way skips the requests already settled.
    for await (const entry of await this.client.messages.batches.results(batchId)) {
      const request = byCustomId.get(entry.custom_id);
      if (request === undefined) continue;
      byCustomId.delete(entry.custom_id);
      if (entry.result.type === 'succeeded') {
        request.resolve(entry.result.message);
      } else {
        request.reject(errorFromResult(entry.result));
      }
    }
  }

  /**
   * Runs one status or result check of an accepted batch, retrying failures (a 429, a dropped
   * connection) after the poll interval, up to `maxMonitoringFailures` in a row.
   */
  private async monitored<T>(batchId: string, check: () => Promise<T>): Promise<T> {
    for (let failures = 1; ; failures += 1) {
      try {
        return await check();
      } catch (error: unknown) {
        if (isAbortError(error) || failures >= this.maxMonitoringFailures) throw error;
        console.warn(
          `Checking AI batch ${batchId} failed (${describeError(error)}); retrying (${failures.toString()}/${this.maxMonitoringFailures.toString()})...`,
        );
        await delay(this.pollIntervalMs, undefined, { signal: this.closing.signal });
      }
    }
  }
}
