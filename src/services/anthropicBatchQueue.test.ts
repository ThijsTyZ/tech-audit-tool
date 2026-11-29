import type Anthropic from '@anthropic-ai/sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type AnthropicBatchClient,
  AnthropicBatchQueue,
  AnthropicBatchRequestError,
} from './anthropicBatchQueue';

interface FakeBatches {
  readonly create: ReturnType<typeof vi.fn>;
  readonly retrieve: ReturnType<typeof vi.fn>;
  readonly results: ReturnType<typeof vi.fn>;
  readonly cancel: ReturnType<typeof vi.fn>;
}

function paramsFor(prompt: string): Anthropic.MessageCreateParamsNonStreaming {
  return {
    model: 'claude-opus-5-5',
    max_tokens: 100,
    messages: [{ role: 'user', content: prompt }],
  };
}

function messageWith(text: string): Anthropic.Message {
  return { content: [{ type: 'text', text }] } as unknown as Anthropic.Message;
}

async function* resultsOf(entries: ReadonlyArray<unknown>): AsyncGenerator {
  for (const entry of entries) yield await Promise.resolve(entry);
}

describe('AnthropicBatchQueue', () => {
  let batches: FakeBatches;
  let client: AnthropicBatchClient;

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    batches = { create: vi.fn(), retrieve: vi.fn(), results: vi.fn(), cancel: vi.fn() };
    client = { messages: { batches } } as unknown as AnthropicBatchClient;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('collects requests into one batch and matches results by custom_id', async () => {
    batches.create.mockResolvedValue({ id: 'batch_1', processing_status: 'in_progress' });
    batches.retrieve
      .mockResolvedValueOnce({ id: 'batch_1', processing_status: 'in_progress' })
      .mockResolvedValueOnce({ id: 'batch_1', processing_status: 'ended' });
    // Results come back in a different order than the requests went in.
    batches.results.mockResolvedValue(
      resultsOf([
        { custom_id: 'request-2', result: { type: 'succeeded', message: messageWith('second') } },
        { custom_id: 'request-1', result: { type: 'succeeded', message: messageWith('first') } },
      ]),
    );
    const queue = new AnthropicBatchQueue(client, { collectWindowMs: 5, pollIntervalMs: 0 });

    const [first, second] = await Promise.all([
      queue.submit(paramsFor('one')),
      queue.submit(paramsFor('two')),
    ]);

    expect(batches.create).toHaveBeenCalledTimes(1);
    expect(batches.create).toHaveBeenCalledWith({
      requests: [
        { custom_id: 'request-1', params: paramsFor('one') },
        { custom_id: 'request-2', params: paramsFor('two') },
      ],
    });
    expect(batches.retrieve).toHaveBeenCalledTimes(2);
    expect(first).toEqual(messageWith('first'));
    expect(second).toEqual(messageWith('second'));
  });

  it('submits a full queue at once', async () => {
    batches.create.mockResolvedValue({ id: 'batch_1', processing_status: 'ended' });
    batches.results.mockResolvedValue(
      resultsOf([
        { custom_id: 'request-1', result: { type: 'succeeded', message: messageWith('a') } },
        { custom_id: 'request-2', result: { type: 'succeeded', message: messageWith('b') } },
      ]),
    );
    // A long window: only the size limit can submit the batch within the test.
    const queue = new AnthropicBatchQueue(client, {
      collectWindowMs: 60_000,
      pollIntervalMs: 0,
      maxBatchSize: 2,
    });

    await expect(
      Promise.all([queue.submit(paramsFor('a')), queue.submit(paramsFor('b'))]),
    ).resolves.toHaveLength(2);
  });

  it('rejects errored, expired and missing results with an error per request', async () => {
    batches.create.mockResolvedValue({ id: 'batch_1', processing_status: 'ended' });
    batches.results.mockResolvedValue(
      resultsOf([
        {
          custom_id: 'request-1',
          result: {
            type: 'errored',
            error: { type: 'error', error: { type: 'not_found_error', message: 'model: x' } },
          },
        },
        { custom_id: 'request-2', result: { type: 'expired' } },
      ]),
    );
    const queue = new AnthropicBatchQueue(client, { collectWindowMs: 0, pollIntervalMs: 0 });

    const outcomes = await Promise.allSettled([
      queue.submit(paramsFor('a')),
      queue.submit(paramsFor('b')),
      queue.submit(paramsFor('c')),
    ]);

    const reasons = outcomes.map((outcome) =>
      outcome.status === 'rejected' ? (outcome.reason as AnthropicBatchRequestError) : undefined,
    );
    expect(reasons[0]).toBeInstanceOf(AnthropicBatchRequestError);
    expect(reasons[0]?.status).toBe(404);
    expect(reasons[0]?.message).toBe('model: x');
    expect(reasons[1]?.message).toBe('Batch request expired before it was processed');
    expect(reasons[2]?.message).toBe('No result for batch request in batch_1');
  });

  it('fails every request with the error when the batch cannot be submitted', async () => {
    const rateLimit = Object.assign(new Error('rate limited'), { status: 429 });
    batches.create.mockRejectedValue(rateLimit);
    const queue = new AnthropicBatchQueue(client, { collectWindowMs: 0, pollIntervalMs: 0 });

    const outcomes = await Promise.allSettled([
      queue.submit(paramsFor('a')),
      queue.submit(paramsFor('b')),
    ]);

    expect(outcomes).toEqual([
      { status: 'rejected', reason: rateLimit },
      { status: 'rejected', reason: rateLimit },
    ]);
  });

  it('keeps monitoring an accepted batch when a status check fails', async () => {
    const rateLimit = Object.assign(new Error('rate limited'), { status: 429 });
    batches.create.mockResolvedValue({ id: 'batch_1', processing_status: 'in_progress' });
    batches.retrieve
      .mockRejectedValueOnce(rateLimit)
      .mockResolvedValueOnce({ id: 'batch_1', processing_status: 'ended' });
    batches.results
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValueOnce(
        resultsOf([
          { custom_id: 'request-1', result: { type: 'succeeded', message: messageWith('a') } },
        ]),
      );
    const queue = new AnthropicBatchQueue(client, { collectWindowMs: 0, pollIntervalMs: 0 });

    await expect(queue.submit(paramsFor('a'))).resolves.toEqual(messageWith('a'));
    expect(batches.create).toHaveBeenCalledTimes(1);
  });

  it('gives up on an accepted batch without a status, so callers do not resubmit it', async () => {
    const rateLimit = Object.assign(new Error('rate limited'), { status: 429 });
    batches.create.mockResolvedValue({ id: 'batch_1', processing_status: 'in_progress' });
    batches.retrieve.mockRejectedValue(rateLimit);
    const queue = new AnthropicBatchQueue(client, {
      collectWindowMs: 0,
      pollIntervalMs: 0,
      maxMonitoringFailures: 3,
    });

    const rejection: unknown = await queue.submit(paramsFor('a')).catch((error: unknown) => error);

    expect(rejection).toBeInstanceOf(AnthropicBatchRequestError);
    expect((rejection as AnthropicBatchRequestError).status).toBeUndefined();
    expect((rejection as AnthropicBatchRequestError).message).toBe(
      'Lost track of AI batch batch_1: rate limited',
    );
    expect(batches.retrieve).toHaveBeenCalledTimes(3);
    expect(batches.create).toHaveBeenCalledTimes(1);
  });

  it('stops polling and cancels running batches when closed', async () => {
    batches.create.mockResolvedValue({ id: 'batch_1', processing_status: 'in_progress' });
    const queue = new AnthropicBatchQueue(client, { collectWindowMs: 0, pollIntervalMs: 60_000 });
    const waiting = queue.submit(paramsFor('a')).catch((error: unknown) => error);
    await vi.waitFor(() => {
      expect(batches.create).toHaveBeenCalledTimes(1);
    });

    await queue.close();

    expect(batches.cancel).toHaveBeenCalledWith('batch_1');
    expect(await waiting).toEqual(
      new AnthropicBatchRequestError(
        'AI batch batch_1 was abandoned at the end of the run',
        undefined,
        false,
      ),
    );
    expect(batches.retrieve).not.toHaveBeenCalled();
    await expect(queue.submit(paramsFor('b'))).rejects.toThrow('The AI batch queue is closed');
  });

  it('marks a lost batch as not retryable and still cancels it on close', async () => {
    batches.create.mockResolvedValue({ id: 'batch_1', processing_status: 'in_progress' });
    batches.retrieve.mockRejectedValue(new Error('connection reset'));
    const queue = new AnthropicBatchQueue(client, {
      collectWindowMs: 0,
      pollIntervalMs: 0,
      maxMonitoringFailures: 1,
    });

    const rejection: unknown = await queue.submit(paramsFor('a')).catch((error: unknown) => error);
    await queue.close();

    expect((rejection as AnthropicBatchRequestError).isRetryable).toBe(false);
    expect(batches.cancel).toHaveBeenCalledWith('batch_1');
  });

  it('cancels a batch that was still being created when the queue closed', async () => {
    let finishCreate: ((batch: unknown) => void) | undefined;
    batches.create.mockReturnValue(
      new Promise((resolve) => {
        finishCreate = resolve;
      }),
    );
    const queue = new AnthropicBatchQueue(client, { collectWindowMs: 0, pollIntervalMs: 0 });
    const waiting = queue.submit(paramsFor('a')).catch((error: unknown) => error);
    await vi.waitFor(() => {
      expect(batches.create).toHaveBeenCalledTimes(1);
    });

    await queue.close();
    finishCreate?.({ id: 'batch_1', processing_status: 'in_progress' });

    expect(await waiting).toEqual(
      new AnthropicBatchRequestError(
        'AI batch batch_1 was abandoned at the end of the run',
        undefined,
        false,
      ),
    );
    expect(batches.cancel).toHaveBeenCalledWith('batch_1');
    expect(batches.retrieve).not.toHaveBeenCalled();
  });
});
