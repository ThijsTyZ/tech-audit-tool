import { describe, expect, it } from 'vitest';

import { type AuditContext } from '../types';
import { buildPullRequestPromptContext } from './promptContext';

function createContext(overrides: Partial<AuditContext>): AuditContext {
  return {
    projectRoot: '/project',
    files: [],
    config: {},
    isPullRequestMode: true,
    getChangedFiles: async () => [],
    getDiff: async () => '',
    readFile: async () => '',
    fileExists: async () => false,
    execCommand: async () => '',
    execCommandWithArgs: async () => '',
    ...overrides,
  } as AuditContext;
}

describe('buildPullRequestPromptContext', () => {
  it('should return an empty string when not in PR mode', () => {
    const context = createContext({ isPullRequestMode: false, pullRequestTitle: 'Add login' });
    expect(buildPullRequestPromptContext(context)).toBe('');
  });

  it('should return an empty string when no title is available', () => {
    const context = createContext({});
    expect(buildPullRequestPromptContext(context)).toBe('');
  });

  it('should include the PR title and intent instruction', () => {
    const context = createContext({ pullRequestTitle: 'Add login form' });
    const result = buildPullRequestPromptContext(context);

    expect(result).toContain('PR title: Add login form');
    expect(result).toContain("Judge the changes in light of the PR's stated intent.");
    expect(result).not.toContain('PR description:');
  });

  it('should include the PR description when present', () => {
    const context = createContext({
      pullRequestTitle: 'Add login form',
      pullRequestDescription: 'Implements OAuth login with Google.',
    });
    const result = buildPullRequestPromptContext(context);

    expect(result).toContain('PR description: Implements OAuth login with Google.');
  });

  it('should truncate long descriptions', () => {
    const context = createContext({
      pullRequestTitle: 'Big PR',
      pullRequestDescription: 'x'.repeat(2000),
    });
    const result = buildPullRequestPromptContext(context);

    expect(result).toContain('… (truncated)');
    expect(result.length).toBeLessThan(1300);
  });
});
