import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import {
  type CiJob,
  type InitAnswers,
  applyInit,
  defaultFailUnder,
  detectCiPlatform,
  generateCiConfig,
  resolveDefaultAnswers,
  resolveInstallCommand,
  runInit,
  shellQuote,
  suggestAuditProfile,
} from './init';
import { type ProjectProfile } from '../core/ProjectProfileDetector';
import { toolVersion } from '../version';

const bareProfile: ProjectProfile = {
  hasReact: false,
  hasVue: false,
  hasAngular: false,
  hasSvelte: false,
  hasNextJs: false,
  hasNuxt: false,
  hasTypeScript: false,
  hasUi: false,
  hasServer: false,
  hasDocker: false,
  hasLodash: false,
  hasTestingSetup: false,
  hasCiPipeline: false,
  hasEslint: false,
  hasPrettier: false,
  hasAiSdk: false,
};

const execFileAsync = promisify(execFile);

type YamlRecord = Readonly<Record<string, unknown>>;

function ciJob(failUnder: number, overrides: Partial<CiJob> = {}): CiJob {
  return { failUnder, projectPath: '.', installCommand: 'npm ci', ...overrides };
}

function parseYaml(content: string): YamlRecord {
  return parse(content) as YamlRecord;
}

function at(value: unknown, ...keys: ReadonlyArray<string | number>): unknown {
  let current = value;
  for (const key of keys) {
    current = (current as Readonly<Record<string | number, unknown>> | undefined)?.[key];
  }
  return current;
}

describe('suggestAuditProfile', () => {
  it.each([
    [{}, 'prototype'],
    [{ hasTestingSetup: true }, 'startup'],
    [{ hasCiPipeline: true }, 'startup'],
    [{ hasTestingSetup: true, hasCiPipeline: true }, 'startup'],
    [{ hasTestingSetup: true, hasCiPipeline: true, hasTypeScript: true }, 'production'],
  ])('maps %o to %s', (overrides, expected) => {
    expect(suggestAuditProfile({ ...bareProfile, ...overrides })).toBe(expected);
  });
});

describe('defaultFailUnder', () => {
  it("uses the profile's overall threshold", () => {
    expect(defaultFailUnder('prototype')).toBe(30);
    expect(defaultFailUnder('enterprise')).toBe(75);
  });
});

