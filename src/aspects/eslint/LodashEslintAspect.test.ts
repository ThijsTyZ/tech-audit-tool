import { describe, it, expect } from 'vitest';

import { LodashEslintAspect } from './LodashEslintAspect';
import { type AuditContext } from '../../types';

interface DetectLodashHost {
  readonly detectLodash: (context: AuditContext) => Promise<boolean>;
}

describe('LodashEslintAspect', () => {
  const aspect = new LodashEslintAspect() as unknown as DetectLodashHost;

  // projectRoot deliberately doesn't exist on disk, so the package.json-based
  // detection (which reads the real filesystem, not context.readFile) always
  // misses and falls through to the source-scan fallback under test.
  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/nonexistent-test-project-root',
      files,
      readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
    }) as unknown as AuditContext;

  it('does not detect lodash from a non-import string mentioning "lodash"', async () => {
    const context = mockContext(['src/core/ProjectProfileDetector.ts'], {
      'src/core/ProjectProfileDetector.ts':
        "const hasLodash = hasDependency(packageJson, 'lodash', 'lodash-es');",
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(false);
  });

  it('does not detect lodash from an unrelated comment or error message', async () => {
    const context = mockContext(['src/utils/misc.ts'], {
      'src/utils/misc.ts': [
        "// This project deliberately avoids 'lodash' and 'underscore'.",
        "throw new Error('lodash-es is not supported here');",
      ].join('\n'),
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(false);
  });

  it('detects a default import of lodash', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': "import _ from 'lodash';",
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(true);
  });

  it('detects a named import from lodash-es', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': "import { debounce } from 'lodash-es';",
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(true);
  });

  it('detects a partial import like lodash/map', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': "import map from 'lodash/map';",
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(true);
  });

  it('detects a side-effect-only import of underscore', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': "import 'underscore';",
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(true);
  });

  it('detects a CommonJS require of lodash', async () => {
    const context = mockContext(['src/app.js'], {
      'src/app.js': "const _ = require('lodash');",
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(true);
  });

  it('detects a dynamic import of lodash-es', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': "const _ = await import('lodash-es');",
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(true);
  });

  it('does not detect lodash from a "from" wording inside an error message string', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': `throw new Error("Migrated from 'lodash'");`,
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(false);
  });

  it('does not detect lodash from an import mentioned inside a comment', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': ["// import _ from 'lodash'", 'export const value = 1;'].join('\n'),
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(false);
  });

  it('detects a lodash import inside a Vue <script> block', async () => {
    const context = mockContext(['src/App.vue'], {
      'src/App.vue': [
        '<template><div /></template>',
        '<script setup lang="ts">',
        "import { debounce } from 'lodash-es';",
        '</script>',
      ].join('\n'),
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(true);
  });

  it('does not detect lodash from wording in a Vue template or style block', async () => {
    const context = mockContext(['src/App.vue'], {
      'src/App.vue': [
        "<template><div>import _ from 'lodash'</div></template>",
        '<script>',
        'export default {};',
        '</script>',
        '<style>/* from "lodash" */</style>',
      ].join('\n'),
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(false);
  });

  it('returns false when no source files reference lodash at all', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'export function add(a: number, b: number): number { return a + b; }',
    });

    await expect(aspect.detectLodash(context)).resolves.toBe(false);
  });
});
