import { exec } from 'child_process';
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

export class NpmAuditAspect implements AuditAspect {
  public readonly id = 'npm-audit' as AspectId;
  public readonly name = 'NPM Security Audit';

  public async run(_context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;
    let summary = 'No vulnerabilities found.';
    let details = '';

    try {
      // Run npm audit in JSON format
      // We accept failure (exit code 1) because npm audit exits with 1 if vulnerabilities are found
      const { stdout } = (await execAsync('npm audit --json', {
        encoding: 'utf8',
        cwd: _context.projectRoot, // Ensure we audit the target project, not the tool itself
      }).catch((error: unknown) => {
        const executionError = error as { stdout?: string };
        if (executionError.stdout) return executionError; // Return stdout even if command failed (vulnerabilities found)
        throw error;
      })) as { stdout: string };

      const auditResult = JSON.parse(stdout) as NpmAuditJson;
      const vulns = auditResult.metadata.vulnerabilities;

      details += `**Summary:**\n`;
      details += `- Critical: ${vulns.critical}\n`;
      details += `- High: ${vulns.high}\n`;
      details += `- Moderate: ${vulns.moderate}\n`;
      details += `- Low: ${vulns.low}\n\n`;

      if (vulns.total > 0) {
        summary = `Found ${vulns.total} vulnerabilities (${vulns.critical} critical, ${vulns.high} high).`;

        // Deduction logic
        score -= vulns.critical * 30;
        score -= vulns.high * 15;
        score -= vulns.moderate * 5;
        score -= vulns.low;

        // Iterate over specific vulnerabilities for detailed reporting
        const vulnList = Object.values(auditResult.vulnerabilities);

        // Add a table of all vulnerabilities to details
        if (vulnList.length > 0) {
          details += `### Vulnerability Details\n\n`;
          details += `| Package | Severity | Version Range | Advisory / Cause |\n`;
          details += `|---|---|---|---|\n`;

          for (const v of vulnList) {
            const viaInfo = Array.isArray(v.via)
              ? v.via.map((item) => (typeof item === 'string' ? item : item.title)).join(', ')
              : 'Unknown';

            details += `| \`${v.name}\` | **${v.severity.toUpperCase()}** | \`${v.range}\` | ${viaInfo} |\n`;

            // Create specific audit issues for High and Critical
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
    } catch (error) {
      // If npm audit fails completely (e.g. no network, invalid project)
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Failed to run npm audit.',
        details: `Error: ${(error as Error).message}`,
        issues: [
          {
            severity: 'critical',
            message: 'Could not execute npm audit.',
            recommendation: 'Ensure npm is installed and the project has a package-lock.json.',
          },
        ],
      };
    }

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