describe('generateCiConfig', () => {
  it('generates a GitHub workflow that runs the action with the score gate', () => {
    const file = generateCiConfig('github', ciJob(70));
    const workflow = parseYaml(file?.content ?? '');

    expect(file?.path).toBe('.github/workflows/tech-audit.yml');
    expect(Object.keys(at(workflow, 'on') as YamlRecord)).toEqual(['pull_request']);
    const steps = at(workflow, 'jobs', 'audit', 'steps') as ReadonlyArray<YamlRecord>;
    const auditStep = steps.find((step) => String(step['uses']).startsWith('ThijsTyZ/'));
    expect(auditStep).toMatchObject({
      uses: `ThijsTyZ/tech-audit-tool@v${toolVersion}`,
      with: {
        // eslint-disable-next-line no-template-curly-in-string -- GitHub Actions expression, not a JS template
        'pr-url': '${{ github.event.pull_request.html_url }}',
        'fail-under': '70',
      },
    });
    expect(at(workflow, 'jobs', 'audit', 'permissions')).toMatchObject({ statuses: 'write' });
  });

  it('generates a GitLab job that runs on merge requests', () => {
    const file = generateCiConfig('gitlab', ciJob(55));
    const pipeline = parseYaml(file?.content ?? '');

    expect(file?.path).toBe('.gitlab-ci.yml');
    expect(at(pipeline, 'tech-audit', 'rules', 0, 'if')).toContain('merge_request_event');
    expect(at(pipeline, 'tech-audit', 'script')).toEqual([
      'npm ci',
      'npx tech-audit --ci --fail-under 55 .',
    ]);
    // No usable Docker on a plain GitLab runner: the Docker-based aspects are disabled.
    const disabled = String(at(pipeline, 'tech-audit', 'variables', 'DISABLED_ASPECTS')).split(',');
    expect(disabled).toEqual(expect.arrayContaining(['strict-eslint', 'sonarjs']));
    expect(disabled).not.toContain('typescript');
  });

  it('generates a Bitbucket pipeline for every pull request', () => {
    const file = generateCiConfig('bitbucket', ciJob(40));
    const pipeline = parseYaml(file?.content ?? '');

    expect(file?.path).toBe('bitbucket-pipelines.yml');
    const step = at(pipeline, 'pipelines', 'pull-requests', '**', 0, 'step');
    expect(at(step, 'script')).toEqual(['npm ci', 'npx tech-audit --ci --fail-under 40 .']);
    expect(at(step, 'services')).toEqual(['docker']);
  });

  it('generates an Azure pipeline triggered by pull requests only', () => {
    const file = generateCiConfig('azure', ciJob(80));
    const pipeline = parseYaml(file?.content ?? '');

    expect(file?.path).toBe('azure-pipelines.yml');
    expect(at(pipeline, 'trigger')).toBe('none');
    expect(at(pipeline, 'pr', 'branches', 'include')).toEqual(['*']);
    const steps = at(pipeline, 'steps') as ReadonlyArray<YamlRecord>;
    expect(steps.map((step) => step['script'] ?? step['task'])).toEqual([
      'NodeTool@0',
      'npm ci',
      'npx tech-audit --ci --fail-under 80 .',
    ]);
    // Azure Repos needs a build validation policy; init reports it as a next step.
    expect(file?.setupNote).toContain('build validation branch policy');
  });

  it('audits a nested project by its path from the repository root', () => {
    const file = generateCiConfig(
      'gitlab',
      ciJob(60, { projectPath: 'packages/web', installCommand: '(cd packages/web && npm ci)' }),
    );
    const pipeline = parseYaml(file?.content ?? '');

    expect(at(pipeline, 'tech-audit', 'script')).toEqual([
      '(cd packages/web && npm ci)',
      'npx tech-audit --ci --fail-under 60 packages/web',
    ]);
  });

  it.each(['gitlab', 'bitbucket', 'azure'] as const)(
    'keeps a project path with spaces and quotes one shell word on %s',
    async (platform) => {
      const file = generateCiConfig(
        platform,
        ciJob(60, {
          projectPath: "packages/web app's",
          installCommand: await resolveInstallCommand(
            path.join(os.tmpdir(), 'no-such-repo', "packages/web app's"),
            path.join(os.tmpdir(), 'no-such-repo'),
          ),
        }),
      );
      const content = file?.content ?? '';

      // Parses as YAML and keeps each command intact.
      parseYaml(content);
      expect(content).toContain(
        JSON.stringify(String.raw`npx tech-audit --ci --fail-under 60 'packages/web app'\''s'`),
      );
      expect(content).toContain(
        JSON.stringify(String.raw`(cd 'packages/web app'\''s' && npm install)`),
      );
    },
  );

  it('generates nothing for none', () => {
    expect(generateCiConfig('none', ciJob(50))).toBeUndefined();
  });
});

describe('shellQuote', () => {
  it('leaves safe words alone and single-quotes the rest', () => {
    expect(shellQuote('packages/web-app_1.0')).toBe('packages/web-app_1.0');
    expect(shellQuote('web app')).toBe("'web app'");
    expect(shellQuote("it's")).toBe(String.raw`'it'\''s'`);
  });
});

describe('resolveDefaultAnswers', () => {
  const detected = { profile: 'startup', ciPlatform: 'gitlab' } as const;

  it('falls back to the detected profile, its threshold and the git state', () => {
    expect(resolveDefaultAnswers({}, detected, true)).toEqual({
      profile: 'startup',
      failUnder: 50,
      ciPlatform: 'gitlab',
      shouldInstallHook: true,
    });
    expect(resolveDefaultAnswers({}, detected, false).shouldInstallHook).toBe(false);
  });

  it('lets explicit flags win, deriving the gate from the chosen profile', () => {
    expect(
      resolveDefaultAnswers(
        { profile: 'enterprise', ciPlatform: 'none', hook: false },
        detected,
        true,
      ),
    ).toEqual({
      profile: 'enterprise',
      failUnder: 75,
      ciPlatform: 'none',
      shouldInstallHook: false,
    });
    expect(resolveDefaultAnswers({ failUnder: '42' }, detected, true).failUnder).toBe(42);
  });

  it("gates on a kept config's threshold unless --fail-under is given", () => {
    const kept = { ...detected, failUnder: 75 };

    expect(resolveDefaultAnswers({}, kept, true).failUnder).toBe(75);
    expect(resolveDefaultAnswers({ profile: 'prototype' }, kept, true).failUnder).toBe(75);
    expect(resolveDefaultAnswers({ failUnder: '42' }, kept, true).failUnder).toBe(42);
  });

  it.each([
    [{ profile: 'huge' }, /Unknown profile "huge"/],
    [{ ciPlatform: 'jenkins' }, /Unknown CI platform "jenkins"/],
    [{ failUnder: '101' }, /--fail-under must be an integer between 0 and 100/],
    [{ failUnder: 'abc' }, /--fail-under must be an integer/],
  ])('rejects invalid flags %o', (options, message) => {
    expect(() => resolveDefaultAnswers(options, detected, true)).toThrow(message);
  });
});

