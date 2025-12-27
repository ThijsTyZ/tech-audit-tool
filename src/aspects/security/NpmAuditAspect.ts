import { exec } from 'child_process';
import fs from 'fs/promises';
import path from 'path';
import { promisify } from 'util';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';

const execAsync = promisify(exec);

// NPM Output Interfaces
interface NpmAuditJson {
  metadata: {
    vulnerabilities: {
      info: number;
      low: number;
      moderate: number;
      high: number;
      critical: number;
      total: number;
    };
  };
  vulnerabilities: Record<
    string,
    {
      name: string;
      severity: string;
      via: Array<string> | Array<{ title: string; source: number; url: string }>;
      effects: Array<string>;
      range: string;
      nodes: Array<string>;
      fixAvailable: boolean | { name: string; version: string; isSemVerMajor: boolean };
    }
  >;
}

/* eslint-disable @typescript-eslint/naming-convention */
// Yarn Output Interfaces (NDJSON)
interface YarnAuditAdvisory {
  type: 'auditAdvisory';
  data: {
    resolution: { id: number; path: string };
    advisory: {
      items: Array<{
        id: number;
        url: string;
        title: string;
        severity: string;
        vulnerable_versions: string;
        patched_versions: string;
        recommendation: string;
        module_name: string;
      }>;
      module_name: string;
      title: string;
      severity: string;
      vulnerable_versions: string;
      patched_versions: string;
      recommendation: string;
      url: string;
    };
  };
}

interface YarnAuditSummary {
  type: 'auditSummary';
  data: {
    vulnerabilities: {
      info: number;
      low: number;
      moderate: number;
      high: number;
      critical: number;
    };
  };
}
/* eslint-enable @typescript-eslint/naming-convention */

// Union type including a catch-all for other line types to prevent "unnecessary condition" errors
type YarnAuditLine = YarnAuditAdvisory | YarnAuditSummary | { type: string };

export class NpmAuditAspect implements AuditAspect {
  public readonly id = 'npm-audit' as AspectId;
  public readonly name = 'NPM/Yarn Security Audit';

  public async run(context: AuditContext): Promise<AspectResult> {
    // 1. Determine where the lockfile is (sub-project or monorepo root)
    let auditRoot = context.projectRoot;
    let hasYarnLock = await context.fileExists('yarn.lock');
    let hasPackageLock = await context.fileExists('package-lock.json');
    let usedMonorepoRoot = false;

    // If no lockfiles in project root, and we are in a monorepo, check the root
    if (!hasYarnLock && !hasPackageLock && context.monorepoRoot) {
      try {
        await fs.access(path.join(context.monorepoRoot, 'yarn.lock'));
        hasYarnLock = true;
        auditRoot = context.monorepoRoot;
        usedMonorepoRoot = true;
      } catch {
        // No yarn.lock in root
      }

      if (!hasYarnLock) {
        try {
          await fs.access(path.join(context.monorepoRoot, 'package-lock.json'));
          hasPackageLock = true;
          auditRoot = context.monorepoRoot;
          usedMonorepoRoot = true;
        } catch {
          // No package-lock.json in root
        }
      }
    }

    if (!hasYarnLock && !hasPackageLock) {
      return this.reportMissingLockfile();
    }

    try {
      if (hasYarnLock) {
        return await this.runYarnAudit(auditRoot, usedMonorepoRoot);
      }
      return await this.runNpmAudit(auditRoot, usedMonorepoRoot);
    } catch (error) {
      return this.reportExecutionError(error);
    }
  }

