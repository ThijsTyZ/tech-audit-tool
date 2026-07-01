import { describe, expect, it } from 'vitest';

import { parseAzureDevOpsPrUrl, parseAzureRepoFromRemote, stripRefsHeads } from './azureDevopsApi';

describe('parseAzureDevOpsPrUrl', () => {
  it('parses a standard Azure DevOps PR URL', () => {
    const result = parseAzureDevOpsPrUrl(
      'https://dev.azure.com/WasteVision/Frontend/_git/Frontend/pullrequest/23096',
    );
    expect(result).toEqual({
      organizationUrl: 'https://dev.azure.com/WasteVision',
      project: 'Frontend',
      repo: 'Frontend',
      prNumber: 23_096,
    });
  });

  it('decodes URL-encoded project and repo names', () => {
    const result = parseAzureDevOpsPrUrl(
      'https://dev.azure.com/WasteVision/Waste%20Vision/_git/Frontend/pullrequest/23096',
    );
    expect(result.project).toBe('Waste Vision');
    expect(result.organizationUrl).toBe('https://dev.azure.com/WasteVision');
    expect(result.prNumber).toBe(23_096);
  });

  it('tolerates trailing query strings', () => {
    const result = parseAzureDevOpsPrUrl(
      'https://dev.azure.com/org/proj/_git/repo/pullrequest/42?_a=overview',
    );
    expect(result.prNumber).toBe(42);
    expect(result.repo).toBe('repo');
  });

  it('throws on a non-Azure URL', () => {
    expect(() => parseAzureDevOpsPrUrl('https://github.com/owner/repo/pull/1')).toThrow(
      /Invalid Azure DevOps PR URL/,
    );
  });

  it('throws on a malformed Azure URL', () => {
    expect(() => parseAzureDevOpsPrUrl('https://dev.azure.com/org/proj/_git/repo')).toThrow(
      /Invalid Azure DevOps PR URL/,
    );
  });

  it('throws the validation error on malformed percent-encoding', () => {
    expect(() =>
      parseAzureDevOpsPrUrl('https://dev.azure.com/org/bad%ZZ/_git/repo/pullrequest/1'),
    ).toThrow(/Invalid Azure DevOps PR URL/);
  });
});

describe('stripRefsHeads', () => {
  it('strips the refs/heads/ prefix', () => {
    expect(stripRefsHeads('refs/heads/main')).toBe('main');
  });

  it('keeps nested branch names intact', () => {
    expect(stripRefsHeads('refs/heads/feature/foo')).toBe('feature/foo');
  });

  it('leaves a bare branch name unchanged', () => {
    expect(stripRefsHeads('main')).toBe('main');
  });
});

describe('parseAzureRepoFromRemote', () => {
  it('parses an HTTPS Azure DevOps remote', () => {
    expect(
      parseAzureRepoFromRemote(
        'https://WasteVision@dev.azure.com/WasteVision/Frontend/_git/Frontend',
      ),
    ).toBe('Frontend');
  });

  it('parses an HTTPS remote with a .git suffix', () => {
    expect(parseAzureRepoFromRemote('https://dev.azure.com/org/project/_git/my-repo.git')).toBe(
      'my-repo',
    );
  });

  it('parses an SSH Azure DevOps remote', () => {
    expect(parseAzureRepoFromRemote('git@ssh.dev.azure.com:v3/org/project/my-repo')).toBe(
      'my-repo',
    );
  });

  it('returns undefined for a GitHub remote', () => {
    expect(parseAzureRepoFromRemote('git@github.com:owner/repo.git')).toBeUndefined();
  });

  it('falls back to the raw repo name on malformed percent-encoding', () => {
    expect(parseAzureRepoFromRemote('https://dev.azure.com/org/project/_git/bad%ZZname')).toBe(
      'bad%ZZname',
    );
  });
});
