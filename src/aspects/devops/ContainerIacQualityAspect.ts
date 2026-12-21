import path from 'node:path';

import {
  type IacFinding,
  analyzeDockerfile,
  analyzeKubernetesManifest,
  analyzeTerraform,
  isDockerfilePath,
  looksLikeKubernetesManifest,
} from './containerIacRules';
import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { toRelativePosixPath } from '../../utils/fileFilters';

const severityPenalties: Readonly<Record<AuditIssue['severity'], number>> = {
  critical: 15,
  high: 10,
  medium: 5,
  low: 2,
  info: 0,
};

type IacFileKind = 'dockerfile' | 'kubernetes' | 'terraform';

function fileKindOf(relativePath: string): IacFileKind | 'yaml' | undefined {
  if (isDockerfilePath(relativePath)) return 'dockerfile';
  const lowerPath = relativePath.toLowerCase();
  if (lowerPath.endsWith('.tf')) return 'terraform';
  // Workflow and tooling YAML (CI, Compose, lockfiles) are never Kubernetes manifests.
  if (
    (lowerPath.endsWith('.yaml') || lowerPath.endsWith('.yml')) &&
    !lowerPath.startsWith('.github/')
  ) {
    return 'yaml';
  }
  return undefined;
}

function toIssue(finding: IacFinding, filePath: string): AuditIssue {
  return {
    severity: finding.severity,
    message: finding.message,
    filePath,
    ...(finding.line === undefined ? {} : { line: finding.line }),
    recommendation: finding.recommendation,
  };
}

/**
 * Whether a Dockerfile's build context has a `.dockerignore`: next to the Dockerfile, at the
 * project root, or the BuildKit per-Dockerfile `<name>.dockerignore`.
 */
async function hasDockerignore(context: AuditContext, relativePath: string): Promise<boolean> {
  const directory = path.posix.dirname(relativePath);
  const candidates = [
    path.posix.join(directory, '.dockerignore'),
    '.dockerignore',
    `${relativePath}.dockerignore`,
  ];
  for (const candidate of candidates) {
    if (await context.fileExists(candidate)) return true;
  }
  return false;
}

async function analyzeFile(
  context: AuditContext,
  relativePath: string,
  kind: IacFileKind | 'yaml',
  content: string,
): Promise<
  { readonly kind: IacFileKind; readonly findings: ReadonlyArray<IacFinding> } | undefined
> {
  if (kind === 'terraform') return { kind, findings: analyzeTerraform(content) };
  if (kind === 'yaml') {
    return looksLikeKubernetesManifest(content)
      ? { kind: 'kubernetes', findings: analyzeKubernetesManifest(content) }
      : undefined;
  }
  const findings = [...analyzeDockerfile(content)];
  if (!(await hasDockerignore(context, relativePath))) {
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
 * Container and infrastructure-as-code quality: Dockerfile best practices (pinned base
 * images, no secrets in ENV/ARG, a non-root final stage, HEALTHCHECK, `.dockerignore`),
 * Kubernetes workload settings (resource limits, privileged containers, unpinned images) and
 * Terraform smells (hardcoded secrets, security groups open to the internet).
 */
export class ContainerIacQualityAspect implements AuditAspect {
  public readonly id = 'container-iac-quality' as AspectId;
  public readonly name = 'Container & IaC Quality';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    const counts: Record<IacFileKind, number> = { dockerfile: 0, kubernetes: 0, terraform: 0 };
    const candidates = context.files
      .map((file) => ({ file, relativePath: toRelativePosixPath(file, context.projectRoot) }))
      .flatMap(({ file, relativePath }) => {
        const kind = fileKindOf(relativePath);
        return kind === undefined ? [] : [{ file, relativePath, kind }];
      })
      .toSorted((left, right) => left.relativePath.localeCompare(right.relativePath));

    for (const { file, relativePath, kind } of candidates) {
      let content: string;
      try {
        content = await context.readFile(file);
      } catch {
        continue;
      }
      const analyzed = await analyzeFile(context, relativePath, kind, content);
      if (analyzed === undefined) continue;
      counts[analyzed.kind] += 1;
      issues.push(...analyzed.findings.map((finding) => toIssue(finding, relativePath)));
    }

    const penalty = issues.reduce((sum, issue) => sum + severityPenalties[issue.severity], 0);
    const scanned = `${counts.dockerfile.toString()} Dockerfile(s), ${counts.kubernetes.toString()} Kubernetes manifest(s) and ${counts.terraform.toString()} Terraform file(s)`;
    const hasFiles = counts.dockerfile + counts.kubernetes + counts.terraform > 0;
    let summary = 'No Dockerfiles, Kubernetes manifests or Terraform files found.';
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
