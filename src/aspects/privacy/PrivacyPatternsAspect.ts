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

interface PrivacyPattern {
  readonly name: string;
  readonly regex: RegExp;
  readonly severity: Severity;
  readonly recommendation: string;
  readonly scoreDeduction: number;
}

const privacyPatterns: ReadonlyArray<PrivacyPattern> = [
  {
    name: 'PII in console.log',
    regex:
      /console\.(?:log|info|debug|warn|error)\s*\(.*(?:email|password|ssn|creditCard|credit_card|phone|phoneNumber|phone_number|socialSecurity|dateOfBirth|date_of_birth)/i,
    severity: 'high',
    recommendation:
      'Never log personally identifiable information (PII). Remove PII from log statements or use a structured logger with PII redaction.',
    scoreDeduction: 8,
  },
  {
    name: 'Sensitive data in localStorage',
    regex:
      /localStorage\.setItem\s*\(\s*['"](?:user|email|profile|password|ssn|phone|address|creditCard|credit_card|personalInfo|personal_info)['"]/i,
    severity: 'high',
    recommendation:
      'Do not store sensitive user data in localStorage. Use secure server-side storage or encrypted client-side storage.',
    scoreDeduction: 8,
  },
  {
    name: 'Tracking without consent check',
    regex:
      /(?:ga\s*\(|gtag\s*\(|fbq\s*\(|_paq\.push\s*\(|analytics\.track\s*\(|mixpanel\.track\s*\()/,
    severity: 'medium',
    recommendation:
      'Ensure tracking/analytics calls are gated behind user consent. Check for consent management before sending analytics events.',
    scoreDeduction: 5,
  },
  {
    name: 'Cookie set without consent',
    regex: /document\.cookie\s*=/,
    severity: 'medium',
    recommendation:
      'Check for user consent before setting cookies, especially for tracking purposes. Use a cookie consent library.',
    scoreDeduction: 5,
  },
  {
    name: 'PII in error messages',
    regex:
      /(?:throw\s+new\s+Error|reject)\s*\(.*(?:email|password|phone|ssn|creditCard|credit_card)/i,
    severity: 'medium',
    recommendation:
      'Avoid including PII in error messages. Use generic error messages and log details separately with PII redaction.',
    scoreDeduction: 5,
  },
  {
    name: 'Unencrypted password handling',
    regex: /password\s*(?:=|:)\s*(?:req\.|request\.|body\.|params\.|query\.)/i,
    severity: 'medium',
    recommendation:
      'Ensure passwords are hashed (bcrypt, argon2) before storage. Never store or transmit plain-text passwords.',
    scoreDeduction: 5,
  },
];

function scanFileForPrivacy(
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

    for (const pattern of privacyPatterns) {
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

  return findings;
}

export class PrivacyPatternsAspect implements AuditAspect {
  public readonly id = 'privacy-patterns' as AspectId;
  public readonly name = 'Privacy & Data Protection Patterns';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        const findings = scanFileForPrivacy(content, file, context.projectRoot);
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
          ? `Found ${issues.length.toString()} privacy/data protection issue(s).`
          : 'No privacy issues detected.',
      details: `Scanned ${sourceFiles.length.toString()} files for privacy patterns (PII in logs, sensitive data storage, tracking consent, password handling).`,
      issues,
    };
  }
}
