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

  it('makes aspects that run commands or call the network declare their cache behaviour', () => {
    // These run a tool over the scanned files only (in Docker or via npx), so the default cache
    // key (files + config + tool version) already captures every input. An aspect that reads
    // git history, the network, or files outside `context.files` declares `cacheInputs`,
    // `cacheTtlMs` or `isResultCacheable: false` instead of being added here.
    const fileOnlyCommandAspectIds = new Set([
      'architecture-boundaries',
      'axe-accessibility',
      'bundle-size',
      'code-complete',
      'complexity',
      'dependency-hygiene',
      'duplication',
      'eslint',
      'lodash-eslint',
      'mutation-testing',
      'react-eslint',
      'sonarjs',
      'strict-eslint',
      'typescript',
      'vue-eslint',
    ]);
    const externalCallPattern =
      /\.(?:execCommand|execCommandWithArgs|runCommand)\(|(?<![.\w])fetch\((?!\))|from 'node:child_process'|from '\.\.\/\.\.\/utils\/docker'/;
    const implementationFiles = findImplementationFiles();
    const problems: Array<string> = [];

    for (const aspect of registeredAspects) {
      const instance = aspect.create();
      const implementationFile = implementationFiles.get(instance.constructor.name);
      if (implementationFile === undefined) continue;
      const hasExternalCalls = externalCallPattern.test(
        fs.readFileSync(implementationFile, 'utf8'),
      );
      const declaresCacheBehaviour =
        instance.isResultCacheable === false ||
        (instance.cacheInputs?.length ?? 0) > 0 ||
        instance.cacheTtlMs !== undefined ||
        fileOnlyCommandAspectIds.has(aspect.id);
      if (hasExternalCalls && !declaresCacheBehaviour) {
        problems.push(aspect.id);
      }
    }

    expect(
      problems.join(', '),
      'Aspects that run commands or call the network without declaring cacheInputs, cacheTtlMs or isResultCacheable — or add them to fileOnlyCommandAspectIds when only the scanned files matter',
    ).toBe('');
  });
});