  private reportMissingLockfile(): AspectResult {
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: 50,
      summary: 'No lockfile found.',
      details:
        'Neither package-lock.json nor yarn.lock was found. Security audit cannot be performed.',
      issues: [
        {
          severity: 'high',
          message: 'Missing lockfile',
          recommendation:
            'Commit a package-lock.json or yarn.lock file to ensure deterministic dependencies.',
        },
      ],
    };
  }

  private reportExecutionError(error: unknown): AspectResult {
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: 0,
      summary: 'Failed to run security audit.',
      details: `Error: ${(error as Error).message}`,
      issues: [
        {
          severity: 'critical',
          message: 'Could not execute security audit.',
          recommendation: 'Ensure npm/yarn is installed and lockfiles are valid.',
        },
      ],
    };
  }

  private async runYarnAudit(cwd: string, isMonorepoRoot: boolean): Promise<AspectResult> {
    let details = `Detected **yarn.lock**${isMonorepoRoot ? ' (in monorepo root)' : ''}. Running \`yarn audit\`...\n\n`;
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const { stdout } = (await execAsync('yarn audit --json', {
      encoding: 'utf8',
      cwd,
    }).catch((error: unknown) => {
      const executionError = error as { stdout?: string };
      if (executionError.stdout) return executionError;
      throw error;
    })) as { stdout: string };

    const lines = stdout.trim().split('\n');
    let vulnCounts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 };
    const advisories: Array<YarnAuditAdvisory['data']['advisory']> = [];

    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as YarnAuditLine;
        if (parsed.type === 'auditSummary') {
          vulnCounts = (parsed as YarnAuditSummary).data.vulnerabilities;
        } else if (parsed.type === 'auditAdvisory') {
          advisories.push((parsed as YarnAuditAdvisory).data.advisory);
        }
      } catch {
        // Ignore parse errors for incomplete lines
      }
    }

    const totalVulns =
      vulnCounts.critical +
      vulnCounts.high +
      vulnCounts.moderate +
      vulnCounts.low +
      vulnCounts.info;

    details += `**Summary:**\n`;
    details += `- Critical: ${vulnCounts.critical}\n`;
    details += `- High: ${vulnCounts.high}\n`;
    details += `- Moderate: ${vulnCounts.moderate}\n`;
    details += `- Low: ${vulnCounts.low}\n\n`;

    let summary = 'No vulnerabilities found.';
    if (totalVulns > 0) {
      summary = `Found ${totalVulns} vulnerabilities (${vulnCounts.critical} critical, ${vulnCounts.high} high).`;

      score -= vulnCounts.critical * 30;
      score -= vulnCounts.high * 15;
      score -= vulnCounts.moderate * 5;
      score -= vulnCounts.low;

      if (advisories.length > 0) {
        details += `### Vulnerability Details\n\n`;
        details += `| Package | Severity | Version Range | Advisory |\n`;
        details += `|---|---|---|---|\n`;

        for (const advisory of advisories) {
          details += `| \`${advisory.module_name}\` | **${advisory.severity.toUpperCase()}** | \`${advisory.vulnerable_versions}\` | ${advisory.title} |\n`;

          if (advisory.severity === 'critical' || advisory.severity === 'high') {
            const severityLevel: Severity = advisory.severity === 'critical' ? 'critical' : 'high';
            issues.push({
              severity: severityLevel,
              message: `[${advisory.severity.toUpperCase()}] Vulnerability in package '${advisory.module_name}'`,
              details: `Advisory: ${advisory.title}\nAffected versions: ${advisory.vulnerable_versions}\nRecommendation: ${advisory.recommendation}`,
              recommendation: `Run 'yarn audit fix' is not natively supported in v1. Try upgrading packages manually or use 'npm-audit-fix' tools.`,
            });
          }
        }
      }
    }

    if (score < 0) score = 0;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues,
    };
  }

  private async runNpmAudit(cwd: string, isMonorepoRoot: boolean): Promise<AspectResult> {
    let details = `Detected **package-lock.json**${isMonorepoRoot ? ' (in monorepo root)' : ''}. Running \`npm audit\`...\n\n`;
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const { stdout } = (await execAsync('npm audit --json', {
      encoding: 'utf8',
      cwd,
    }).catch((error: unknown) => {
      const executionError = error as { stdout?: string };
      if (executionError.stdout) return executionError;
      throw error;
    })) as { stdout: string };

    const auditResult = JSON.parse(stdout) as NpmAuditJson;
    const vulns = auditResult.metadata.vulnerabilities;

    details += `**Summary:**\n`;
    details += `- Critical: ${vulns.critical}\n`;
    details += `- High: ${vulns.high}\n`;
    details += `- Moderate: ${vulns.moderate}\n`;
    details += `- Low: ${vulns.low}\n\n`;

    let summary = 'No vulnerabilities found.';
    if (vulns.total > 0) {
      summary = `Found ${vulns.total} vulnerabilities (${vulns.critical} critical, ${vulns.high} high).`;

      score -= vulns.critical * 30;
      score -= vulns.high * 15;
      score -= vulns.moderate * 5;
      score -= vulns.low;

      const vulnList = Object.values(auditResult.vulnerabilities);

      if (vulnList.length > 0) {
        details += `### Vulnerability Details\n\n`;
        details += `| Package | Severity | Version Range | Advisory / Cause |\n`;
        details += `|---|---|---|---|\n`;

        for (const v of vulnList) {
          const viaInfo = Array.isArray(v.via)
            ? v.via.map((item) => (typeof item === 'string' ? item : item.title)).join(', ')
            : 'Unknown';

          details += `| \`${v.name}\` | **${v.severity.toUpperCase()}** | \`${v.range}\` | ${viaInfo} |\n`;

          if (v.severity === 'critical' || v.severity === 'high') {
            const severityLevel: Severity = v.severity === 'critical' ? 'critical' : 'high';
            issues.push({
              severity: severityLevel,
              message: `[${v.severity.toUpperCase()}] Vulnerability in package '${v.name}'`,
              details: `Advisory: ${viaInfo}\nAffected versions: ${v.range}\nFix available: ${v.fixAvailable ? 'Yes' : 'No'}`,
              recommendation:
                typeof v.fixAvailable === 'object'
                  ? `Update ${v.name} to ${v.fixAvailable.name} ${v.fixAvailable.version}`
                  : `Run 'npm audit fix' to attempt automatic resolution.`,
            });
          }
        }
      }
    }

    if (score < 0) score = 0;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues,
    };
  }
}
