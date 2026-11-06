import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AspectMetadata } from '../config/aspects';
import { type AspectId, type AuditConfig } from '../types';
import {
  type ProjectInfo,
  assertSomeAspectCanRun,
  detectLernaPackages,
  detectNpmYarnWorkspaces,
  detectNxProjects,
  detectPnpmWorkspaces,
  discoverProjects,
  filterAspectsByConfig,
  getAiService,
  selectAiProvider,
  selectAspectIds,
  selectIssuesOnly,
  selectProjectsToAudit,
  setNonInteractiveMode,
  skipUnavailableDockerAspects,
} from './shared';

vi.mock('../utils/docker', () => ({
  getDockerUnavailableReason: vi.fn(),
}));

function makeAspectId(value: string): AspectId {
  return value as AspectId;
}

describe('filterAspectsByConfig', () => {
  const allAspectIds: ReadonlyArray<AspectId> = [
    makeAspectId('typescript'),
    makeAspectId('eslint'),
    makeAspectId('secrets'),
    makeAspectId('todo-comments'),
    makeAspectId('prettier'),
  ];

  it('returns all aspects when no config.aspects is defined', () => {
    const config: AuditConfig = {};
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual(allAspectIds);
  });

  it('filters to only enabled aspects', () => {
    const config: AuditConfig = {
      aspects: { enabled: ['typescript', 'eslint'] },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual([makeAspectId('typescript'), makeAspectId('eslint')]);
  });

  it('removes disabled aspects', () => {
    const config: AuditConfig = {
      aspects: { disabled: ['todo-comments'] },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual([
      makeAspectId('typescript'),
      makeAspectId('eslint'),
      makeAspectId('secrets'),
      makeAspectId('prettier'),
    ]);
  });

  it('applies both enabled and disabled filters', () => {
    const config: AuditConfig = {
      aspects: {
        enabled: ['typescript', 'eslint', 'secrets'],
        disabled: ['secrets'],
      },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual([makeAspectId('typescript'), makeAspectId('eslint')]);
  });

  it('returns empty array when enabled list has no matching aspects', () => {
    const config: AuditConfig = {
      aspects: { enabled: ['non-existent'] },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual([]);
  });

  it('returns all aspects when enabled list is empty', () => {
    const config: AuditConfig = {
      aspects: { enabled: [] },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual(allAspectIds);
  });

  it('returns all aspects when disabled list is empty', () => {
    const config: AuditConfig = {
      aspects: { disabled: [] },
    };
    const result = filterAspectsByConfig(allAspectIds, config);
    expect(result).toEqual(allAspectIds);
  });
});

describe('monorepo detection', () => {
  let temporaryDirectory: string;

  beforeEach(async () => {
    temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tech-audit-monorepo-'));
  });

  afterEach(async () => {
    await fs.rm(temporaryDirectory, { recursive: true, force: true });
  });

  async function writeJson(filePath: string, data: unknown): Promise<void> {
    const absolutePath = path.join(temporaryDirectory, filePath);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, JSON.stringify(data, null, 2));
  }

  async function writeFile(filePath: string, content: string): Promise<void> {
    const absolutePath = path.join(temporaryDirectory, filePath);
    await fs.mkdir(path.dirname(absolutePath), { recursive: true });
    await fs.writeFile(absolutePath, content);
  }

  describe('detectNpmYarnWorkspaces', () => {
    it('returns undefined when no workspaces field is present', () => {
      const result = detectNpmYarnWorkspaces({ name: 'my-project' });
      expect(result).toBeUndefined();
    });

    it('detects workspaces as array (npm/Yarn)', () => {
      const result = detectNpmYarnWorkspaces({
        name: 'my-monorepo',
        workspaces: ['packages/*', 'apps/*'],
      });
      expect(result).toEqual(['packages/*', 'apps/*']);
    });

    it('detects workspaces as object with packages (Yarn)', () => {
      const result = detectNpmYarnWorkspaces({
        name: 'my-monorepo',
        workspaces: { packages: ['packages/*'] },
      });
      expect(result).toEqual(['packages/*']);
    });

    it('returns undefined when workspaces array is empty', () => {
      const result = detectNpmYarnWorkspaces({
        name: 'my-monorepo',
        workspaces: [],
      });
      expect(result).toBeUndefined();
    });
  });

  describe('detectPnpmWorkspaces', () => {
    it('returns undefined when pnpm-workspace.yaml does not exist', async () => {
      const result = await detectPnpmWorkspaces(temporaryDirectory);
      expect(result).toBeUndefined();
    });

    it('detects pnpm workspace patterns from pnpm-workspace.yaml', async () => {
      await writeFile('pnpm-workspace.yaml', 'packages:\n  - "packages/*"\n  - "apps/*"\n');
      const result = await detectPnpmWorkspaces(temporaryDirectory);
      expect(result).toEqual(['packages/*', 'apps/*']);
    });

    it('returns undefined when pnpm-workspace.yaml has no packages', async () => {
      await writeFile('pnpm-workspace.yaml', 'shamefully-hoist: true\n');
      const result = await detectPnpmWorkspaces(temporaryDirectory);
      expect(result).toBeUndefined();
    });
  });

  describe('detectNxProjects', () => {
    it('returns undefined when nx.json does not exist', async () => {
      const result = await detectNxProjects(temporaryDirectory);
      expect(result).toBeUndefined();
    });

    it('detects Nx projects from workspace.json', async () => {
      await writeJson('nx.json', {});
      await writeJson('workspace.json', {
        projects: {
          'my-app': 'apps/my-app',
          'my-lib': 'libs/my-lib',
        },
      });
      const result = await detectNxProjects(temporaryDirectory);
      expect(result).toEqual(expect.arrayContaining(['apps/my-app', 'libs/my-lib']));
      expect(result).toHaveLength(2);
    });

    it('detects Nx projects by scanning for project.json files', async () => {
      await writeJson('nx.json', {});
      await writeJson('apps/my-app/project.json', { name: 'my-app' });
      await writeJson('libs/my-lib/project.json', { name: 'my-lib' });
      const result = await detectNxProjects(temporaryDirectory);
      expect(result).toEqual(expect.arrayContaining(['apps/my-app', 'libs/my-lib']));
      expect(result).toHaveLength(2);
    });

    it('returns undefined when nx.json exists but no projects are found', async () => {
      await writeJson('nx.json', {});
      const result = await detectNxProjects(temporaryDirectory);
      expect(result).toBeUndefined();
    });
  });

  describe('detectLernaPackages', () => {
    it('returns undefined when lerna.json does not exist', async () => {
      const result = await detectLernaPackages(temporaryDirectory);
      expect(result).toBeUndefined();
    });

    it('detects Lerna packages from lerna.json', async () => {
      await writeJson('lerna.json', {
        packages: ['packages/*'],
      });
      const result = await detectLernaPackages(temporaryDirectory);
      expect(result).toEqual(['packages/*']);
    });

    it('returns undefined when lerna.json has empty packages', async () => {
      await writeJson('lerna.json', { packages: [] });
      const result = await detectLernaPackages(temporaryDirectory);
      expect(result).toBeUndefined();
    });
  });

  describe('discoverProjects', () => {
    it('returns only root project when no monorepo config is found', async () => {
      await writeJson('package.json', { name: 'standalone-project' });
      const result = await discoverProjects(temporaryDirectory);
      expect(result).toHaveLength(1);
      expect(result[0]?.name).toBe('standalone-project');
      expect(result[0]?.isRoot).toBe(true);
    });

    it('discovers npm workspace sub-projects', async () => {
      await writeJson('package.json', {
        name: 'npm-monorepo',
        workspaces: ['packages/*'],
      });
      await writeJson('packages/app-a/package.json', { name: '@mono/app-a' });
      await writeJson('packages/app-b/package.json', { name: '@mono/app-b' });
      const result = await discoverProjects(temporaryDirectory);
      expect(result).toHaveLength(3);
      expect(result[0]?.name).toBe('npm-monorepo');
      expect(result[0]?.isRoot).toBe(true);
      const subNames = result.filter((p) => !p.isRoot).map((p) => p.name);
      expect(subNames).toEqual(expect.arrayContaining(['@mono/app-a', '@mono/app-b']));
    });

    it('discovers pnpm workspace sub-projects', async () => {
      await writeJson('package.json', { name: 'pnpm-monorepo' });
      await writeFile('pnpm-workspace.yaml', 'packages:\n  - "packages/*"\n');
      await writeJson('packages/lib-a/package.json', { name: '@pnpm/lib-a' });
      await writeJson('packages/lib-b/package.json', { name: '@pnpm/lib-b' });
      const result = await discoverProjects(temporaryDirectory);
      expect(result).toHaveLength(3);
      expect(result[0]?.name).toBe('pnpm-monorepo');
      const subNames = result.filter((p) => !p.isRoot).map((p) => p.name);
      expect(subNames).toEqual(expect.arrayContaining(['@pnpm/lib-a', '@pnpm/lib-b']));
    });

    it('discovers Nx sub-projects with workspace.json', async () => {
      await writeJson('package.json', { name: 'nx-monorepo' });
      await writeJson('nx.json', {});
      await writeJson('workspace.json', {
        projects: {
          'my-app': 'apps/my-app',
          'my-lib': 'libs/my-lib',
        },
      });
      await fs.mkdir(path.join(temporaryDirectory, 'apps/my-app'), { recursive: true });
      await writeJson('apps/my-app/package.json', { name: '@nx/my-app' });
      await fs.mkdir(path.join(temporaryDirectory, 'libs/my-lib'), { recursive: true });
      await writeJson('libs/my-lib/package.json', { name: '@nx/my-lib' });
      const result = await discoverProjects(temporaryDirectory);
      expect(result).toHaveLength(3);
      expect(result[0]?.name).toBe('nx-monorepo');
      const subNames = result.filter((p) => !p.isRoot).map((p) => p.name);
      expect(subNames).toEqual(expect.arrayContaining(['@nx/my-app', '@nx/my-lib']));
    });

    it('discovers Nx sub-projects with project.json files', async () => {
      await writeJson('package.json', { name: 'nx-monorepo' });
      await writeJson('nx.json', {});
      await writeJson('apps/my-app/project.json', { name: 'my-app' });
      await writeJson('libs/my-lib/project.json', { name: 'my-lib' });
      const result = await discoverProjects(temporaryDirectory);
      expect(result).toHaveLength(3);
      expect(result[0]?.name).toBe('nx-monorepo');
      const subNames = result.filter((p) => !p.isRoot).map((p) => p.name);
      expect(subNames).toEqual(expect.arrayContaining(['my-app', 'my-lib']));
    });

    it('discovers Lerna sub-projects', async () => {
      await writeJson('package.json', { name: 'lerna-monorepo' });
      await writeJson('lerna.json', { packages: ['packages/*'] });
      await writeJson('packages/core/package.json', { name: '@lerna/core' });
      await writeJson('packages/utils/package.json', { name: '@lerna/utils' });
      const result = await discoverProjects(temporaryDirectory);
      expect(result).toHaveLength(3);
      expect(result[0]?.name).toBe('lerna-monorepo');
      const subNames = result.filter((p) => !p.isRoot).map((p) => p.name);
      expect(subNames).toEqual(expect.arrayContaining(['@lerna/core', '@lerna/utils']));
    });

    it('uses Nx over pnpm when both are present (priority order)', async () => {
      await writeJson('package.json', { name: 'multi-tool-monorepo' });
      await writeJson('nx.json', {});
      await writeJson('workspace.json', {
        projects: { 'nx-app': 'apps/nx-app' },
      });
      await fs.mkdir(path.join(temporaryDirectory, 'apps/nx-app'), { recursive: true });
      await writeJson('apps/nx-app/package.json', { name: '@nx/nx-app' });
      await writeFile('pnpm-workspace.yaml', 'packages:\n  - "packages/*"\n');
      await writeJson('packages/pnpm-lib/package.json', { name: '@pnpm/lib' });
      const result = await discoverProjects(temporaryDirectory);
      const subNames = result.filter((p) => !p.isRoot).map((p) => p.name);
      expect(subNames).toContain('@nx/nx-app');
      expect(subNames).not.toContain('@pnpm/lib');
    });

    it('uses pnpm over npm workspaces when both are present', async () => {
      await writeJson('package.json', {
        name: 'multi-monorepo',
        workspaces: ['npm-packages/*'],
      });
      await writeFile('pnpm-workspace.yaml', 'packages:\n  - "pnpm-packages/*"\n');
      await writeJson('pnpm-packages/lib-a/package.json', { name: '@pnpm/lib-a' });
      await writeJson('npm-packages/lib-b/package.json', { name: '@npm/lib-b' });
      const result = await discoverProjects(temporaryDirectory);
      const subNames = result.filter((p) => !p.isRoot).map((p) => p.name);
      expect(subNames).toContain('@pnpm/lib-a');
      expect(subNames).not.toContain('@npm/lib-b');
    });

    it('handles missing root package.json gracefully', async () => {
      const result = await discoverProjects(temporaryDirectory);
      expect(result).toHaveLength(1);
      expect(result[0]?.name).toBe('unknown-project');
      expect(result[0]?.isRoot).toBe(true);
    });
  });
});

describe('skipUnavailableDockerAspects', () => {
  function makeAspectMetadata(
    overrides: Partial<AspectMetadata> & { id: AspectId },
  ): AspectMetadata {
    return {
      name: overrides.id,
      description: '',
      value: overrides.id,
      category: 'quality',
      create: () => ({ run: vi.fn() }) as unknown as ReturnType<AspectMetadata['create']>,
      ...overrides,
    };
  }

  const dockerAspect = makeAspectMetadata({
    id: 'strict-eslint' as AspectId,
    name: 'Strict ESLint Audit',
    isDockerRequired: true,
  });

  const nonDockerAspect = makeAspectMetadata({
    id: 'typescript' as AspectId,
    name: 'TypeScript Configuration',
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps every aspect when Docker is available', async () => {
    const { getDockerUnavailableReason } = await import('../utils/docker');
    vi.mocked(getDockerUnavailableReason).mockReturnValue(undefined);

    const selection = await skipUnavailableDockerAspects(
      ['strict-eslint' as AspectId, 'typescript' as AspectId],
      [dockerAspect, nonDockerAspect],
    );

    expect(selection).toEqual({
      runnableAspectIds: ['strict-eslint', 'typescript'],
      skippedAspects: [],
    });
  });

  it('skips the Docker aspects with the reason, and warns, when Docker is unavailable', async () => {
    const { getDockerUnavailableReason } = await import('../utils/docker');
    vi.mocked(getDockerUnavailableReason).mockReturnValue('Docker is not installed');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const selection = await skipUnavailableDockerAspects(
      ['strict-eslint' as AspectId, 'typescript' as AspectId],
      [dockerAspect, nonDockerAspect],
    );

    expect(selection).toEqual({
      runnableAspectIds: ['typescript'],
      skippedAspects: [
        {
          aspectId: 'strict-eslint',
          aspectName: 'Strict ESLint Audit',
          reason: 'Docker is not installed',
        },
      ],
    });
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain('Strict ESLint Audit');
  });

  it('does not check Docker when no Docker aspects are selected', async () => {
    const { getDockerUnavailableReason } = await import('../utils/docker');
    vi.mocked(getDockerUnavailableReason).mockClear();

    const selection = await skipUnavailableDockerAspects(
      ['typescript' as AspectId],
      [dockerAspect, nonDockerAspect],
    );

    expect(selection.runnableAspectIds).toEqual(['typescript']);
    expect(getDockerUnavailableReason).not.toHaveBeenCalled();
  });
});

describe('assertSomeAspectCanRun', () => {
  const skipped = {
    aspectId: 'strict-eslint' as AspectId,
    aspectName: 'Strict ESLint Audit',
    reason: 'Docker is not installed',
  };

  it('throws when every selected aspect was skipped', () => {
    expect(() => {
      assertSomeAspectCanRun({ runnableAspectIds: [], skippedAspects: [skipped] });
    }).toThrow('Docker is not installed, and every selected aspect needs Docker');
  });

  it('passes when some aspects can still run, or nothing was skipped', () => {
    expect(() => {
      assertSomeAspectCanRun({
        runnableAspectIds: ['typescript' as AspectId],
        skippedAspects: [skipped],
      });
    }).not.toThrow();
    expect(() => {
      assertSomeAspectCanRun({ runnableAspectIds: [], skippedAspects: [] });
    }).not.toThrow();
  });
});

describe('selectProjectsToAudit', () => {
  const rootProject: ProjectInfo = {
    name: 'my-monorepo',
    path: '/projects/my-monorepo',
    isRoot: true,
  };

  const subProjectA: ProjectInfo = {
    name: '@mono/app-a',
    path: '/projects/my-monorepo/packages/app-a',
    isRoot: false,
    parentName: 'my-monorepo',
  };

  const subProjectB: ProjectInfo = {
    name: '@mono/app-b',
    path: '/projects/my-monorepo/packages/app-b',
    isRoot: false,
    parentName: 'my-monorepo',
  };

  const allProjects: ReadonlyArray<ProjectInfo> = [rootProject, subProjectA, subProjectB];

  afterEach(() => {
    delete process.env['AUDIT_PROJECTS'];
  });

  it('returns immediately when there is only one project', async () => {
    const result = await selectProjectsToAudit([rootProject]);
    expect(result).toEqual([rootProject]);
  });

  it('returns immediately when there are no projects', async () => {
    const result = await selectProjectsToAudit([]);
    expect(result).toEqual([]);
  });

  it('filters projects by AUDIT_PROJECTS env var', async () => {
    process.env['AUDIT_PROJECTS'] = '@mono/app-a';
    const result = await selectProjectsToAudit(allProjects);
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe('@mono/app-a');
  });

  it('filters projects by AUDIT_PROJECTS env var with multiple names', async () => {
    process.env['AUDIT_PROJECTS'] = 'my-monorepo, @mono/app-b';
    const result = await selectProjectsToAudit(allProjects);
    expect(result).toHaveLength(2);
    expect(result.map((p) => p.name)).toEqual(['my-monorepo', '@mono/app-b']);
  });

  it('filters projects by CLI flag', async () => {
    const result = await selectProjectsToAudit(allProjects, '@mono/app-b');
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe('@mono/app-b');
  });

  it('filters projects by CLI flag with multiple names', async () => {
    const result = await selectProjectsToAudit(allProjects, '@mono/app-a, @mono/app-b');
    expect(result).toHaveLength(2);
    expect(result.map((p) => p.name)).toEqual(['@mono/app-a', '@mono/app-b']);
  });

  it('matches project names case-insensitively', async () => {
    const result = await selectProjectsToAudit(allProjects, '@MONO/APP-A');
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe('@mono/app-a');
  });

  it('env var takes precedence over CLI flag', async () => {
    process.env['AUDIT_PROJECTS'] = '@mono/app-a';
    const result = await selectProjectsToAudit(allProjects, '@mono/app-b');
    expect(result).toHaveLength(1);
    expect(result[0]?.name).toBe('@mono/app-a');
  });
});

describe('selectIssuesOnly', () => {
  afterEach(() => {
    setNonInteractiveMode(false);
  });

  it('returns false without prompting for non-markdown/html formats', async () => {
    expect(await selectIssuesOnly('json')).toBe(false);
    expect(await selectIssuesOnly('prompt')).toBe(false);
    expect(await selectIssuesOnly('sarif')).toBe(false);
    expect(await selectIssuesOnly(undefined)).toBe(false);
  });

  it('returns false in non-interactive mode even for supported formats', async () => {
    setNonInteractiveMode(true);
    expect(await selectIssuesOnly('markdown')).toBe(false);
    expect(await selectIssuesOnly('html')).toBe(false);
  });
});

describe('selectAspectIds', () => {
  function makeAspect(id: string): AspectMetadata {
    return {
      id: makeAspectId(id),
      name: id,
      description: id,
      value: id,
      category: 'quality',
      create: () => ({ id: makeAspectId(id), name: id, run: vi.fn() }),
    };
  }

  const aspects: ReadonlyArray<AspectMetadata> = [
    makeAspect('typescript'),
    makeAspect('eslint'),
    makeAspect('secrets'),
  ];

  afterEach(() => {
    delete process.env['ENABLED_ASPECTS'];
    delete process.env['DISABLED_ASPECTS'];
    setNonInteractiveMode(false);
  });

  it('returns all aspects when --all-aspects is set and ENABLED_ASPECTS is unset', async () => {
    const result = await selectAspectIds(aspects, undefined, undefined, true);
    expect(result).toEqual(['typescript', 'eslint', 'secrets']);
  });

  it('ENABLED_ASPECTS takes precedence over --all-aspects', async () => {
    process.env['ENABLED_ASPECTS'] = 'typescript';
    const result = await selectAspectIds(aspects, undefined, undefined, true);
    expect(result).toEqual(['typescript']);
  });

  it('returns all aspects in non-interactive mode without --all-aspects', async () => {
    setNonInteractiveMode(true);
    const result = await selectAspectIds(aspects, undefined, undefined, false);
    expect(result).toEqual(['typescript', 'eslint', 'secrets']);
  });

  it('drops the aspects listed in DISABLED_ASPECTS', async () => {
    process.env['DISABLED_ASPECTS'] = 'eslint, SECRETS';
    expect(await selectAspectIds(aspects, undefined, undefined, true)).toEqual(['typescript']);

    process.env['ENABLED_ASPECTS'] = 'typescript,eslint';
    expect(await selectAspectIds(aspects, undefined, undefined, true)).toEqual(['typescript']);
  });

  it('respects an ENABLED_ASPECTS allowlist whose aspects are all disabled', async () => {
    process.env['DISABLED_ASPECTS'] = 'eslint';
    process.env['ENABLED_ASPECTS'] = 'eslint';

    await expect(selectAspectIds(aspects, undefined, undefined, true)).rejects.toThrow(
      /nothing to audit/,
    );
  });
});

describe('AI provider selection (Ollama)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['ANTHROPIC_API_KEY'];
    delete process.env['OPENAI_API_KEY'];
    delete process.env['XAI_API_KEY'];
    delete process.env['GEMINI_API_KEY'];
    delete process.env['GOOGLE_API_KEY'];
    delete process.env['OPENAI_COMPATIBLE_API_KEY'];
    delete process.env['OPENAI_COMPATIBLE_BASE_URL'];
    delete process.env['AZURE_OPENAI_API_KEY'];
    delete process.env['AZURE_OPENAI_ENDPOINT'];
    delete process.env['AI_PROVIDER'];
    setNonInteractiveMode(false);
  });

  describe('getAiService', () => {
    it('returns an Ollama service when --provider ollama is explicit, even without a key', async () => {
      const { OllamaService } = await import('../services/OllamaService');
      const aiService = getAiService({ provider: 'ollama' });
      expect(aiService).toBeInstanceOf(OllamaService);
    });

    it('prefers an explicit ollama provider over a configured Anthropic key', async () => {
      const { OllamaService } = await import('../services/OllamaService');
      const aiService = getAiService({ provider: 'ollama', anthropicKey: 'test-key' });
      expect(aiService).toBeInstanceOf(OllamaService);
    });

    it('returns a Grok service when --provider grok is explicit and a key is set', async () => {
      const { GrokService } = await import('../services/GrokService');
      const aiService = getAiService({ provider: 'grok', grokKey: 'test-xai-key' });
      expect(aiService).toBeInstanceOf(GrokService);
    });

    it('prefers an explicit grok provider over a configured Anthropic key', async () => {
      const { GrokService } = await import('../services/GrokService');
      const aiService = getAiService({
        provider: 'grok',
        grokKey: 'test-xai-key',
        anthropicKey: 'test-key',
      });
      expect(aiService).toBeInstanceOf(GrokService);
    });

    it('returns an OpenAI-compatible service when provider and endpoint env are set', async () => {
      process.env['OPENAI_COMPATIBLE_API_KEY'] = 'compatible-key';
      process.env['OPENAI_COMPATIBLE_BASE_URL'] = 'https://api.groq.com/openai/v1';
      const { OpenAiCompatibleService } = await import('../services/OpenAiCompatibleService');
      const aiService = getAiService({ provider: 'openai-compatible' });
      expect(aiService).toBeInstanceOf(OpenAiCompatibleService);
    });

    it('returns a Gemini service when provider gemini and key are set', async () => {
      const { GeminiService } = await import('../services/GeminiService');
      const aiService = getAiService({ provider: 'gemini', geminiKey: 'gemini-key' });
      expect(aiService).toBeInstanceOf(GeminiService);
    });

    it('returns an Azure OpenAI service when provider and Azure env are set', async () => {
      process.env['AZURE_OPENAI_API_KEY'] = 'azure-key';
      process.env['AZURE_OPENAI_ENDPOINT'] = 'https://resource.openai.azure.com/openai/v1';
      const { AzureOpenAiService } = await import('../services/AzureOpenAiService');
      const aiService = getAiService({ provider: 'azure-openai' });
      expect(aiService).toBeInstanceOf(AzureOpenAiService);
    });
  });

  describe('selectAiProvider', () => {
    it('uses Ollama directly when explicitly requested (no availability probe needed)', async () => {
      setNonInteractiveMode(true);
      const { OllamaService } = await import('../services/OllamaService');
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      const aiService = await selectAiProvider({ provider: 'ollama' });

      expect(aiService).toBeInstanceOf(OllamaService);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('auto-detects and falls back to a local Ollama server when no cloud key is set', async () => {
      setNonInteractiveMode(true);
      const { OllamaService } = await import('../services/OllamaService');
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }));

      const aiService = await selectAiProvider({});

      expect(aiService).toBeInstanceOf(OllamaService);
    });

    it('returns undefined when no cloud key is set and no local Ollama server is reachable', async () => {
      setNonInteractiveMode(true);
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);

      const aiService = await selectAiProvider({});

      expect(aiService).toBeUndefined();
    });

    it('selects Grok in non-interactive mode when only XAI_API_KEY is set', async () => {
      setNonInteractiveMode(true);
      process.env['XAI_API_KEY'] = 'test-xai-key';
      const { GrokService } = await import('../services/GrokService');

      const aiService = await selectAiProvider({});

      expect(aiService).toBeInstanceOf(GrokService);
    });
  });
});
