import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { applyCommanderOptionAliases, commanderOptionAliases, type CliOptions } from './options';

/** The attribute name Commander gives a flag: `--pr-url` → `prUrl`, `--no-cache` → `cache`. */
function commanderAttributeName(flag: string): string {
  return flag
    .replace(/^--(?:no-)?/u, '')
    .replaceAll(/-([a-z0-9])/gu, (_match, letter: string) => letter.toUpperCase());
}

function cliOptionNames(): ReadonlySet<string> {
  const source = fs.readFileSync(path.join(__dirname, 'options.ts'), 'utf8');
  const start = source.indexOf('export interface CliOptions');
  const body = source.slice(start, source.indexOf('\n}', start));
  // eslint-disable-next-line sonarjs/super-linear-regex -- test over our own source file
  return new Set([...body.matchAll(/^\s+(\w+)\??:/gmu)].map((match) => match[1] ?? ''));
}

/** The long flags of the main command, up to the `init` subcommand in cli.ts. */
function mainCommandFlags(binaryFile: string): ReadonlyArray<string> {
  const source = fs.readFileSync(path.join(__dirname, '..', 'bin', binaryFile), 'utf8');
  const initIndex = source.indexOf(".command('init')");
  const mainCommand = initIndex === -1 ? source : source.slice(0, initIndex);
  return [...mainCommand.matchAll(/\.option\(\s*'(--[a-z0-9-]+)/gu)].map((match) => match[1] ?? '');
}

describe('Commander options', () => {
  it.each(['cli.ts', 'reviewPr.ts'])(
    'maps every flag of %s to a CliOptions field, directly or through an alias',
    (binaryFile) => {
      const optionNames = cliOptionNames();
      const unmapped = mainCommandFlags(binaryFile).filter((flag) => {
        const attributeName = commanderAttributeName(flag);
        return (
          !optionNames.has(attributeName) && commanderOptionAliases[attributeName] === undefined
        );
      });

      expect(unmapped).toEqual([]);
    },
  );

  it('copies Commander names to the CliOptions fields', () => {
    const options = {
      prUrl: 'https://github.com/owner/repo/pull/1',
      prBase: 'main',
      azureOpenaiKey: 'azure-key',
    } as CliOptions;

    applyCommanderOptionAliases(options);

    expect(options).toMatchObject({
      pullRequestUrl: 'https://github.com/owner/repo/pull/1',
      pullRequestBase: 'main',
      azureOpenAiKey: 'azure-key',
    });
  });

  it('keeps a value that is already set on the CliOptions field', () => {
    const options = { prBase: 'develop', pullRequestBase: 'main' } as CliOptions;

    applyCommanderOptionAliases(options);

    expect(options.pullRequestBase).toBe('main');
  });
});
