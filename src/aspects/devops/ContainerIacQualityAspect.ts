import path from 'node:path';

import { type IacFinding } from './containerIacRules';
import { analyzeDockerfile, isDockerfilePath } from './dockerfileRules';
import { analyzeKubernetesManifest, looksLikeKubernetesManifest } from './kubernetesRules';
import { analyzeTerraform } from './terraformRules';
import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { toRelativePosixPath } from '../../utils/fileFilters';
import { parseDiffHeaderPath } from '../../utils/typeSafetyCounts';

const severityPenalties: Readonly<Record<AuditIssue['severity'], number>> = {
  critical: 15,
  high: 10,
  medium: 5,
  low: 2,
  info: 0,
};

type IacFileKind = 'dockerfile' | 'kubernetes' | 'terraform';

interface Candidate {
  readonly file: string;
  readonly relativePath: string;
  readonly kind: IacFileKind | 'yaml';
}

/** Reads a file, or undefined when it does not exist (at `commit`, when given). */
type FileReader = (relativePath: string) => Promise<string | undefined>;

function fileKindOf(relativePath: string): IacFileKind | 'yaml' | undefined {
  if (isDockerfilePath(relativePath)) return 'dockerfile';
  const lowerPath = relativePath.toLowerCase();
  if (lowerPath.endsWith('.tf')) return 'terraform';
  // Workflow YAML is never a Kubernetes manifest.
  const isYaml = lowerPath.endsWith('.yaml') || lowerPath.endsWith('.yml');
  return isYaml && !lowerPath.startsWith('.github/') ? 'yaml' : undefined;
}

/**
 * Where a Dockerfile's `.dockerignore` may live: next to it, at the project root, or the
 * BuildKit per-Dockerfile `<name>.dockerignore`.
 */
function dockerignoreCandidates(relativePath: string): ReadonlyArray<string> {
  return [
    path.posix.join(path.posix.dirname(relativePath), '.dockerignore'),
    '.dockerignore',
    `${relativePath}.dockerignore`,
  ];
}

/**
 * Reads the working copy through `context.readFile`, which in pre-commit mode is the staged
 * snapshot: an untracked or unstaged file does not count. An empty file is valid, so an empty
 * read counts when the file is on disk or in the index (staged, even if removed from disk).
 */
function createCurrentReader(context: AuditContext): FileReader {
  return async (relativePath) => {
    let content: string;
    try {
      content = await context.readFile(relativePath);
    } catch {
      return undefined;
    }
    if (content !== '' || (await context.fileExists(relativePath))) return content;
    const indexed = await context.runCommand('git', ['ls-files', '--cached', '--', relativePath]);
    return indexed.exitCode === 0 && indexed.stdout.trim() !== '' ? content : undefined;
  };
}

/** Reads files as they were at `commit`; `git show` failing means the file did not exist. */
function createCommitReader(context: AuditContext, commit: string): FileReader {
  return async (relativePath) => {
    const result = await context.runCommand('git', ['show', `${commit}:./${relativePath}`]);
    return result.exitCode === 0 ? result.stdout : undefined;
  };
}

