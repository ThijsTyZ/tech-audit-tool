import { describe, expect, it } from 'vitest';

import { composeSystemPrompt } from './sharedContext';

describe('composeSystemPrompt', () => {
  it('puts the shared context ahead of the system prompt', () => {
    expect(composeSystemPrompt('Be terse.', 'Project overview')).toBe(
      'Project overview\n\nBe terse.',
    );
  });

  it('falls back to the default system prompt', () => {
    expect(composeSystemPrompt(undefined, undefined)).toBe('You are a helpful assistant.');
    expect(composeSystemPrompt(undefined, 'Overview')).toBe(
      'Overview\n\nYou are a helpful assistant.',
    );
  });
});
