import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyAiBatchMode } from './aiSetup';
import { type CliOptions } from './options';
import { type AiService } from '../services/AiService';

function makeService(overrides: Partial<AiService> = {}): AiService {
  return {
    generate: vi.fn(),
    setModel: vi.fn(),
    setEffort: vi.fn(),
    getAvailableModels: vi.fn(),
    ...overrides,
  };
}

describe('applyAiBatchMode', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('switches a provider with a batch API to batch mode', () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const enableBatchMode = vi.fn();
    const options: CliOptions = { aiBatch: true };

    applyAiBatchMode(makeService({ enableBatchMode }), options);

    expect(enableBatchMode).toHaveBeenCalledTimes(1);
    expect(options.aiBatch).toBe(true);
  });

  it('warns and clears the flag for a provider without a batch API', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const options: CliOptions = { aiBatch: true };

    applyAiBatchMode(makeService(), options);

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('only supported with the Anthropic'));
    expect(options.aiBatch).toBe(false);
  });

  it('does nothing without --ai-batch', () => {
    const enableBatchMode = vi.fn();

    applyAiBatchMode(makeService({ enableBatchMode }), {});

    expect(enableBatchMode).not.toHaveBeenCalled();
  });
});
