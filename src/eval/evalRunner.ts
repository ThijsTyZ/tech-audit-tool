import fastGlob from 'fast-glob';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { type EvalFixture } from './evalCorpus';
import { type FixtureMatchResult, type ReportedIssue, matchFixtureIssues } from './evalScoring';
import { ModelRecorder } from './modelRecorder';
import { type AspectMetadata, getAvailableAspects } from '../config/aspects';
import { withSharedProjectContext } from '../core/aiProjectContext';
import { FileSystemAuditContext } from '../core/AuditContext';
import { loadConfig } from '../core/ConfigLoader';
import { classifyIssue, loadChangedLineRanges } from '../core/DiffAwareness';
import { type AiService } from '../services/AiService';
import { type AspectId, type AuditContext, type AuditIssue } from '../types';

export interface EvalRunOptions {
  readonly aiService?: AiService;
  readonly lineTolerance?: number;
  /** Restricts the run to these aspects; fixtures without any of them are skipped. */
  readonly aspectFilter?: ReadonlySet<string>;
}

export interface FixtureRunResult extends FixtureMatchResult {
  readonly fixture: string;
  /** AI mode: the models that answered each aspect's calls, keyed like `countsByAspect`. */
  readonly modelsByAspect?: ReadonlyMap<AspectId, ReadonlyArray<string>>;
}

const execFileAsync = promisify(execFile);

/** Branch holding a PR-mode scenario's base commit; the head commit sits on a branch off it. */
const pullRequestBaseBranch = 'main';

/** Suffix of the metrics key of an aspect evaluated in a PR-mode scenario, e.g. `secrets@pr`. */
export const pullRequestMetricsSuffix = '@pr';

async function runGit(repositoryRoot: string, gitArguments: ReadonlyArray<string>): Promise<void> {
  await execFileAsync(
    'git',
    [
      '-c',
      'user.name=tech-audit eval',
      '-c',
      'user.email=eval@tech-audit.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      ...gitArguments,
    ],
    { cwd: repositoryRoot },
  );
}

async function removeAllButGit(directory: string): Promise<void> {
  for (const entry of await readdir(directory)) {
    if (entry !== '.git') await rm(path.join(directory, entry), { recursive: true, force: true });
  }
}

/**
 * Turns `projectRoot` into a repository whose `main` branch holds the fixture's base and whose
 * checked-out branch adds the fixture's project on top, as one PR commit.
 */
async function createPullRequestRepository(
  fixture: EvalFixture,
  baseDirectory: string,
  projectRoot: string,
): Promise<void> {
  await cp(baseDirectory, projectRoot, { recursive: true });
  await runGit(projectRoot, ['init', '--quiet', `--initial-branch=${pullRequestBaseBranch}`]);
  await runGit(projectRoot, ['add', '--all']);
  await runGit(projectRoot, ['commit', '--quiet', '--allow-empty', '--message', 'chore: base']);
  await runGit(projectRoot, ['checkout', '--quiet', '-b', 'feature/eval']);
  await removeAllButGit(projectRoot);
  await cp(fixture.projectDirectory, projectRoot, { recursive: true });
  await runGit(projectRoot, ['add', '--all']);
  await runGit(projectRoot, [
    'commit',
    '--quiet',
    '--allow-empty',
    '--message',
    fixture.commitMessage ?? 'feat: change',
  ]);
}

/** Marks each PR-mode finding as on changed or untouched code, as the diff-aware gate sees it. */
async function classifyFindings(
  reported: ReadonlyArray<ReportedIssue>,
  context: AuditContext,
): Promise<ReadonlyArray<ReportedIssue>> {
  const ranges = await loadChangedLineRanges(context);
  return reported.map((finding) => ({
    ...finding,
    classification:
      ranges === undefined
        ? 'pre-existing'
        : classifyIssue(finding.issue, ranges, context.projectRoot, finding.aspect),
  }));
}

function toPullRequestKey(aspect: AspectId): AspectId {
  return `${aspect}${pullRequestMetricsSuffix}` as AspectId;
}

function withPullRequestKeys(result: FixtureMatchResult): FixtureMatchResult {
  const rename = toPullRequestKey;
  return {
    countsByAspect: new Map(
      [...result.countsByAspect].map(([aspect, counts]) => [rename(aspect), counts]),
    ),
    falsePositives: result.falsePositives.map((issue) => ({
      ...issue,
      aspect: rename(issue.aspect),
    })),
    falseNegatives: result.falseNegatives.map((issue) => ({
      ...issue,
      aspect: rename(issue.aspect),
    })),
  };
}

function toRelativePath(filePath: string, projectRoot: string): string {
  const relative = path.isAbsolute(filePath) ? path.relative(projectRoot, filePath) : filePath;
  return relative.replaceAll('\\', '/');
}

function normalizeIssue(issue: AuditIssue, projectRoot: string): AuditIssue {
  return issue.filePath === undefined
    ? issue
    : { ...issue, filePath: toRelativePath(issue.filePath, projectRoot) };
}

