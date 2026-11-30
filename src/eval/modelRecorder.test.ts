import { describe, expect, it, vi } from 'vitest';

import { ModelRecorder } from './modelRecorder';
import { type AiService } from '../services/AiService';
import { type AspectId } from '../types';

function makeService(models: ReadonlyArray<string>): AiService {
  const generateWithUsage = vi.fn();
  for (const model of models) {
    generateWithUsage.mockResolvedValueOnce({
      text: 'answer',
      usage: { model, inputTokens: 1, outputTokens: 1 },
    });
  }
  return {
    generate: vi.fn().mockResolvedValue('plain'),
    generateWithUsage,
    describeConfiguration: () => 'anthropic:claude-opus-5-5:medium',
    setModel: vi.fn(),
    setEffort: vi.fn(),
    getAvailableModels: vi.fn().mockResolvedValue([]),
  };
}

describe('ModelRecorder', () => {
  it('records the answering models per aspect', async () => {
    const recorder = new ModelRecorder(
      makeService(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5']),
    );

    recorder.startAspect('documentation' as AspectId);
    await recorder.service.generateWithUsage?.('prompt', 'system');
    await recorder.service.generate('prompt', 'system');
    recorder.startAspect('naming-analysis' as AspectId);
    await expect(recorder.service.generate('prompt')).resolves.toBe('answer');

    expect(recorder.models()).toEqual(
      new Map([
        ['documentation', ['claude-opus-5-5', 'claude-sonnet-5-5']],
        ['naming-analysis', ['claude-opus-5-5']],
      ]),
    );
  });

  it('keeps the result-cache key of the wrapped service', () => {
    const recorder = new ModelRecorder(makeService([]));

    expect(recorder.service.describeConfiguration?.()).toBe('anthropic:claude-opus-5-5:medium');
  });

  it('falls back to generate for a service without usage', async () => {
    const service = makeService([]);
    delete service.generateWithUsage;
    const recorder = new ModelRecorder(service);
    recorder.startAspect('documentation' as AspectId);

    await expect(recorder.service.generate('prompt')).resolves.toBe('plain');
    expect(recorder.service.generateWithUsage).toBeUndefined();
    expect(recorder.models().size).toBe(0);
  });
});
