import {
  type AuditAspect,
  type AspectResult,
  type AuditContext,
  type AuditIssue,
  type AspectId,
} from '../../types';
import { findLineOfJsonKey } from '../../utils/lineFinder';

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

export class DependenciesAspect implements AuditAspect {
  public readonly id = 'dependencies' as AspectId;
  public readonly name = 'Dependencies & Security';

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
    try {
      await context.execCommand('npm audit --json');
      return 0;
    } catch (error: unknown) {
      return this.processAuditError(error, issues);
    }
  }

  private processAuditError(error: unknown, issues: Array<AuditIssue>): number {
    try {
      const caughtError = error as { stdout?: string };
      const auditOutput = JSON.parse(caughtError.stdout ?? '{}') as NpmAuditOutput;

      if (!auditOutput.metadata?.vulnerabilities) return 0;

      const vulns = auditOutput.metadata.vulnerabilities;
      if (vulns.total === 0) return 0;

      const penalty = Math.min(vulns.total * 5, 40);
      const details = this.formatVulnerabilityDetails(auditOutput, vulns);

      issues.push({
        severity: 'high',
        message: `Found ${vulns.total.toString()} security vulnerabilities`,
        details,
        recommendation: 'Run `npm audit fix` to resolve vulnerabilities.',
      });

      return penalty;
    } catch {
      issues.push({ severity: 'low', message: 'Could not parse npm audit output' });
      return 0;
    }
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
    try {
      await context.execCommand('npm outdated --json');
      return 0;
    } catch (error: unknown) {
      const caughtError = error as { stdout?: string };
      if (!caughtError.stdout) return 0;

      try {
        const outdated = JSON.parse(caughtError.stdout) as Record<string, PackageInfo>;
        const outdatedCount = Object.keys(outdated).length;
        if (outdatedCount === 0) return 0;

        const penalty = Math.min(outdatedCount * 2, 30);

        const list = Object.entries(outdated)
          .map(([name, info]) => {
            const parsedPackage = info as { current: string; latest: string; wanted: string };
            return `- **${name}**: ${parsedPackage.current} -> ${parsedPackage.latest} (Wanted: ${parsedPackage.wanted})`;
          })
          .slice(0, 20)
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

        return penalty;
      } catch {
        return 0;
      }
    }
  }
}