function resolveAspect(
  aspectId: AspectId,
  registry: ReadonlyArray<AspectMetadata>,
  fixture: string,
): AspectMetadata {
  const metadata = registry.find((candidate) => candidate.id === aspectId);
  if (metadata === undefined) {
    throw new Error(`fixture "${fixture}": unknown aspect "${aspectId}"`);
  }
  if (metadata.isDockerRequired === true) {
    throw new Error(
      `fixture "${fixture}": aspect "${aspectId}" requires Docker and is not deterministic enough for the eval corpus`,
    );
  }
  return metadata;
}

async function runAspect(
  metadata: AspectMetadata,
  context: AuditContext,
): Promise<ReadonlyArray<ReportedIssue>> {
  try {
    const result = await metadata.create().run(context);
    return result.issues.map((issue) => ({
      aspect: metadata.id,
      issue: normalizeIssue(issue, context.projectRoot),
    }));
  } catch (error: unknown) {
    return [
      {
        aspect: metadata.id,
        issue: {
          severity: 'info',
          message: `Aspect failed: ${error instanceof Error ? error.message : String(error)}`,
          isExecutionFailure: true,
        },
      },
    ];
  }
}

/**
 * Runs a fixture's aspects on a throw-away copy of its mini project. The copy
 * lives outside any git repository, so git-backed checks (history scans,
 * hooks) see the fixture alone instead of the repository hosting the corpus.
 *
 * A PR-mode scenario (a fixture with a base) runs in PR mode on a fresh repository
 * holding the base and the PR commit; each finding is classified against the diff and
 * the metrics are keyed `<aspect>@pr`.
 */
export async function runFixture(
  fixture: EvalFixture,
  options: EvalRunOptions = {},
): Promise<FixtureRunResult> {
  const registry = getAvailableAspects(options.aiService);
  const aspectIds = fixture.aspects.filter(
    (aspect) => options.aspectFilter === undefined || options.aspectFilter.has(aspect),
  );
  const aspects = aspectIds.map((aspect) => resolveAspect(aspect, registry, fixture.name));

  const workDirectory = await mkdtemp(path.join(os.tmpdir(), 'tech-audit-eval-'));
  const projectRoot = path.join(workDirectory, fixture.name);
  try {
    const { baseDirectory } = fixture;
    await (baseDirectory === undefined
      ? cp(fixture.projectDirectory, projectRoot, { recursive: true })
      : createPullRequestRepository(fixture, baseDirectory, projectRoot));
    const files = await fastGlob(['**/*'], {
      cwd: projectRoot,
      ignore: ['**/node_modules/**', '**/.git/**'],
      dot: true,
    });
    const config = await loadConfig(projectRoot);
    const recorder =
      options.aiService === undefined ? undefined : new ModelRecorder(options.aiService);
    // The same shared project context as an audit, so the eval runs the prompts it sends.
    const context = withSharedProjectContext(
      new FileSystemAuditContext(
        projectRoot,
        files,
        undefined,
        recorder?.service,
        projectRoot,
        config,
        baseDirectory === undefined ? undefined : pullRequestBaseBranch,
      ),
    );

    const reported: Array<ReportedIssue> = [];
    for (const aspect of aspects) {
      recorder?.startAspect(aspect.id);
      reported.push(...(await runAspect(aspect, context)));
    }

    const findings =
      baseDirectory === undefined ? reported : await classifyFindings(reported, context);
    const expected = fixture.issues.filter((issue) => aspectIds.includes(issue.aspect));
    const result = matchFixtureIssues(
      fixture.name,
      aspectIds,
      expected,
      findings,
      options.lineTolerance,
      fixture.issues.length === 0,
    );
    const toKey =
      baseDirectory === undefined ? (aspect: AspectId): AspectId => aspect : toPullRequestKey;
    const modelsByAspect = new Map(
      [...(recorder?.models() ?? [])].map(([aspect, models]) => [toKey(aspect), models]),
    );
    return {
      fixture: fixture.name,
      ...(baseDirectory === undefined ? result : withPullRequestKeys(result)),
      ...(recorder === undefined ? {} : { modelsByAspect }),
    };
  } finally {
    await rm(workDirectory, { recursive: true, force: true });
  }
}

/** Runs every fixture that has at least one selected aspect, sequentially for deterministic output. */
export async function runEvalCorpus(
  fixtures: ReadonlyArray<EvalFixture>,
  options: EvalRunOptions = {},
): Promise<ReadonlyArray<FixtureRunResult>> {
  const results: Array<FixtureRunResult> = [];
  for (const fixture of fixtures) {
    const hasSelectedAspect = fixture.aspects.some(
      (aspect) => options.aspectFilter === undefined || options.aspectFilter.has(aspect),
    );
    if (hasSelectedAspect) results.push(await runFixture(fixture, options));
  }
  return results;
}
