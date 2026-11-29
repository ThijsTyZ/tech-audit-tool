import { describe, expect, it, vi } from 'vitest';

import { buildAiProjectContext, withSharedAiContext } from './aiProjectContext';
import { type AiService } from '../services/AiService';
import { type AuditContext } from '../types';

function makeContext(
  files: ReadonlyArray<string>,
  contents: Readonly<Record<string, string>>,
): AuditContext {
  return {
    projectRoot: '/project',
    files,
    readFile: vi.fn(async (path: string) => {
      const content = contents[path];
      if (content === undefined) throw new Error(`not found: ${path}`);
      return content;
    }),
  } as unknown as AuditContext;
}

function makeService(overrides: Partial<AiService> = {}): AiService {
  return {
    generate: vi.fn().mockResolvedValue('plain'),
    generateWithUsage: vi.fn().mockResolvedValue({ text: 'answer' }),
    describeConfiguration: () => 'anthropic:model:medium',
    setModel: vi.fn(),
    setEffort: vi.fn(),
    getAvailableModels: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

describe('buildAiProjectContext', () => {
  const manifest = JSON.stringify({
    name: 'shop',
    description: 'An online shop',
    scripts: { test: 'vitest', build: 'tsc' },
    dependencies: { react: '^19.0.0', axios: '^1.7.0' },
    devDependencies: { vitest: '^4.0.0' },
  });

  it('describes the project in a fixed order, wrapped as untrusted data', async () => {
    const context = makeContext(
      ['/project/src/b.ts', '/project/src/a.tsx', 'README.md', 'package.json'],
      {
        'package.json': manifest,
        'README.md': '# Shop\n\nSells things.',
      },
    );

    const projectContext = await buildAiProjectContext(context);

    expect(projectContext).toContain('<untrusted_data label="project overview">');
    expect(projectContext).toContain('Name: shop\nDescription: An online shop');
    expect(projectContext).toContain('Files: 4 (.json 1, .md 1, .ts 1, .tsx 1)');
    expect(projectContext).toContain('Top-level directories (file counts): (root) (2), src (2)');
    expect(projectContext).toContain('Scripts: build, test');
    expect(projectContext).toContain('Dependencies: axios@^1.7.0, react@^19.0.0');
    expect(projectContext).toContain('Dev dependencies: vitest@^4.0.0');
    expect(projectContext).toContain('<untrusted_data label="README excerpt">\n# Shop');
  });

  it('gives the same bytes whatever order the files are listed in', async () => {
    const contents = { 'package.json': manifest };
    const first = await buildAiProjectContext(
      makeContext(['a.ts', 'lib/b.js', 'package.json'], contents),
    );
    const second = await buildAiProjectContext(
      makeContext(['package.json', 'lib/b.js', 'a.ts'], contents),
    );

    expect(second).toBe(first);
  });

  it('still describes the files without a package.json or README', async () => {
    const projectContext = await buildAiProjectContext(makeContext(['main.go'], {}));

    expect(projectContext).toContain('Files: 1 (.go 1)');
    expect(projectContext).not.toContain('README excerpt');
    expect(projectContext).not.toContain('Name:');
  });

  it('leaves out a package.json that is not in the scanned file set', async () => {
    const projectContext = await buildAiProjectContext(
      makeContext(['src/index.ts'], { 'package.json': manifest }),
    );

    expect(projectContext).not.toContain('Name: shop');
    expect(projectContext).not.toContain('Dependencies:');
  });
});

describe('withSharedAiContext', () => {
  it('adds the shared context to every call and builds it once', async () => {
    const inner = makeService();
    const build = vi.fn().mockResolvedValue('overview');
    const service = withSharedAiContext(inner, build);

    await service.generate('first', 'system');
    await service.generateWithUsage?.('second', 'system', { outputTokenFactor: 2 });

    expect(build).toHaveBeenCalledTimes(1);
    expect(inner.generateWithUsage).toHaveBeenNthCalledWith(1, 'first', 'system', {
      sharedContext: 'overview',
    });
    expect(inner.generateWithUsage).toHaveBeenNthCalledWith(2, 'second', 'system', {
      outputTokenFactor: 2,
      sharedContext: 'overview',
    });
  });

  it('does not build the context before the first call', () => {
    const build = vi.fn().mockResolvedValue('overview');

    withSharedAiContext(makeService(), build);

    expect(build).not.toHaveBeenCalled();
  });

  it('keeps the result-cache key of the wrapped service', () => {
    const build = vi.fn().mockResolvedValue('overview');

    expect(withSharedAiContext(makeService(), build).describeConfiguration?.()).toBe(
      'anthropic:model:medium',
    );
  });

  it('returns a service without generateWithUsage as it is', () => {
    const withoutUsage = makeService();
    delete withoutUsage.generateWithUsage;

    expect(withSharedAiContext(withoutUsage, vi.fn())).toBe(withoutUsage);
  });
});
