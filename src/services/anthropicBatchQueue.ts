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
}

/** The Message Batches part of the Anthropic client that the queue uses. */
export type AnthropicBatchClient = Pick<Anthropic, 'messages'>;

const defaultCollectWindowMs = 2000;
const defaultPollIntervalMs = 15_000;
/** Well below the API limit of 100,000 requests (and 256 MB) per batch. */
const defaultMaxBatchSize = 1000;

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

  public constructor(message: string, status?: number) {
    super(message);
    this.name = 'AnthropicBatchRequestError';
    this.status = status;
  }
}

interface QueuedRequest {
  readonly customId: string;
  readonly params: Anthropic.MessageCreateParamsNonStreaming;
  readonly resolve: (message: Anthropic.Message) => void;
  readonly reject: (error: unknown) => void;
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
  private pending: Array<QueuedRequest> = [];
  private collectTimer: ReturnType<typeof setTimeout> | undefined;
  private requestCount = 0;

  public constructor(
    private readonly client: AnthropicBatchClient,
    options: AnthropicBatchQueueOptions = {},
  ) {
    this.collectWindowMs = options.collectWindowMs ?? defaultCollectWindowMs;
    this.pollIntervalMs = options.pollIntervalMs ?? defaultPollIntervalMs;
    this.maxBatchSize = options.maxBatchSize ?? defaultMaxBatchSize;
  }

  /** Queues one request and resolves with its message once its batch has ended. */
  public submit(params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> {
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
    // runBatch settles every request itself; this only guards against a bug escaping it.
    this.runBatch(requests).catch((error: unknown) => {
      for (const request of requests) request.reject(error);
    });
  }

  private async runBatch(requests: ReadonlyArray<QueuedRequest>): Promise<void> {
    const byCustomId = new Map(requests.map((request) => [request.customId, request]));
    try {
      const batch = await this.client.messages.batches.create({
        requests: requests.map(({ customId, params }) => ({ custom_id: customId, params })),
      });
      console.warn(
        `AI batch ${batch.id} submitted with ${requests.length.toString()} request(s); waiting for it to end...`,
      );
      let status = batch.processing_status;
      while (status !== 'ended') {
        await delay(this.pollIntervalMs);
        const current = await this.client.messages.batches.retrieve(batch.id);
        status = current.processing_status;
      }
      // Results arrive in any order: match them by custom_id, never by position.
      for await (const entry of await this.client.messages.batches.results(batch.id)) {
        const request = byCustomId.get(entry.custom_id);
        if (request === undefined) continue;
        byCustomId.delete(entry.custom_id);
        if (entry.result.type === 'succeeded') {
          request.resolve(entry.result.message);
        } else {
          request.reject(errorFromResult(entry.result));
        }
      }
      for (const request of byCustomId.values()) {
        request.reject(
          new AnthropicBatchRequestError(`No result for batch request in ${batch.id}`),
        );
      }
    } catch (error: unknown) {
      // Submitting or polling failed: every request still waiting fails the same way, keeping
      // the error's status so a 429 is retried like on a direct call.
      for (const request of byCustomId.values()) request.reject(error);
    }
  }
}
