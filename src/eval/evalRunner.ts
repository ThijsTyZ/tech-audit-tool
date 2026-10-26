import fastGlob from 'fast-glob';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { type EvalFixture } from './evalCorpus';
import { type FixtureMatchResult, type ReportedIssue, matchFixtureIssues } from './evalScoring';
import { type AspectMetadata, getAvailableAspects } from '../config/aspects';
import { FileSystemAuditContext } from '../core/AuditContext';
import { loadConfig } from '../core/ConfigLoader';
import { type AiService } from '../services/AiService';
import { type AspectId, type AuditIssue } from '../types';

export interface EvalRunOptions {
  readonly aiService?: AiService;
  readonly lineTolerance?: number;
  /** Restricts the run to these aspects; fixtures without any of them are skipped. */
  readonly aspectFilter?: ReadonlySet<string>;
}

export interface FixtureRunResult extends FixtureMatchResult {
  readonly fixture: string;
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
  context: FileSystemAuditContext,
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
    await cp(fixture.projectDirectory, projectRoot, { recursive: true });
    const files = await fastGlob(['**/*'], {
      cwd: projectRoot,
      ignore: ['**/node_modules/**', '**/.git/**'],
      dot: true,
    });
    const config = await loadConfig(projectRoot);
    const context = new FileSystemAuditContext(
      projectRoot,
      files,
      undefined,
      options.aiService,
      projectRoot,
      config,
    );

    const reported: Array<ReportedIssue> = [];
    for (const aspect of aspects) {
      reported.push(...(await runAspect(aspect, context)));
    }

    const expected = fixture.issues.filter((issue) => aspectIds.includes(issue.aspect));
    return {
      fixture: fixture.name,
      ...matchFixtureIssues(fixture.name, aspectIds, expected, reported, options.lineTolerance),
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
