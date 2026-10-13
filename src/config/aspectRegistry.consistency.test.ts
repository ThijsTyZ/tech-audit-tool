import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { getAvailableAspects } from './aspects';

/**
 * Guards the manual bookkeeping around adding an aspect: every registered
 * aspect must be listed in the README, the README intro count must match the
 * registry, and every aspect implementation must have a co-located test.
 */
describe('aspect registry consistency', () => {
  const repositoryRoot = path.resolve(__dirname, '../..');
  const aspectsDirectory = path.join(repositoryRoot, 'src/aspects');
  const readme = fs.readFileSync(path.join(repositoryRoot, 'README.md'), 'utf8');

  // Passing a truthy AI service includes the AI-only aspects, so this is the full registry.
  const registeredAspects = getAvailableAspects({});

  const extractReadmeSection = (heading: string): string => {
    const start = readme.indexOf(`\n## ${heading}\n`);
    if (start === -1) return '';
    const end = readme.indexOf('\n## ', start + 1);
    return end === -1 ? readme.slice(start) : readme.slice(start, end);
  };

  const findImplementationFiles = (): ReadonlyMap<string, string> => {
    const implementationFiles = new Map<string, string>();
    for (const entry of fs.readdirSync(aspectsDirectory, { recursive: true, encoding: 'utf8' })) {
      if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
        implementationFiles.set(path.basename(entry, '.ts'), path.join(aspectsDirectory, entry));
      }
    }
    return implementationFiles;
  };

  it('has unique aspect ids', () => {
    const ids = registeredAspects.map((aspect) => aspect.id);
    const duplicateIds = ids.filter((id, index) => ids.indexOf(id) !== index);

    expect(
      duplicateIds.join(', '),
      'Aspect ids registered more than once in src/config/aspects.ts',
    ).toBe('');
  });

  it('lists every registered aspect id in backticks in the README "Audit Aspects" section', () => {
    const section = extractReadmeSection('Audit Aspects');
    const missingIds = registeredAspects
      .map((aspect) => aspect.id)
      .filter((id) => !section.includes(`\`${id}\``));

    expect(
      missingIds.join(', '),
      'Registered aspects missing from the README "Audit Aspects" list — add a bullet with the id in backticks',
    ).toBe('');
  });

  it('states the registry size as the aspect count in the README intro', () => {
    const countMatch = /ships (\d+) audit aspects/.exec(readme);

    expect(countMatch, 'README intro must contain "ships N audit aspects"').not.toBeNull();
    expect(
      Number(countMatch?.[1]),
      'README intro "ships N audit aspects" does not match the number of aspects in src/config/aspects.ts',
    ).toBe(registeredAspects.length);
  });

  it('has a co-located test for every registered aspect implementation', () => {
    const implementationFiles = findImplementationFiles();
    const problems: Array<string> = [];

    for (const aspect of registeredAspects) {
      const className = aspect.create().constructor.name;
      const implementationFile = implementationFiles.get(className);
      if (!implementationFile) {
        problems.push(`${aspect.id}: no implementation file ${className}.ts under src/aspects`);
        continue;
      }
      const testFile = implementationFile.replace(/\.ts$/, '.test.ts');
      if (!fs.existsSync(testFile)) {
        problems.push(`${aspect.id}: missing ${path.relative(repositoryRoot, testFile)}`);
      }
    }

    expect(problems.join('\n'), 'Aspects without a co-located *.test.ts').toBe('');
  });
});
