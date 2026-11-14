import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadPluginAspects } from './PluginLoader';
import { runAudit } from '../api/runAudit';
import { type AspectId, type AuditContext } from '../types';

const examplePluginPath = path.resolve(__dirname, '../../examples/plugin-example');

/** A CommonJS plugin module exporting one aspect with the given id and result. */
function pluginSource(aspectId: string, options: { readonly category?: string } = {}): string {
  return `module.exports = {
  name: 'test-plugin',
  aspects: [{
    id: '${aspectId}',
    name: 'Aspect ${aspectId}',
    category: '${options.category ?? 'quality'}',
    create: () => ({
      id: '${aspectId}',
      name: 'Aspect ${aspectId}',
      run: async () => ({
        aspectId: '${aspectId}',
        aspectName: 'Aspect ${aspectId}',
        score: 80,
        summary: 'ok',
        details: '',
        issues: [{ severity: 'low', message: 'from ${aspectId}' }],
      }),
    }),
  }],
};
`;
}

const stubContext = {} as AuditContext;

describe('loadPluginAspects', () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(path.join(os.tmpdir(), 'plugin-loader-'));
    await writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'host' }));
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  const writePlugin = async (relativePath: string, source: string): Promise<void> => {
    const filePath = path.join(projectRoot, relativePath);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, source);
  };

  it('loads a plugin from a path relative to the project root', async () => {
    await writePlugin('plugins/local.js', pluginSource('local-check'));

    const result = loadPluginAspects(projectRoot, ['./plugins/local.js']);

    expect(result.errors).toEqual([]);
    expect(result.failures).toEqual([]);
    expect(result.aspects.map((aspect) => aspect.id)).toEqual(['local-check']);
    expect(result.aspects[0]?.category).toBe('quality');
    expect(result.aspects[0]?.value).toBe('local-check');
  });

  it("loads a plugin package from the project's node_modules", async () => {
    await writePlugin(
      'node_modules/tech-audit-plugin-acme/package.json',
      JSON.stringify({ name: 'tech-audit-plugin-acme', main: 'main.js' }),
    );
    await writePlugin('node_modules/tech-audit-plugin-acme/main.js', pluginSource('acme-check'));

    const result = loadPluginAspects(projectRoot, ['tech-audit-plugin-acme']);

    expect(result.errors).toEqual([]);
    expect(result.aspects.map((aspect) => aspect.id)).toEqual(['acme-check']);
  });

  it('accepts a plugin exported as default (ES module interop)', async () => {
    await writePlugin(
      'esm.js',
      `const plugin = (() => { const module = { exports: {} }; ${pluginSource('esm-check')}; return module.exports; })();
exports.default = plugin;`,
    );

    const result = loadPluginAspects(projectRoot, ['./esm.js']);

    expect(result.errors).toEqual([]);
    expect(result.aspects.map((aspect) => aspect.id)).toEqual(['esm-check']);
  });

  it('loads the bundled example plugin', () => {
    const result = loadPluginAspects(projectRoot, [examplePluginPath]);

    expect(result.errors).toEqual([]);
    expect(result.aspects.map((aspect) => aspect.id)).toEqual([
      'org-banned-imports',
      'org-codeowners',
    ]);
  });

  it('reports a plugin that cannot be found without throwing', async () => {
    const result = loadPluginAspects(projectRoot, ['./missing-plugin.js']);

    expect(result.aspects).toEqual([]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.plugin).toBe('./missing-plugin.js');
    expect(result.failures.map((failure) => failure.id)).toEqual(['plugin:./missing-plugin.js']);

    const failureResult = await result.failures[0]?.create().run(stubContext);
    expect(failureResult?.score).toBe(0);
    expect(failureResult?.issues).toEqual([
      expect.objectContaining({ severity: 'critical', isExecutionFailure: true }),
    ]);
    expect(failureResult?.issues[0]?.message).toContain('Plugin "./missing-plugin.js" failed');
  });

  it('reports a plugin whose module throws while loading', async () => {
    await writePlugin('broken.js', "throw new Error('boom at load');");

    const result = loadPluginAspects(projectRoot, ['./broken.js']);

    expect(result.errors[0]?.message).toContain('boom at load');
    expect(result.failures).toHaveLength(1);
  });

  it('reports a module that does not export a plugin', async () => {
    await writePlugin('not-a-plugin.js', 'module.exports = { hello: "world" };');

    const result = loadPluginAspects(projectRoot, ['./not-a-plugin.js']);

    expect(result.errors[0]?.message).toContain('does not export a plugin');
  });

  it('rejects aspect ids that collide with a built-in aspect', async () => {
    await writePlugin('collide.js', pluginSource('todo-comments'));

    const result = loadPluginAspects(projectRoot, ['./collide.js']);

    expect(result.aspects).toEqual([]);
    expect(result.errors).toEqual([
      expect.objectContaining({ aspectId: 'todo-comments', plugin: './collide.js' }),
    ]);
    expect(result.errors[0]?.message).toContain('already used');
  });

  it('rejects aspect ids that collide with another plugin and keeps the first', async () => {
    await writePlugin('first.js', pluginSource('shared-check'));
    await writePlugin('second.js', pluginSource('shared-check'));

    const result = loadPluginAspects(projectRoot, ['./first.js', './second.js']);

    expect(result.aspects.map((aspect) => aspect.id)).toEqual(['shared-check']);
    expect(result.errors).toEqual([expect.objectContaining({ plugin: './second.js' })]);
    expect(result.failures.map((failure) => failure.id)).toEqual(['plugin:./second.js']);
  });

  it('loads a duplicate specifier only once', async () => {
    await writePlugin('once.js', pluginSource('once-check'));

    const result = loadPluginAspects(projectRoot, ['./once.js', './once.js']);

    expect(result.errors).toEqual([]);
    expect(result.aspects).toHaveLength(1);
  });

  it('skips invalid aspect definitions but keeps the valid ones of the same plugin', async () => {
    await writePlugin(
      'mixed.js',
      `const valid = require('./valid.js');
module.exports = {
  aspects: [
    ...valid.aspects,
    { id: 'Not Kebab', name: 'x', category: 'quality', create: () => ({}) },
    { id: 'bad-category', name: 'x', category: 'nonsense', create: () => ({}) },
    { id: 'no-create', name: 'x', category: 'quality' },
    { id: 'no-name', category: 'quality', create: () => ({}) },
    'not an object',
  ],
};`,
    );
    await writePlugin('valid.js', pluginSource('valid-check'));

    const result = loadPluginAspects(projectRoot, ['./mixed.js']);

    expect(result.aspects.map((aspect) => aspect.id)).toEqual(['valid-check']);
    expect(result.errors.map((error) => error.message)).toEqual([
      expect.stringContaining('kebab-case'),
      expect.stringContaining('unknown category'),
      expect.stringContaining('create()'),
      expect.stringContaining('non-empty name'),
      expect.stringContaining('must be an object'),
    ]);
    expect(result.failures).toHaveLength(1);
  });

  it('reserves AI-only built-in ids even when no AI service is configured', async () => {
    await writePlugin('naming.js', pluginSource('naming-analysis'));

    const result = loadPluginAspects(projectRoot, ['./naming.js']);

    expect(result.aspects).toEqual([]);
    expect(result.errors[0]?.message).toContain('already used');
  });

  it('reports a plugin whose aspects getter throws', async () => {
    await writePlugin(
      'getter.js',
      "Object.defineProperty(module.exports, 'aspects', { get() { throw new Error('getter broke'); } });",
    );

    const result = loadPluginAspects(projectRoot, ['./getter.js']);

    expect(result.errors).toEqual([expect.objectContaining({ plugin: './getter.js' })]);
    expect(result.errors[0]?.message).toContain('getter broke');
  });

  it('reports unserializable or throwing definitions without aborting the other aspects', async () => {
    await writePlugin('valid.js', pluginSource('valid-check'));
    await writePlugin(
      'hostile.js',
      `const valid = require('./valid.js');
module.exports = {
  aspects: [
    { id: 1n, name: 'x', category: 'quality', create: () => ({}) },
    { id: 'big-category', name: 'x', category: 2n, create: () => ({}) },
    { id: 'throwing-name', get name() { throw new Error('name getter broke'); } },
    ...valid.aspects,
  ],
};`,
    );

    const result = loadPluginAspects(projectRoot, ['./hostile.js']);

    expect(result.aspects.map((aspect) => aspect.id)).toEqual(['valid-check']);
    expect(result.errors.map((error) => error.message)).toEqual([
      expect.stringContaining('a value of type bigint must be a kebab-case string'),
      expect.stringContaining('unknown category a value of type bigint'),
      expect.stringContaining('name getter broke'),
    ]);
    expect(result.errors[2]?.aspectId).toBe('throwing-name');
  });

  it('picks up edits to a plugin on the next load in the same process', async () => {
    await writePlugin('helper.js', "module.exports = { id: 'first-version' };");
    await writePlugin(
      'reloading.js',
      `const { id } = require('./helper.js');
${pluginSource('placeholder').replaceAll("'placeholder'", 'id')}`,
    );

    const first = loadPluginAspects(projectRoot, ['./reloading.js']);
    await writePlugin('helper.js', "module.exports = { id: 'second-version' };");
    const second = loadPluginAspects(projectRoot, ['./reloading.js']);

    expect(first.aspects.map((aspect) => aspect.id)).toEqual(['first-version']);
    expect(second.aspects.map((aspect) => aspect.id)).toEqual(['second-version']);
  });

  describe('failure isolation of loaded aspects', () => {
    const loadSingle = async (
      createBody: string,
    ): Promise<ReturnType<typeof loadPluginAspects>['aspects'][number]> => {
      await writePlugin(
        'isolated.js',
        `module.exports = { aspects: [{ id: 'isolated', name: 'Isolated', category: 'quality',
          relevance: () => { throw new Error('relevance broke'); },
          create: () => { ${createBody} } }] };`,
      );
      const result = loadPluginAspects(projectRoot, ['./isolated.js']);
      const aspect = result.aspects[0];
      if (aspect === undefined) {
        throw new Error('expected the plugin aspect to load');
      }
      return aspect;
    };

    it('turns a throwing create() into an aspect that fails when run', async () => {
      const aspect = await loadSingle("throw new Error('create broke');");

      const instance = aspect.create();

      expect(instance.id).toBe('isolated');
      await expect(instance.run(stubContext)).rejects.toThrow('create broke');
    });

    it('rejects an aspect whose id differs from its definition', async () => {
      const aspect = await loadSingle("return { id: 'other', name: 'x', run: async () => ({}) };");

      await expect(aspect.create().run(stubContext)).rejects.toThrow('returned an aspect with id');
    });

    it('rejects create() results without a run method', async () => {
      const aspect = await loadSingle('return {};');

      await expect(aspect.create().run(stubContext)).rejects.toThrow('run() method');
    });

    it('rejects malformed run results', async () => {
      const aspect = await loadSingle(
        "return { id: 'isolated', name: 'Isolated', run: async () => ({ score: 'high' }) };",
      );

      await expect(aspect.create().run(stubContext)).rejects.toThrow('invalid result');
    });

    it('rejects results with malformed issues', async () => {
      const aspect = await loadSingle(
        "return { id: 'isolated', name: 'Isolated', run: async () => ({ score: 100, summary: 's', issues: [null, { severity: 'fatal', message: 'x' }] }) };",
      );

      await expect(aspect.create().run(stubContext)).rejects.toThrow('invalid result');
    });

    it('rejects issues whose optional fields have the wrong type', async () => {
      const aspect = await loadSingle(
        "return { id: 'isolated', name: 'Isolated', run: async () => ({ score: 100, summary: 's', issues: [{ severity: 'high', message: 'x', filePath: null }] }) };",
      );

      await expect(aspect.create().run(stubContext)).rejects.toThrow('invalid result');
    });

    it('turns throwing getters on the created instance into an aspect that fails when run', async () => {
      const aspect = await loadSingle(
        "return { id: 'isolated', get run() { throw new Error('run getter broke'); } };",
      );

      const instance = aspect.create();

      expect(instance.id).toBe('isolated');
      await expect(instance.run(stubContext)).rejects.toThrow('run getter broke');
    });

    it('never lets the result cache reuse a plugin result', async () => {
      const aspect = await loadSingle(
        "return { id: 'isolated', name: 'Isolated', isResultCacheable: true, run: async () => ({ score: 1, summary: 's', issues: [] }) };",
      );

      expect(aspect.create().isResultCacheable).toBe(false);
    });

    it('normalizes a valid result: id, name, details and a clamped score', async () => {
      const aspect = await loadSingle(
        "return { id: 'isolated', name: 'Isolated', run: async () => ({ aspectId: 'spoofed', score: 140, summary: 's', issues: [] }) };",
      );

      const result = await aspect.create().run(stubContext);

      expect(result).toEqual({
        aspectId: 'isolated' as AspectId,
        aspectName: 'Isolated',
        score: 100,
        summary: 's',
        details: '',
        issues: [],
      });
    });

    it('treats a throwing relevance check as relevant', async () => {
      const aspect = await loadSingle('return {};');

      expect(aspect.relevance?.({} as Parameters<NonNullable<typeof aspect.relevance>>[0])).toBe(
        true,
      );
    });
  });
});

