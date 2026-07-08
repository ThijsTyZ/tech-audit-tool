import { describe, expect, it } from 'vitest';

import {
  createMissingPackageJsonResult,
  filterByDependencyPrefixes,
  getAllDependencyNames,
  readPackageJson,
} from './packageDependencies';
import { type AspectId, type AuditContext } from '../types';

const contextWithPackageJson = (content: string | undefined): AuditContext =>
  ({
    readFile: async (filePath: string): Promise<string> => {
      if (filePath === 'package.json' && content !== undefined) {
        return content;
      }
      throw new Error(`File not found: ${filePath}`);
    },
  }) as unknown as AuditContext;

describe('readPackageJson', () => {
  it('should parse a valid package.json object', async () => {
    const packageJson = await readPackageJson(
      contextWithPackageJson('{"dependencies": {"react": "^18.2.0"}}'),
    );

    expect(packageJson?.dependencies).toEqual({ react: '^18.2.0' });
  });

  it('should return undefined when package.json is missing', async () => {
    expect(await readPackageJson(contextWithPackageJson(undefined))).toBeUndefined();
  });

  it('should return undefined for malformed JSON', async () => {
    expect(await readPackageJson(contextWithPackageJson('{not json'))).toBeUndefined();
  });

  it('should return undefined for valid JSON that is not an object', async () => {
    expect(await readPackageJson(contextWithPackageJson('null'))).toBeUndefined();
    expect(await readPackageJson(contextWithPackageJson('[]'))).toBeUndefined();
    expect(await readPackageJson(contextWithPackageJson('"web-vitals"'))).toBeUndefined();
  });
});

describe('getAllDependencyNames', () => {
  it('should collect names from all dependency sections', () => {
    const names = getAllDependencyNames({
      dependencies: { react: '^18.2.0' },
      devDependencies: { vitest: '^2.0.0' },
      peerDependencies: { vue: '^3.4.0' },
      optionalDependencies: { fsevents: '^2.3.0' },
    });

    expect(names).toEqual(['react', 'vitest', 'vue', 'fsevents']);
  });

  it('should return an empty array when no dependency sections are present', () => {
    expect(getAllDependencyNames({})).toEqual([]);
  });

  it('should ignore malformed sections instead of returning their indices', () => {
    const malformed = JSON.parse('{"dependencies": ["web-vitals"]}') as Record<string, unknown>;

    expect(getAllDependencyNames(malformed)).toEqual([]);
  });
});

describe('filterByDependencyPrefixes', () => {
  const sdks = [
    { name: 'Datadog RUM', dependencyPrefixes: ['@datadog/browser-rum'] },
    { name: 'Sentry', dependencyPrefixes: ['@sentry/'] },
  ];

  it('should keep items whose prefixes match an installed dependency', () => {
    const matched = filterByDependencyPrefixes(sdks, ['@datadog/browser-rum-react', 'react']);

    expect(matched.map((sdk) => sdk.name)).toEqual(['Datadog RUM']);
  });

  it('should return an empty array when nothing matches', () => {
    expect(filterByDependencyPrefixes(sdks, ['react', 'express'])).toEqual([]);
  });
});

describe('createMissingPackageJsonResult', () => {
  it('should return a critical score-0 result with the given details', () => {
    const result = createMissingPackageJsonResult(
      'web-vitals' as AspectId,
      'Web Vitals / RUM Instrumentation',
      'A valid package.json is required.',
    );

    expect(result.score).toBe(0);
    expect(result.summary).toBe('Could not read package.json.');
    expect(result.details).toBe('A valid package.json is required.');
    expect(result.issues[0]?.severity).toBe('critical');
    expect(result.issues[0]?.message).toBe('Missing or invalid package.json');
  });
});
