import { exec } from 'child_process';
import { promisify } from 'util';
import { AuditAspect, AuditContext, AspectResult, AuditIssue } from '../types';

const execAsync = promisify(exec);

export class DependenciesAspect implements AuditAspect {
  id = 'dependencies';
  name = 'Dependencies & Security';

  async run(context: AuditContext): Promise<AspectResult> {
    const issues: AuditIssue[] = [];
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
        issues: [{ severity: 'critical', message: 'Missing package.json' }]
      };
    }

    // Check for node_modules to decide if we can run npm commands
    const hasNodeModules = await context.fileExists('node_modules');
    if (!hasNodeModules) {
      issues.push({
        severity: 'high',
        message: 'Dependencies not installed',
        recommendation: 'Run `npm install` to install dependencies.'
      });
      score -= 20;
    } else {
      // Run npm audit
      try {
        // npm audit returns non-zero exit code if vulnerabilities are found, so we catch the error
        await execAsync('npm audit --json', { cwd: context.projectRoot });
      } catch (error: any) {
        try {
            const auditOutput = JSON.parse(error.stdout);
            if (auditOutput.metadata && auditOutput.metadata.vulnerabilities) {
                const vulns = auditOutput.metadata.vulnerabilities;
                const totalVulns = vulns.total || 0;
                
                if (totalVulns > 0) {
                    score -= Math.min(totalVulns * 5, 40);
                    
                    // Extract detailed vulnerability info
                    let details = `**Summary:** High: ${vulns.high}, Critical: ${vulns.critical}, Moderate: ${vulns.moderate}, Low: ${vulns.low}\n\n`;
                    
                    if (auditOutput.advisories) {
                        // npm 6 format
                        const advisories = Object.values(auditOutput.advisories) as any[];
                        const list = advisories.slice(0, 10).map(a => `- **${a.module_name}** (${a.severity}): ${a.title}`).join('\n');
                        details += `**Top Issues:**\n${list}`;
                        if (advisories.length > 10) details += `\n...and ${advisories.length - 10} more.`;
                    } else if (auditOutput.vulnerabilities) {
                        // npm 7+ format
                        const vulnList = Object.entries(auditOutput.vulnerabilities)
                            .filter(([_, v]: [string, any]) => v.severity !== 'info')
                            .sort((a: any, b: any) => {
                                const severityWeight = { critical: 4, high: 3, moderate: 2, low: 1 };
                                return (severityWeight[b[1].severity as keyof typeof severityWeight] || 0) - (severityWeight[a[1].severity as keyof typeof severityWeight] || 0);
                            });
                            
                        const list = vulnList.slice(0, 15).map(([name, v]: [string, any]) => {
                            const via = Array.isArray(v.via) ? v.via.map((x: any) => typeof x === 'string' ? x : x.title).join(', ') : v.via;
                            return `- **${name}** [${v.severity.toUpperCase()}]: ${via}`;
                        }).join('\n');
                        
                        details += `**Top Vulnerabilities:**\n${list}`;
                        if (vulnList.length > 15) details += `\n\n...and ${vulnList.length - 15} more.`;
                    }

                    issues.push({
                        severity: 'high',
                        message: `Found ${totalVulns} security vulnerabilities`,
                        details: details,
                        recommendation: 'Run `npm audit fix` to resolve vulnerabilities.'
                    });
                }
            }
        } catch (parseError) {
            // If parsing fails, just warn
            issues.push({ severity: 'low', message: 'Could not parse npm audit output' });
        }
      }

      // Run npm outdated
      try {
        // npm outdated returns exit code 1 if there are outdated packages
        await execAsync('npm outdated --json', { cwd: context.projectRoot });
      } catch (error: any) {
         if (error.stdout) {
             try {
                 const outdated = JSON.parse(error.stdout);
                 const outdatedCount = Object.keys(outdated).length;
                 if (outdatedCount > 0) {
                     score -= Math.min(outdatedCount * 2, 30);
                     
                     // Format detailed list
                     const list = Object.entries(outdated)
                        .map(([name, info]: [string, any]) => `- **${name}**: ${info.current} -> ${info.latest} (Wanted: ${info.wanted})`)
                        .slice(0, 20)
                        .join('\n');
                     
                     let details = `**Top Outdated Packages:**\n${list}`;
                     if (outdatedCount > 20) {
                         details += `\n\n...and ${outdatedCount - 20} more.`;
                     }

                     issues.push({
                         severity: 'medium',
                         message: `Found ${outdatedCount} outdated packages`,
                         details: details,
                         recommendation: 'Run `npm update` or check `npm outdated` for details.'
                     });
                 }
             } catch (parseError) {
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
      issues
    };
  }
}
