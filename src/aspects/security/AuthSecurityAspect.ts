import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';

interface SecurityPattern {
  readonly name: string;
  readonly regex: RegExp;
  readonly severity: Severity;
  readonly recommendation: string;
  readonly scoreDeduction: number;
}

const authPatterns: ReadonlyArray<SecurityPattern> = [
  {
    name: 'jwt.decode() without verification',
    regex: /jwt\.decode\s*\(/,
    severity: 'critical',
    recommendation:
      'Use jwt.verify() instead of jwt.decode(). decode() does not validate the signature, allowing token forgery.',
    scoreDeduction: 15,
  },
  {
    name: 'CORS wildcard origin',
    regex: /origin\s*:\s*['"]\*['"]/,
    severity: 'high',
    recommendation:
      'Avoid using wildcard (*) CORS origin in production. Specify allowed origins explicitly to prevent unauthorized cross-origin requests.',
    scoreDeduction: 8,
  },
];

function checkDependencies(
  packageJson: Record<string, unknown>,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const allDependencies = {
    ...(packageJson['dependencies'] as Record<string, string> | undefined),
    ...(packageJson['devDependencies'] as Record<string, string> | undefined),
  };

  const hasExpress =
    'express' in allDependencies ||
    'fastify' in allDependencies ||
    '@nestjs/core' in allDependencies;

  if (hasExpress) {
    if (
      !('express-rate-limit' in allDependencies) &&
      !('@nestjs/throttler' in allDependencies) &&
      !('rate-limiter-flexible' in allDependencies)
    ) {
      findings.push({
        issue: {
          severity: 'medium',
          message: 'No rate limiting library detected',
          recommendation:
            'Add rate limiting to prevent brute force and DDoS attacks. Consider express-rate-limit, @nestjs/throttler, or rate-limiter-flexible.',
        },
        deduction: 5,
      });
    }

    if (!('helmet' in allDependencies)) {
      findings.push({
        issue: {
          severity: 'medium',
          message: 'No security headers library (helmet) detected',
          recommendation:
            'Add helmet to set security headers (CSP, HSTS, X-Frame-Options, etc.) automatically.',
        },
        deduction: 5,
      });
    }
  }

  return findings;
}

function scanFileForAuthIssues(
  content: string,
  file: string,
  projectRoot: string,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const lines = content.split('\n');
  const relativePath = toRelativePosixPath(file, projectRoot);

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }

    for (const pattern of authPatterns) {
      if (pattern.regex.test(trimmed)) {
        findings.push({
          issue: {
            severity: pattern.severity,
            message: `${pattern.name} detected`,
            filePath: relativePath,
            line: index + 1,
            snippet: trimmed.slice(0, 120),
            recommendation: pattern.recommendation,
          },
          deduction: pattern.scoreDeduction,
        });
      }
    }
  }

  // File-level CORS check: credentials with wildcard origin
  const hasCorsImport = /cors/i.test(content);
  if (
    hasCorsImport &&
    /credentials\s*:\s*true/.test(content) &&
    /origin\s*:\s*['"]\*['"]/.test(content)
  ) {
    findings.push({
      issue: {
        severity: 'high',
        message: 'CORS with credentials and wildcard origin detected',
        filePath: relativePath,
        recommendation:
          'When using credentials with CORS, you must specify exact origins. Wildcard (*) is not allowed with credentials by the CORS spec.',
      },
      deduction: 10,
    });
  }

  return findings;
}

export class AuthSecurityAspect implements AuditAspect {
  public readonly id = 'auth-security' as AspectId;
  public readonly name = 'Authentication & Authorization Security';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Check package.json for missing security dependencies
    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as Record<string, unknown>;
      const depFindings = checkDependencies(packageJson);
      for (const { issue, deduction } of depFindings) {
        score -= deduction;
        issues.push(issue);
      }
    } catch {
      // No package.json or invalid
    }

    // Scan source files
    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        const findings = scanFileForAuthIssues(content, file, context.projectRoot);
        for (const { issue, deduction } of findings) {
          score -= deduction;
          issues.push(issue);
        }
      } catch {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} authentication/authorization security issue(s).`
          : 'No authentication security issues found.',
      details: `Scanned ${sourceFiles.length.toString()} files for auth security patterns (JWT handling, CORS, rate limiting, security headers).`,
      issues,
    };
  }
}
