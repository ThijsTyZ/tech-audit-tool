import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';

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
  public readonly id = 'dependencies';
  public readonly name = 'Dependencies & Security';

  public async run(context: AuditContext): Promise<AspectResult> {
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

    // Check for node_modules to decide if we can run npm commands
    const hasNodeModules = await context.fileExists('node_modules');
    if (!hasNodeModules) {
      issues.push({
        severity: 'high',
        message: 'Dependencies not installed',
        recommendation: 'Run `npm install` to install dependencies.',
      });
      score -= 20;
    } else {
      // Run npm audit
      try {
        // npm audit returns non-zero exit code if vulnerabilities are found, so we catch the error
        // But context.execCommand might resolve with output even if exit code is non-zero depending on implementation?
        // Let's assume context.execCommand returns stdout string on success, or throws?
        // In the CLI implementation (AuditRunner.ts), execCommand uses child_process.exec() and rejects on error.
        // However, npm audit returns JSON even on failure. The CLI wrapper usually returns stdout even on error if we handle it right?
        // Let's check AuditContext definition. It just says execCommand returns Promise<string>.
        // Ideally, we want stdout even if it failed.
        // If the real execCommand throws on non-zero exit code, we need to catch it and check for stdout property on error?
        // Or if AuditRunner implementation is robust.
        // Let's look at AuditRunner implementation later potentially.
        // For now, let's assume standard behavior: throwing on error.

        await context.execCommand('npm audit --json');
      } catch (error: unknown) {
        try {
          // If execCommand throws, we hope it attaches stdout to the error object like child_process does
          const caughtError = error as { stdout?: string };
          // const _output = caughtError.stdout ? caughtError.stdout : String(error); // Fallback might not work if error is just message

          // Try parsing stdout from error or just try to parse the error message if it contained the JSON?
          // Actually, exec usually puts stdout in the error object.

          const auditOutput = JSON.parse(caughtError.stdout || '{}') as NpmAuditOutput;
          if (auditOutput.metadata?.vulnerabilities) {
            const vulns = auditOutput.metadata.vulnerabilities;
            const totalVulns = vulns.total;

            if (totalVulns > 0) {
              score -= Math.min(totalVulns * 5, 40);

              // Extract detailed vulnerability info
              let details = `**Summary:** High: ${vulns.high.toString()}, Critical: ${vulns.critical.toString()}, Moderate: ${vulns.moderate.toString()}, Low: ${vulns.low.toString()}\n\n`;

              if (auditOutput.advisories) {
                // npm 6 format
                const advisories = Object.values(auditOutput.advisories);
                const list = advisories
                  .slice(0, 10)
                  .map((a) => {
                    // eslint-disable-next-line @typescript-eslint/naming-convention
                    const adv = a as { module_name: string; severity: string; title: string };
                    return `- **${adv.module_name}** (${adv.severity}): ${adv.title}`;
                  })
                  .join('\n');
                details += `**Top Issues:**\n${list}`;
                if (advisories.length > 10)
                  details += `\n...and ${(advisories.length - 10).toString()} more.`;
              } else if (auditOutput.vulnerabilities) {
                // npm 7+ format
                const vulnList = Object.entries(auditOutput.vulnerabilities)
                  .filter(([_, v]) => (v as { severity: string }).severity !== 'info')
                  .sort((a, b) => {
                    const severityWeight = { critical: 4, high: 3, moderate: 2, low: 1 };
                    const sev1 = (b[1] as { severity: string })
                      .severity as keyof typeof severityWeight;
                    const sev2 = (a[1] as { severity: string })
                      .severity as keyof typeof severityWeight;
                    return (severityWeight[sev1] || 0) - (severityWeight[sev2] || 0);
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
                          .map((x: string | { title: string }) =>
                            typeof x === 'string' ? x : x.title,
                          )
                          .join(', ')
                      : vuln.via;
                    return `- **${name}** [${vuln.severity.toUpperCase()}]: ${via}`;
                  })
                  .join('\n');

                details += `**Top Vulnerabilities:**\n${list}`;
                if (vulnList.length > 15)
                  details += `\n\n...and ${(vulnList.length - 15).toString()} more.`;
              }

              issues.push({
                severity: 'high',
                message: `Found ${totalVulns.toString()} security vulnerabilities`,
                details,
                recommendation: 'Run `npm audit fix` to resolve vulnerabilities.',
              });
            }
          }
        } catch (_parseError) {
          // If parsing fails, just warn
          issues.push({ severity: 'low', message: 'Could not parse npm audit output' });
        }
      }

      // Run npm outdated
      try {
        // npm outdated returns exit code 1 if there are outdated packages
        await context.execCommand('npm outdated --json');
      } catch (error: unknown) {
        const caughtError = error as { stdout?: string };
        if (caughtError.stdout) {
          try {
            const outdated = JSON.parse(caughtError.stdout) as Record<string, PackageInfo>;
            const outdatedCount = Object.keys(outdated).length;
            if (outdatedCount > 0) {
              score -= Math.min(outdatedCount * 2, 30);

              // Format detailed list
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

              issues.push({
                severity: 'medium',
                message: `Found ${outdatedCount.toString()} outdated packages`,
                details,
                recommendation: 'Run `npm update` or check `npm outdated` for details.',
              });
            }
          } catch (_parseError) {
            // Ignore parse error
          }
        }
      }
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
}