describe('plugins in runAudit', () => {
  let projectPath: string;

  beforeEach(async () => {
    projectPath = await mkdtemp(path.join(os.tmpdir(), 'plugin-audit-'));
    await writeFile(path.join(projectPath, 'package.json'), JSON.stringify({ name: 'host' }));
    await writeFile(path.join(projectPath, 'index.js'), "const moment = require('moment');\n");
    await mkdir(path.join(projectPath, 'plugins'));
    await writeFile(path.join(projectPath, 'plugins/local.js'), pluginSource('local-check'));
  });

  afterEach(async () => {
    await rm(projectPath, { recursive: true, force: true });
  });

  it('runs plugin aspects alongside built-ins and reports broken plugins', async () => {
    await writeFile(
      path.join(projectPath, '.techauditrc.json'),
      JSON.stringify({ plugins: ['./plugins/local.js', examplePluginPath, './missing.js'] }),
    );

    const result = await runAudit({
      projectPath,
      aspectIds: ['todo-comments', 'local-check', 'org-banned-imports'],
    });

    expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual([
      'todo-comments',
      'local-check',
      'org-banned-imports',
      'plugin:./missing.js',
    ]);
    const bannedImports = result.aspects.find((aspect) => aspect.aspectId === 'org-banned-imports');
    expect(bannedImports?.issues).toEqual([
      expect.objectContaining({ message: 'Banned import "moment"', filePath: 'index.js', line: 1 }),
    ]);
    const failure = result.aspects.find((aspect) => aspect.aspectId === 'plugin:./missing.js');
    expect(failure?.issues[0]?.isExecutionFailure).toBe(true);
  });

  it('includes plugin aspects in the default selection', async () => {
    await writeFile(
      path.join(projectPath, '.techauditrc.json'),
      JSON.stringify({ plugins: ['./plugins/local.js'] }),
    );

    const result = await runAudit({
      projectPath,
      config: { aspects: { enabled: ['todo-comments', 'local-check'] } },
    });

    expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual([
      'todo-comments',
      'local-check',
    ]);
  });

  it('isolates an aspect that throws at run time', async () => {
    await writeFile(
      path.join(projectPath, 'plugins/throwing.js'),
      `module.exports = { aspects: [{ id: 'throwing-check', name: 'Throwing', category: 'quality',
        create: () => ({ id: 'throwing-check', name: 'Throwing', run: async () => { throw new Error('run broke'); } }) }] };`,
    );
    await writeFile(
      path.join(projectPath, '.techauditrc.json'),
      JSON.stringify({ plugins: ['./plugins/throwing.js'] }),
    );

    const result = await runAudit({ projectPath, aspectIds: ['todo-comments', 'throwing-check'] });

    const throwing = result.failedAspects?.find((aspect) => aspect.aspectId === 'throwing-check');
    expect(throwing?.reason).toContain('run broke');
    expect(throwing?.isTimeout).toBe(false);
    expect(result.aspects.find((aspect) => aspect.aspectId === 'throwing-check')).toBeUndefined();
    expect(result.aspects.find((aspect) => aspect.aspectId === 'todo-comments')).toBeDefined();
  });

  it('names plugin load errors when a requested plugin aspect is unknown', async () => {
    await writeFile(
      path.join(projectPath, '.techauditrc.json'),
      JSON.stringify({ plugins: ['./missing.js'] }),
    );

    await expect(runAudit({ projectPath, aspectIds: ['missing-check'] })).rejects.toThrow(
      'Plugin load errors: ./missing.js',
    );
  });
});
