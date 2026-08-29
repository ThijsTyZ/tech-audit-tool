import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';

interface MutationExample {
  readonly mutatorName: string;
  readonly line: number;
  readonly description: string;
}

interface FileMutationSummary {
  readonly filePath: string;
  readonly survived: number;
  readonly total: number;
  readonly examples: ReadonlyArray<MutationExample>;
}

interface SkippedRunnerResult {
  readonly status: 'skipped';
  readonly reason: string;
}

interface ErrorRunnerResult {
  readonly status: 'error';
  readonly message: string;
}

interface SuccessRunnerResult {
  readonly status: 'success';
  readonly mutationScore: number;
  readonly killed: number;
  readonly survived: number;
  readonly timeout: number;
  readonly noCoverage: number;
  readonly ignored: number;
  readonly total: number;
  readonly files: ReadonlyArray<FileMutationSummary>;
}

type RunnerResult = SkippedRunnerResult | ErrorRunnerResult | SuccessRunnerResult;

type PackageJsonReadResult =
  | { readonly status: 'missing' }
  | { readonly status: 'invalid' }
  | { readonly status: 'found'; readonly value: Record<string, unknown> };

const defaultAspectTimeoutMs = 180_000;

function isRunnerResult(value: unknown): value is RunnerResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    'status' in value &&
    typeof (value as { status: unknown }).status === 'string'
  );
}

function severityForSurvivalRatio(survived: number, total: number): AuditIssue['severity'] {
  if (total === 0) return 'low';
  const ratio = survived / total;
  if (ratio >= 0.5 || survived >= 10) return 'high';
  if (ratio >= 0.25 || survived >= 3) return 'medium';
  return 'low';
}

function buildHotspotIssue(file: FileMutationSummary): AuditIssue {
  const exampleLines = file.examples
    .map((example) => `  - line ${example.line.toString()}: ${example.description}`)
    .join('\n');
  const firstExample = file.examples[0];

  return {
    severity: severityForSurvivalRatio(file.survived, file.total),
    message: `${file.survived.toString()} of ${file.total.toString()} mutants survived in ${file.filePath}`,
    filePath: file.filePath,
    ...(firstExample === undefined ? {} : { line: firstExample.line }),
    details: `Surviving mutants mean the test suite doesn't notice these code changes:\n${exampleLines}`,
    recommendation:
      "Add or strengthen assertions so the test suite fails when this code's behavior changes.",
  };
}

export class MutationTestingAspect implements AuditAspect {
  public readonly id = 'mutation-testing' as AspectId;
  public readonly name = 'Mutation Testing (Stryker)';

  private readonly dockerImageName = 'stryker-audit:v1.0.0';

  public async run(context: AuditContext): Promise<AspectResult> {
    const packageJsonResult = await this.readPackageJson(context);
    if (packageJsonResult.status === 'missing') {
      return this.skippedResult('No package.json found; mutation testing is not applicable.');
    }
    if (packageJsonResult.status === 'invalid') {
      return this.failureResult('package.json exists but could not be parsed as JSON.');
    }

    if (!this.hasSupportedTestRunner(packageJsonResult.value)) {
      return this.skippedResult(
        'No supported test runner detected (Stryker support here covers Jest and Vitest); skipping mutation testing.',
      );
    }

    try {
      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile.stryker');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      const mountRoot = context.monorepoRoot ?? context.projectRoot;
      const subProjectPath = path.relative(mountRoot, context.projectRoot) || '.';

      const output = runDockerContainer(
        this.dockerImageName,
        mountRoot,
        { MUTATION_SUBPROJECT_PATH: subProjectPath },
        { timeoutMs: this.resolveTimeoutMs(context) },
      );
      const result: unknown = JSON.parse(output);

      if (!isRunnerResult(result)) {
        throw new Error('Stryker runner returned an unexpected result shape.');
      }

      return this.toAspectResult(result);
    } catch (error) {
      return this.failureResult((error as Error).message);
    }
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async readPackageJson(context: AuditContext): Promise<PackageJsonReadResult> {
    if (!(await context.fileExists('package.json'))) return { status: 'missing' };
    try {
      return {
        status: 'found',
        value: JSON.parse(await context.readFile('package.json')) as Record<string, unknown>,
      };
    } catch {
      return { status: 'invalid' };
    }
  }

  private resolveTimeoutMs(context: AuditContext): number {
    return (
      context.config.aspectTimeouts?.[this.id] ??
      context.config.aspectTimeoutMs ??
      defaultAspectTimeoutMs
    );
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private hasSupportedTestRunner(packageJson: Record<string, unknown>): boolean {
    const dependencies: Record<string, string> = {
      ...(packageJson['dependencies'] as Record<string, string> | undefined),
      ...(packageJson['devDependencies'] as Record<string, string> | undefined),
    };
    return Boolean(
      dependencies['vitest'] ??
      dependencies['jest'] ??
      dependencies['@jest/core'] ??
      dependencies['ts-jest'],
    );
  }

  private skippedResult(summary: string): AspectResult {
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: 100,
      summary,
      details: summary,
      issues: [],
    };
  }

  private failureResult(message: string): AspectResult {
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: 0,
      summary: 'Mutation testing failed to run.',
      details: `Error: ${message}`,
      issues: [
        {
          severity: 'high',
          message: `Mutation testing failed to run: ${message}`,
          isExecutionFailure: true,
        },
      ],
    };
  }

  private toAspectResult(result: RunnerResult): AspectResult {
    if (result.status === 'skipped') {
      return this.skippedResult(result.reason);
    }

    if (result.status === 'error') {
      return this.failureResult(result.message);
    }

    const score = Math.round(result.mutationScore * 10) / 10;
    const issues = result.files.map((file) => buildHotspotIssue(file));

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary: `Mutation score: ${score.toString()}% (${result.killed.toString()} killed, ${result.survived.toString()} survived of ${result.total.toString()} mutants).`,
      details: `Killed: ${result.killed.toString()}, Survived: ${result.survived.toString()}, Timeout: ${result.timeout.toString()}, No coverage: ${result.noCoverage.toString()}, Ignored: ${result.ignored.toString()}, Total: ${result.total.toString()}.\nMutation score = (killed + timeout) / (killed + survived + timeout + no-coverage) * 100.`,
      issues,
    };
  }
}
