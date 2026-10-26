import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import {
  type InitAnswers,
  applyInit,
  defaultFailUnder,
  detectCiPlatform,
  generateCiConfig,
  resolveDefaultAnswers,
  runInit,
  suggestAuditProfile,
} from './init';
import { type ProjectProfile } from '../core/ProjectProfileDetector';

const bareProfile: ProjectProfile = {
  hasReact: false,
  hasVue: false,
  hasAngular: false,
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

type YamlRecord = Readonly<Record<string, unknown>>;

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
    const file = generateCiConfig('github', 70);
    const workflow = parseYaml(file?.content ?? '');

    expect(file?.path).toBe('.github/workflows/tech-audit.yml');
    expect(Object.keys(at(workflow, 'on') as YamlRecord)).toEqual(['pull_request']);
    const steps = at(workflow, 'jobs', 'audit', 'steps') as ReadonlyArray<YamlRecord>;
    const auditStep = steps.find((step) => String(step['uses']).startsWith('ThijsTyZ/'));
    expect(auditStep).toMatchObject({
      uses: 'ThijsTyZ/tech-audit-tool@main',
      with: {
        // eslint-disable-next-line no-template-curly-in-string -- GitHub Actions expression, not a JS template
        'pr-url': '${{ github.event.pull_request.html_url }}',
        'fail-under': '70',
      },
    });
    expect(at(workflow, 'jobs', 'audit', 'permissions')).toMatchObject({ statuses: 'write' });
  });

  it('generates a GitLab job that runs on merge requests', () => {
    const file = generateCiConfig('gitlab', 55);
    const pipeline = parseYaml(file?.content ?? '');

    expect(file?.path).toBe('.gitlab-ci.yml');
    expect(at(pipeline, 'tech-audit', 'rules', 0, 'if')).toContain('merge_request_event');
    expect(at(pipeline, 'tech-audit', 'script')).toEqual(['npx tech-audit --ci --fail-under 55 .']);
    // No usable Docker on a plain GitLab runner: the Docker-based aspects are disabled.
    const disabled = String(at(pipeline, 'tech-audit', 'variables', 'DISABLED_ASPECTS')).split(',');
    expect(disabled).toEqual(expect.arrayContaining(['strict-eslint', 'sonarjs']));
    expect(disabled).not.toContain('typescript');
  });

  it('generates a Bitbucket pipeline for every pull request', () => {
    const file = generateCiConfig('bitbucket', 40);
    const pipeline = parseYaml(file?.content ?? '');

    expect(file?.path).toBe('bitbucket-pipelines.yml');
    const step = at(pipeline, 'pipelines', 'pull-requests', '**', 0, 'step');
    expect(at(step, 'script')).toEqual(['npx tech-audit --ci --fail-under 40 .']);
    expect(at(step, 'services')).toEqual(['docker']);
  });

  it('generates an Azure pipeline triggered by pull requests only', () => {
    const file = generateCiConfig('azure', 80);
    const pipeline = parseYaml(file?.content ?? '');

    expect(file?.path).toBe('azure-pipelines.yml');
    expect(at(pipeline, 'trigger')).toBe('none');
    expect(at(pipeline, 'pr', 'branches', 'include')).toEqual(['*']);
    const steps = at(pipeline, 'steps') as ReadonlyArray<YamlRecord>;
    expect(steps.map((step) => step['script'] ?? step['task'])).toEqual([
      'NodeTool@0',
      'npx tech-audit --ci --fail-under 80 .',
    ]);
    // Azure Repos needs a build validation policy; init reports it as a next step.
    expect(file?.setupNote).toContain('build validation branch policy');
  });

  it('generates nothing for none', () => {
    expect(generateCiConfig('none', 50)).toBeUndefined();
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

  it('runs non-interactively with --yes using the detected setup', async () => {
    await mkdir(path.join(projectRoot, '.git', 'hooks'), { recursive: true });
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