describe('applying init to a project', () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(path.join(os.tmpdir(), 'tech-audit-init-'));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(projectRoot, { recursive: true, force: true });
  });

  const answers: InitAnswers = {
    profile: 'production',
    failUnder: 65,
    ciPlatform: 'github',
    shouldInstallHook: false,
  };

  it('writes a config ConfigLoader accepts plus the CI workflow', async () => {
    const result = await applyInit(projectRoot, answers);

    expect(result.files).toEqual([
      { path: '.techauditrc.json', outcome: 'written' },
      { path: '.github/workflows/tech-audit.yml', outcome: 'written' },
    ]);
    expect(JSON.parse(await readFile(path.join(projectRoot, '.techauditrc.json'), 'utf8'))).toEqual(
      { profile: 'production' },
    );
    // Loaded back through ConfigLoader, the profile's thresholds are merged in.
    expect(result.config).toMatchObject({ profile: 'production', thresholds: { overall: 65 } });
  });

  it('keeps existing files unless forced', async () => {
    await writeFile(path.join(projectRoot, '.techauditrc.json'), '{ "profile": "startup" }\n');

    const kept = await applyInit(projectRoot, { ...answers, ciPlatform: 'none' });
    expect(kept.files).toEqual([{ path: '.techauditrc.json', outcome: 'skipped-existing' }]);
    expect(kept.config.profile).toBe('startup');

    const forced = await applyInit(projectRoot, { ...answers, ciPlatform: 'none' }, true);
    expect(forced.files).toEqual([{ path: '.techauditrc.json', outcome: 'written' }]);
    expect(forced.config.profile).toBe('production');
  });

  it('accepts a kept config without a profile', async () => {
    await writeFile(
      path.join(projectRoot, '.techauditrc.json'),
      '{ "thresholds": { "overall": 70 } }\n',
    );

    const kept = await applyInit(projectRoot, { ...answers, ciPlatform: 'none' });

    expect(kept.files).toEqual([{ path: '.techauditrc.json', outcome: 'skipped-existing' }]);
    expect(kept.config).toMatchObject({ thresholds: { overall: 70 } });
    expect(kept.config.profile).toBeUndefined();
  });

  it('fails when the existing config cannot be loaded back', async () => {
    await writeFile(path.join(projectRoot, '.techauditrc.json'), '{ not json');
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(applyInit(projectRoot, { ...answers, ciPlatform: 'none' })).rejects.toThrow(
      /could not be loaded back/,
    );
  });

  it('installs the pre-commit hook into the git hooks directory', async () => {
    await mkdir(path.join(projectRoot, '.git', 'hooks'), { recursive: true });

    const result = await applyInit(projectRoot, { ...answers, shouldInstallHook: true });

    expect(result.isHookInstalled).toBe(true);
    expect(await readFile(path.join(projectRoot, '.git', 'hooks', 'pre-commit'), 'utf8')).toContain(
      'npx tech-audit-precommit',
    );
  });

  it("gates CI on a kept config's effective threshold", async () => {
    await writeFile(path.join(projectRoot, '.techauditrc.json'), '{ "profile": "enterprise" }\n');
    await writeFile(
      path.join(projectRoot, 'package.json'),
      JSON.stringify({ devDependencies: { vitest: '^4.0.0' } }),
    );

    const result = await runInit(projectRoot, { yes: true, ciPlatform: 'gitlab', hook: false });

    expect(result.config.profile).toBe('enterprise');
    const pipeline = parseYaml(await readFile(path.join(projectRoot, '.gitlab-ci.yml'), 'utf8'));
    expect(at(pipeline, 'tech-audit', 'script', 1)).toBe('npx tech-audit --ci --fail-under 75 .');
  });

  it('runs non-interactively with --yes using the detected setup', async () => {
    await execFileAsync('git', ['init', '--quiet'], { cwd: projectRoot });
    await writeFile(path.join(projectRoot, 'bitbucket-pipelines.yml'), 'pipelines: {}\n');
    await writeFile(
      path.join(projectRoot, 'package.json'),
      JSON.stringify({ devDependencies: { vitest: '^4.0.0' } }),
    );

    const result = await runInit(projectRoot, { yes: true });

    expect(result.config.profile).toBe('startup');
    // The existing Bitbucket pipeline is detected but never overwritten.
    expect(result.files).toEqual([
      { path: '.techauditrc.json', outcome: 'written' },
      { path: 'bitbucket-pipelines.yml', outcome: 'skipped-existing' },
    ]);
    expect(result.isHookInstalled).toBe(true);
  });
});

