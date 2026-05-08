import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';

function detectDirectDataExposure(
  content: string,
  filePath: string,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

    // Check for database queries without tenant/user scoping
    if (/\.find\s*\(\s*\{\s*\}/.test(trimmed) || /\.findAll\s*\(\s*\)/.test(trimmed)) {
      findings.push({
        issue: {
          severity: 'medium',
          message: 'Database query without filtering',
          filePath,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          recommendation:
            'Database queries without filters may expose data across tenants. Add user/tenant scoping to all queries.',
        },
        deduction: 5,
      });
    }

    // Check for missing data deletion endpoints pattern
    if (/(?:router|app)\.(?:delete|del)\s*\(\s*['"].*(?:user|account|profile)/i.test(trimmed)) {
      // This is good - we see a delete endpoint
    }
  }

  return findings;
}

export class DataFlowAspect implements AuditAspect {
  public readonly id = 'data-flow' as AspectId;
  public readonly name = 'Data Flow Analysis';
  public readonly aiMode = 'optional' as const;

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    // Check for delete endpoints
    let hasDeleteEndpoint = false;
    let hasUserRoutes = false;

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);

        const dataFindings = detectDirectDataExposure(content, relativePath);
        for (const { issue, deduction } of dataFindings) {
          score -= deduction;
          issues.push(issue);
        }

        if (/(?:router|app)\.(?:delete|del)\s*\(/i.test(content)) {
          hasDeleteEndpoint = true;
        }
        if (
          /(?:router|app)\.(?:get|post|put|patch)\s*\(\s*['"].*(?:user|account|profile)/i.test(
            content,
          )
        ) {
          hasUserRoutes = true;
        }
      } catch {
        // Ignore read errors
      }
    }

    // If there are user routes but no delete endpoints, flag it
    if (hasUserRoutes && !hasDeleteEndpoint) {
      issues.push({
        severity: 'medium',
        message: 'No data deletion endpoints detected for user data',
        recommendation:
          'GDPR requires the right to erasure. Add DELETE endpoints for user data to comply with data protection regulations.',
      });
      score -= 8;
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} data flow issue(s).`
          : 'No data flow issues detected.',
      details: `Scanned ${sourceFiles.length.toString()} files for data flow patterns (unscoped queries, missing deletion endpoints).`,
      issues,
    };
  }
}