/** The project-relative path each renamed file had before the change, by its current path. */
async function readRenames(context: AuditContext): Promise<ReadonlyMap<string, string>> {
  const gitRoot = context.monorepoRoot ?? context.projectRoot;
  const renames = new Map<string, string>();
  const diff = await context.getDiff();
  for (const section of diff.split(/^(?=diff --git )/mu)) {
    const header = section.split('\n', 1)[0] ?? '';
    const currentPath = parseDiffHeaderPath(header);
    const previousPath = /^rename from (?<path>[^"\n].*)$/mu.exec(section)?.groups?.['path'];
    if (currentPath === undefined || previousPath === undefined) continue;
    renames.set(
      toRelativePosixPath(path.resolve(gitRoot, currentPath), context.projectRoot),
      toRelativePosixPath(path.resolve(gitRoot, previousPath), context.projectRoot),
    );
  }
  return renames;
}

async function analyzeFile(
  candidate: Candidate,
  content: string,
  readFile: FileReader,
): Promise<
  { readonly kind: IacFileKind; readonly findings: ReadonlyArray<IacFinding> } | undefined
> {
  const { kind, relativePath } = candidate;
  if (kind === 'terraform') return { kind, findings: analyzeTerraform(content) };
  if (kind === 'yaml') {
    return looksLikeKubernetesManifest(relativePath, content)
      ? { kind: 'kubernetes', findings: analyzeKubernetesManifest(content) }
      : undefined;
  }
  const findings = [...analyzeDockerfile(content)];
  let hasDockerignore = false;
  for (const ignorePath of dockerignoreCandidates(relativePath)) {
    const ignoreContent = await readFile(ignorePath);
    if (ignoreContent !== undefined) {
      hasDockerignore = true;
      break;
    }
  }
  if (!hasDockerignore) {
    findings.push({
      severity: 'low',
      message: 'Docker build context has no .dockerignore',
      recommendation:
        'Add a `.dockerignore` excluding node_modules, .git, .env files and build output, so secrets and bulk stay out of the build context.',
    });
  }
  return { kind, findings };
}

/**
 * The findings the base did not have, by message: those are what the PR introduced, even
 * when they sit on a line it did not touch (removed limits, a deleted `.dockerignore`).
 */
function markIntroduced(
  findings: ReadonlyArray<IacFinding>,
  baseFindings: ReadonlyArray<IacFinding>,
): ReadonlyArray<IacFinding & { readonly isIntroducedByChange?: true }> {
  const remaining = new Map<string, number>();
  for (const finding of baseFindings) {
    remaining.set(finding.message, (remaining.get(finding.message) ?? 0) + 1);
  }
  return findings.map((finding) => {
    const count = remaining.get(finding.message) ?? 0;
    if (count > 0) {
      remaining.set(finding.message, count - 1);
      return finding;
    }
    return { ...finding, isIntroducedByChange: true };
  });
}

function toIssue(
  finding: IacFinding & { readonly isIntroducedByChange?: true },
  filePath: string,
): AuditIssue {
  return {
    severity: finding.severity,
    message: finding.message,
    filePath,
    ...(finding.line === undefined ? {} : { line: finding.line }),
    ...(finding.isIntroducedByChange === true ? { isIntroducedByChange: true } : {}),
    recommendation: finding.recommendation,
  };
}

/**
 * The files to check: all of them, or in PR mode only the changed ones, plus Dockerfiles
 * whose `.dockerignore` changed.
 */
async function selectCandidates(context: AuditContext): Promise<ReadonlyArray<Candidate>> {
  const candidates = context.files
    .map((file) => ({ file, relativePath: toRelativePosixPath(file, context.projectRoot) }))
    .flatMap(({ file, relativePath }) => {
      const kind = fileKindOf(relativePath);
      return kind === undefined ? [] : [{ file, relativePath, kind }];
    })
    .toSorted((left, right) => left.relativePath.localeCompare(right.relativePath));
  if (!context.isPullRequestMode) return candidates;
  // getChangedFiles returns absolute paths; context.files may be project-relative.
  const changedFiles = await context.getChangedFiles();
  const changed = new Set(
    changedFiles.map((file) => toRelativePosixPath(file, context.projectRoot)),
  );
  return candidates.filter(
    ({ relativePath, kind }) =>
      changed.has(relativePath) ||
      (kind === 'dockerfile' &&
        dockerignoreCandidates(relativePath).some((ignorePath) => changed.has(ignorePath))),
  );
}

/**
 * Container and infrastructure-as-code quality: Dockerfile best practices (pinned base
 * images, no secrets in ENV/ARG, a non-root final stage, HEALTHCHECK, `.dockerignore`),
 * Kubernetes workload settings (resource limits, privileged containers, unpinned images) and
 * Terraform smells (hardcoded secrets, security groups open to the internet). In PR mode it
 * checks the changed files, and marks what the base did not have as introduced.
 */
export class ContainerIacQualityAspect implements AuditAspect {
  public readonly id = 'container-iac-quality' as AspectId;
  public readonly name = 'Container & IaC Quality';
  /**
   * Not cached: `.dockerignore` files may lie outside `context.files` (ignored by git or the
   * audit config), so the cache key cannot see them change.
   */
  public readonly isResultCacheable = false;

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    const counts: Record<IacFileKind, number> = { dockerfile: 0, kubernetes: 0, terraform: 0 };
    const readCurrent = createCurrentReader(context);
    const diffBase = context.isPullRequestMode
      ? await context.getPullRequestDiffBase?.()
      : undefined;
    // Staged changes (pre-commit) have no diff base: they are compared with HEAD.
    const baseCommit = context.isPullRequestMode ? (diffBase?.commit ?? 'HEAD') : undefined;
    const readBase = baseCommit === undefined ? undefined : createCommitReader(context, baseCommit);
    const renames = readBase === undefined ? new Map<string, string>() : await readRenames(context);

    for (const candidate of await selectCandidates(context)) {
      let content: string;
      try {
        content = await context.readFile(candidate.file);
      } catch {
        continue;
      }
      const analyzed = await analyzeFile(candidate, content, readCurrent);
      if (analyzed === undefined) continue;
      counts[analyzed.kind] += 1;
      let findings: ReadonlyArray<IacFinding & { readonly isIntroducedByChange?: true }> =
        analyzed.findings;
      if (readBase !== undefined) {
        // A renamed file is compared with its pre-rename path.
        const basePath = renames.get(candidate.relativePath) ?? candidate.relativePath;
        const baseContent = await readBase(basePath);
        const base =
          baseContent === undefined
            ? undefined
            : await analyzeFile({ ...candidate, relativePath: basePath }, baseContent, readBase);
        findings = markIntroduced(findings, base?.findings ?? []);
      }
      issues.push(...findings.map((finding) => toIssue(finding, candidate.relativePath)));
    }

    const penalty = issues.reduce((sum, issue) => sum + severityPenalties[issue.severity], 0);
    const scanned = `${counts.dockerfile.toString()} Dockerfile(s), ${counts.kubernetes.toString()} Kubernetes manifest(s) and ${counts.terraform.toString()} Terraform file(s)`;
    const hasFiles = counts.dockerfile + counts.kubernetes + counts.terraform > 0;
    let summary = context.isPullRequestMode
      ? 'No container or IaC changes in this PR.'
      : 'No Dockerfiles, Kubernetes manifests or Terraform files found.';
    if (issues.length > 0) {
      summary = `Found ${issues.length.toString()} container/IaC issue(s).`;
    } else if (hasFiles) {
      summary = 'No container or IaC issues found.';
    }
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, 100 - penalty),
      summary,
      details: `Scanned ${scanned} for unpinned images, secrets, root or privileged containers, missing health checks, resource limits and .dockerignore, and world-open security groups.`,
      issues,
    };
  }
}
