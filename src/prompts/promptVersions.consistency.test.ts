import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  aiPromptVersionOf,
  aiPromptVersions,
  aspectsWithoutAiPrompt,
  sharedPromptSources,
} from './promptVersions';
import { getAvailableAspects } from '../config/aspects';

const sourceDirectory = path.resolve(__dirname, '..');

/** The fingerprint `promptVersions.ts` records: the prompt module plus the shared sources. */
function fingerprintOf(module: string): string {
  const hash = createHash('sha256');
  for (const file of [path.join('prompts', module), ...sharedPromptSources]) {
    hash.update(fs.readFileSync(path.join(sourceDirectory, file), 'utf8').replaceAll('\r\n', '\n'));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

/**
 * Guards prompt versioning: every AI aspect has a versioned prompt module, and a prompt module
 * cannot change without its fingerprint (and, for a text change, its version) being updated.
 */
describe('AI prompt versions', () => {
  const promptsDirectory = __dirname;
  // Passing a truthy AI service includes the AI-only aspects, so this is the full registry.
  const aiAspectIds = getAvailableAspects({})
    .filter((metadata) => metadata.create().aiMode !== undefined)
    .map((metadata) => metadata.id as string);

  it('gives every AI aspect a prompt version, or lists it as sending no prompt', () => {
    const unversioned = aiAspectIds.filter(
      (id) => aiPromptVersions[id] === undefined && !aspectsWithoutAiPrompt.has(id),
    );

    expect(unversioned).toEqual([]);
  });

  it('only versions registered AI aspects', () => {
    const unknown = Object.keys(aiPromptVersions).filter((id) => !aiAspectIds.includes(id));
    const stale = [...aspectsWithoutAiPrompt].filter((id) => !aiAspectIds.includes(id));

    expect([...unknown, ...stale]).toEqual([]);
  });

  it('versions every prompt module in this directory', () => {
    const versionedModules = new Set(Object.values(aiPromptVersions).map(({ module }) => module));
    const modules = fs
      .readdirSync(promptsDirectory)
      .filter((file) => file.endsWith('Prompt.ts'))
      .toSorted((first, second) => first.localeCompare(second, 'en'));

    expect(modules.filter((module) => !versionedModules.has(module))).toEqual([]);
  });

  it.each(Object.entries(aiPromptVersions))(
    'matches the recorded fingerprint of the %s prompt',
    (aspectId, { module, fingerprint, version }) => {
      const actual = fingerprintOf(module);

      expect(
        actual,
        `src/prompts/${module} or a shared prompt source (${sharedPromptSources.join(', ')}) changed. If the prompt text changed, raise the ${aspectId} version to ${(version + 1).toString()} and add the \`npm run eval -- --ai\` delta to the PR; in any case set its fingerprint to '${actual}' in promptVersions.ts.`,
      ).toBe(fingerprint);
    },
  );

  it('reports no version for an aspect without AI prompts', () => {
    expect(aiPromptVersionOf('naming-analysis')).toBe(1);
    expect(aiPromptVersionOf('data-flow')).toBeUndefined();
  });
});
