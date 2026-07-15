import fastGlob from 'fast-glob';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { getAvailableAspects } from './aspects';

describe('aspect registry Docker flags', () => {
  it('marks every aspect that uses Docker with isDockerRequired', async () => {
    const aspectsDirectory = path.join(__dirname, '../aspects');
    const sourceFiles = await fastGlob('**/*.ts', {
      cwd: aspectsDirectory,
      ignore: ['**/*.test.ts'],
      absolute: true,
      onlyFiles: true,
    });

    const dockerImportPattern = /from '[^']*utils\/docker'/;
    const aspectIdPattern = /\bid = '([^']+)' as AspectId/;

    const dockerAspectIds: Array<string> = [];
    for (const filePath of sourceFiles) {
      const content = await fs.readFile(filePath, 'utf8');
      if (!dockerImportPattern.test(content)) {
        continue;
      }
      const idMatch = aspectIdPattern.exec(content);
      if (idMatch?.[1] !== undefined) {
        dockerAspectIds.push(idMatch[1]);
      }
    }

    // Guard against the detection silently matching nothing (e.g. after a refactor
    // of the docker utility path), which would make this test pass vacuously.
    expect(dockerAspectIds.length).toBeGreaterThan(0);

    const registry = getAvailableAspects();
    const aspectIdsMissingFlag = dockerAspectIds.filter(
      (aspectId) => registry.find((aspect) => aspect.id === aspectId)?.isDockerRequired !== true,
    );

    expect(aspectIdsMissingFlag).toEqual([]);
  });
});
