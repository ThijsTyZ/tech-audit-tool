import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyAiBatchMode, createConsensusVerifier } from './aiSetup';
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

describe('createConsensusVerifier', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  const anthropicAudit = (): AiService =>
    makeService({ describeConfiguration: () => 'anthropic:claude-opus-5-5:medium' });

  it('returns nothing without a consensus config', () => {
    expect(createConsensusVerifier(undefined, anthropicAudit(), {})).toBeUndefined();
  });

  it('builds the configured provider with the configured model', () => {
    const verifier = createConsensusVerifier(
      { provider: 'openai', model: 'gpt-5' },
      anthropicAudit(),
      { openaiKey: 'sk-test' },
    );

    expect(verifier?.describeConfiguration?.()).toMatch(/^openai:gpt-5:/);
  });

  it("defaults to the audit's provider", () => {
    const verifier = createConsensusVerifier({ model: 'claude-sonnet-5-5' }, anthropicAudit(), {
      anthropicKey: 'sk-ant-test',
    });

    expect(verifier?.describeConfiguration?.()).toMatch(/^anthropic:claude-sonnet-5-5:/);
  });

  it('warns when the same model would verify its own findings', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const verifier = createConsensusVerifier({}, anthropicAudit(), { anthropicKey: 'sk-ant-test' });

    expect(verifier).toBeDefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('same model verifies'));
  });

  it('warns and returns nothing when the provider has no credentials', () => {
    vi.stubEnv('OPENAI_API_KEY', '');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(createConsensusVerifier({ provider: 'openai' }, anthropicAudit(), {})).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"openai" provider'));
  });

  it('warns and returns nothing without an audit AI service', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(createConsensusVerifier({ model: 'gpt-5' }, undefined, {})).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('without an AI provider'));
  });
});