describe('resolveInstallCommand', () => {
  let repositoryRoot: string;
  let projectRoot: string;

  beforeEach(async () => {
    repositoryRoot = await mkdtemp(path.join(os.tmpdir(), 'tech-audit-init-install-'));
    projectRoot = path.join(repositoryRoot, 'packages', 'web');
    await mkdir(projectRoot, { recursive: true });
  });

  afterEach(async () => {
    await rm(repositoryRoot, { recursive: true, force: true });
  });

  it.each([
    ['package-lock.json', 'npm ci'],
    ['yarn.lock', 'corepack enable && yarn install --frozen-lockfile'],
    ['pnpm-lock.yaml', 'corepack enable && pnpm install --frozen-lockfile'],
  ])('uses the package manager of %s', async (lockfile, command) => {
    await writeFile(path.join(repositoryRoot, lockfile), '');

    expect(await resolveInstallCommand(repositoryRoot, repositoryRoot)).toBe(command);
  });

  it('installs in the workspace root when only the repository has a lockfile', async () => {
    await writeFile(path.join(repositoryRoot, 'pnpm-lock.yaml'), '');

    expect(await resolveInstallCommand(projectRoot, repositoryRoot)).toBe(
      'corepack enable && pnpm install --frozen-lockfile',
    );
  });

  it('installs in the nested project when it has its own lockfile or none at all', async () => {
    expect(await resolveInstallCommand(projectRoot, repositoryRoot)).toBe(
      '(cd packages/web && npm install)',
    );
    await writeFile(path.join(projectRoot, 'package-lock.json'), '{}');
    expect(await resolveInstallCommand(projectRoot, repositoryRoot)).toBe(
      '(cd packages/web && npm ci)',
    );
  });
});

describe('init in a nested project', () => {
  let repositoryRoot: string;
  let projectRoot: string;

  beforeEach(async () => {
    repositoryRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), 'tech-audit-init-repo-')));
    projectRoot = path.join(repositoryRoot, 'packages', 'web');
    await mkdir(projectRoot, { recursive: true });
    await execFileAsync('git', ['init', '--quiet'], { cwd: repositoryRoot });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(repositoryRoot, { recursive: true, force: true });
  });

  const nestedAnswers: InitAnswers = {
    profile: 'startup',
    failUnder: 50,
    ciPlatform: 'gitlab',
    shouldInstallHook: false,
  };

  it('writes the CI file to the repository root, auditing the project path', async () => {
    const result = await applyInit(projectRoot, nestedAnswers);

    expect(result.files).toEqual([
      { path: '.techauditrc.json', outcome: 'written' },
      { path: '../../.gitlab-ci.yml', outcome: 'written' },
    ]);
    const pipeline = parseYaml(await readFile(path.join(repositoryRoot, '.gitlab-ci.yml'), 'utf8'));
    expect(at(pipeline, 'tech-audit', 'script', 1)).toBe(
      'npx tech-audit --ci --fail-under 50 packages/web',
    );
  });

  it('does not generate a GitHub workflow below the repository root', async () => {
    const result = await applyInit(projectRoot, { ...nestedAnswers, ciPlatform: 'github' });

    expect(result.files[1]).toMatchObject({
      path: '../../.github/workflows/tech-audit.yml',
      outcome: 'skipped-nested-project',
    });
    expect(result.files[1]?.setupNote).toContain('from the repository root');
  });
});

describe('detectCiPlatform', () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(path.join(os.tmpdir(), 'tech-audit-init-ci-'));
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('defaults to GitHub when no CI is configured', async () => {
    expect(await detectCiPlatform(projectRoot)).toBe('github');
  });

  it.each([
    ['.gitlab-ci.yml', 'gitlab'],
    ['bitbucket-pipelines.yml', 'bitbucket'],
    ['azure-pipelines.yml', 'azure'],
  ])('detects %s as %s', async (fileName, platform) => {
    await writeFile(path.join(projectRoot, fileName), '');

    expect(await detectCiPlatform(projectRoot)).toBe(platform);
  });
});
