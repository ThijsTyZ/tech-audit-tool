import {
  type AuditAspect,
  type AspectResult,
  type AuditContext,
  type AuditIssue,
  type AspectId,
  type CommandResult,
} from '../../types';
import { findLineOfJsonKey } from '../../utils/lineFinder';
import { timeDependentCacheTtlMs } from '../../utils/resultCache';

interface VulnerabilitySummary {
  total: number;
  high: number;
  critical: number;
  moderate: number;
  low: number;
}

interface NpmAuditMetadata {
  vulnerabilities: VulnerabilitySummary;
}

/** What npm prints under `error` with `--json` when the command itself fails (no lockfile, no network). */
interface NpmError {
  code?: string;
  summary?: string;
}

interface NpmAuditOutput {
  metadata?: NpmAuditMetadata;
  advisories?: Record<string, unknown>;
  vulnerabilities?: Record<string, unknown>;
}

interface PackageInfo {
  current: string;
  latest: string;
  wanted: string;
}

/** Score penalty for a check that could not run: its findings are unknown, not absent. */
const toolProblemPenalty = 10;

/**
 * The JSON object a tool printed, or undefined when it did not run or printed something else
 * (npm audit and npm outdated both print an object, never an array).
 */
function parseToolJson(result: CommandResult): object | undefined {
  if (result.failure !== undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The error npm reported instead of a result. A package can itself be called `error`, so in
 * the output of `npm outdated` only an entry without version fields counts.
 */
function npmErrorOf(output: object): NpmError | undefined {
  const error: unknown = (output as { error?: unknown }).error;
  if (typeof error !== 'object' || error === null || 'latest' in error) return undefined;
  return error;
}

/** Reports that a check could not run, so that a failed tool is not read as "no findings". */
function reportToolProblem(
  tool: string,
  result: CommandResult,
  npmError: NpmError | undefined,
  issues: Array<AuditIssue>,
): number {
  const reason =
    result.failure ??
    npmError?.summary ??
    npmError?.code ??
    (result.stderr.trim() || `Unexpected output (exit code ${String(result.exitCode)}).`);
  issues.push({
    severity: 'medium',
    message: `Could not run \`${tool}\``,
    details: reason.slice(0, 500),
    recommendation: `Make sure \`${tool}\` works in this project, then run the audit again.`,
    isExecutionFailure: true,
  });
  return toolProblemPenalty;
}

function highestSeverity(vulns: VulnerabilitySummary): AuditIssue['severity'] {
  if (vulns.critical > 0) return 'critical';
  if (vulns.high > 0) return 'high';
  return vulns.moderate > 0 ? 'medium' : 'low';
}

export class DependenciesAspect implements AuditAspect {
  public readonly id = 'dependencies' as AspectId;
  public readonly name = 'Dependencies & Security';
  public readonly cacheTtlMs = timeDependentCacheTtlMs;

  public async run(context: AuditContext): Promise<AspectResult> {
    if (context.isPullRequestMode) {
      const changedFiles = await context.getChangedFiles();
      const hasDepChanges = changedFiles.some(
        (f) =>
          f.endsWith('package.json') || f.endsWith('package-lock.json') || f.endsWith('yarn.lock'),
      );
      if (!hasDepChanges) {
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 100,
          summary: 'No dependency changes in this PR.',
          details:
            'Skipped dependencies check because package.json and lockfiles were not modified.',
          issues: [],
        };
      }
    }

    const issues: Array<AuditIssue> = [];
    let score = 100;
    let summary = 'Dependencies look good.';

    const hasPackageJson = await context.fileExists('package.json');
    if (!hasPackageJson) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'No package.json found.',
        details: 'Cannot analyze dependencies without package.json.',
        issues: [{ severity: 'critical', message: 'Missing package.json' }],
      };
    }

    const hasNodeModules = await context.fileExists('node_modules');
    if (hasNodeModules) {
      const vulnScore = await this.checkVulnerabilities(context, issues);
      const outdatedScore = await this.checkOutdatedPackages(context, issues);
      score -= vulnScore + outdatedScore;
    } else {
      issues.push({
        severity: 'high',
        message: 'Dependencies not installed',
        recommendation: 'Run `npm install` to install dependencies.',
      });
      score -= 20;
    }

    if (score < 100) {
      summary = 'Dependencies issues found.';
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, score),
      summary,
      details: 'Checked for outdated packages and security vulnerabilities.',
      issues,
    };
  }

  private async checkVulnerabilities(
    context: AuditContext,
    issues: Array<AuditIssue>,
  ): Promise<number> {
    // npm audit exits with 1 when it finds vulnerabilities, and prints the JSON either way.
    const result = await context.runCommand('npm', ['audit', '--json']);
    const auditOutput = parseToolJson(result) as NpmAuditOutput | undefined;
    const auditError = auditOutput === undefined ? undefined : npmErrorOf(auditOutput);
    if (auditOutput === undefined || auditError !== undefined) {
      return reportToolProblem('npm audit', result, auditError, issues);
    }

    // Only an explicit count says anything: a response without one is unusable, not clean.
    const vulns = auditOutput.metadata?.vulnerabilities;
    if (typeof vulns?.total !== 'number') {
      return reportToolProblem('npm audit', result, undefined, issues);
    }
    if (vulns.total === 0) return 0;

    issues.push({
      severity: highestSeverity(vulns),
      message: `Found ${vulns.total.toString()} security vulnerabilities`,
      details: this.formatVulnerabilityDetails(auditOutput, vulns),
      recommendation: 'Run `npm audit fix` to resolve vulnerabilities.',
    });

    return Math.min(vulns.total * 5, 40);
  }

  private formatVulnerabilityDetails(
    auditOutput: NpmAuditOutput,
    vulns: VulnerabilitySummary,
  ): string {
    let details = `**Summary:** High: ${vulns.high.toString()}, Critical: ${vulns.critical.toString()}, Moderate: ${vulns.moderate.toString()}, Low: ${vulns.low.toString()}\n\n`;

    if (auditOutput.advisories) {
      details += this.formatNpm6Advisories(auditOutput.advisories);
    } else if (auditOutput.vulnerabilities) {
      details += this.formatNpm7Vulnerabilities(auditOutput.vulnerabilities);
    }
    return details;
  }

  private formatNpm6Advisories(advisoriesDict: Record<string, unknown>): string {
    const advisories = Object.values(advisoriesDict);
    const list = advisories
      .slice(0, 10)
      .map((a) => {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        const adv = a as { module_name: string; severity: string; title: string };
        return `- **${adv.module_name}** (${adv.severity}): ${adv.title}`;
      })
      .join('\n');

    let result = `**Top Issues:**\n${list}`;
    if (advisories.length > 10) {
      result += `\n...and ${(advisories.length - 10).toString()} more.`;
    }
    return result;
  }

  private formatNpm7Vulnerabilities(vulnerabilities: Record<string, unknown>): string {
    const vulnList = Object.entries(vulnerabilities)
      .filter(([_, v]) => (v as { severity: string }).severity !== 'info')
      .toSorted((a, b) => {
        const sev1 = (b[1] as { severity: string }).severity;
        const sev2 = (a[1] as { severity: string }).severity;
        const severityWeight: Record<string, number> = {
          critical: 4,
          high: 3,
          moderate: 2,
          low: 1,
        };
        return (severityWeight[sev1] ?? 0) - (severityWeight[sev2] ?? 0);
      });

    const list = vulnList
      .slice(0, 15)
      .map(([name, v]) => {
        const vuln = v as {
          severity: string;
          via: string | Array<string | { title: string }>;
        };
        const via = Array.isArray(vuln.via)
          ? vuln.via
              .map((x: string | { title: string }) => (typeof x === 'string' ? x : x.title))
              .join(', ')
          : vuln.via;
        return `- **${name}** [${vuln.severity.toUpperCase()}]: ${via}`;
      })
      .join('\n');

    let result = `**Top Vulnerabilities:**\n${list}`;
    if (vulnList.length > 15) {
      result += `\n\n...and ${(vulnList.length - 15).toString()} more.`;
    }
    return result;
  }

  private async checkOutdatedPackages(
    context: AuditContext,
    issues: Array<AuditIssue>,
  ): Promise<number> {
    // npm outdated exits with 1 when packages are outdated, and prints nothing when none are.
    const result = await context.runCommand('npm', ['outdated', '--json']);
    if (result.failure === undefined && result.stdout.trim() === '' && result.exitCode === 0) {
      return 0;
    }
    const outdated = parseToolJson(result) as Record<string, PackageInfo> | undefined;
    const outdatedError = outdated === undefined ? undefined : npmErrorOf(outdated);
    if (outdated === undefined || outdatedError !== undefined) {
      return reportToolProblem('npm outdated', result, outdatedError, issues);
    }

    const outdatedCount = Object.keys(outdated).length;
    if (outdatedCount === 0) {
      // npm outdated exits with 0 when nothing is outdated; an empty list with another
      // exit code is not an answer.
      return result.exitCode === 0
        ? 0
        : reportToolProblem('npm outdated', result, undefined, issues);
    }

    const list = Object.entries(outdated)
      .slice(0, 20)
      .map(
        ([name, info]) =>
          `- **${name}**: ${info.current} -> ${info.latest} (Wanted: ${info.wanted})`,
      )
      .join('\n');

    let details = `**Top Outdated Packages:**\n${list}`;
    if (outdatedCount > 20) {
      details += `\n\n...and ${(outdatedCount - 20).toString()} more.`;
    }

    const firstOutdatedName = Object.keys(outdated)[0];
    let line: number | undefined;
    if (firstOutdatedName !== undefined) {
      try {
        const packageJsonContent = await context.readFile('package.json');
        line = findLineOfJsonKey(packageJsonContent, firstOutdatedName);
      } catch {
        /* ignore */
      }
    }

    issues.push({
      severity: 'medium',
      message: `Found ${outdatedCount.toString()} outdated packages`,
      details,
      recommendation: 'Run `npm update` or check `npm outdated` for details.',
      filePath: 'package.json',
      ...(line === undefined ? {} : { line }),
    });

    return Math.min(outdatedCount * 2, 30);
  }
}
