import { describe, expect, it } from 'vitest';

import { getAllDependencyNames } from './packageDependencies';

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
});
