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
  /**
   * Tests the line with the text of its string literals removed (template interpolations
   * kept), so a message that merely mentions "email" is not taken for logged PII.
   */
  readonly isMatchedOnCodeOnly?: boolean;
  /** Not reported when the line only runs with consent (see `isConsentGuarded`). */
  readonly isSkippedWhenConsentChecked?: boolean;
}

/** Lines above a tracking call or cookie write searched for a consent guard. */
const consentLookbackLines = 4;
/** A string literal or template literal, whichever starts first. */
const stringLiteralPattern = /`(?:\\.|[^`\\])*`|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g;
const templateInterpolationPattern = /\$\{[^}]*\}/g;
const computedPropertyOpeningPattern = /\[\s*$/;
const computedPropertyClosingPattern = /^\s*\]/;
/** The start of a negated `if` condition. */
const negatedConditionStartPattern = /\bif\s*\(\s*!/i;
/** The closing parenthesis of a condition, followed by a return (optionally inside a block). */
const conditionReturnPattern = /\)\s*(?:\{\s*)?return\b/i;
/** An `if` whose condition checks consent without negating it. */
const consentConditionPattern = /\bif\s*\(\s*[^!\s].*consent/i;
/** `hasConsent() && gtag(...)` or `consent ? gtag(...) : ...` on the call's own line. */
const consentInlineGuardPattern = /consent\w*(?:\([^)]*\))?\s*(?:&&|\?)/i;

/**
 * Removes the text of string literals while keeping what is code: template interpolations and
 * computed property names (`user["email"]`), so a message that merely mentions "email" is not
 * taken for logged PII but `user["email"]` still is.
 */
function stripStringLiteralText(line: string): string {
  return line.replaceAll(stringLiteralPattern, (literal: string, offset: number) => {
    if (literal.startsWith('`')) {
      return `\`${(literal.match(templateInterpolationPattern) ?? []).join('')}\``;
    }
    const isComputedProperty =
      computedPropertyOpeningPattern.test(line.slice(0, offset)) &&
      computedPropertyClosingPattern.test(line.slice(offset + literal.length));
    return isComputedProperty ? literal : "''";
  });
}

/** Whether the braced block a consent condition opens on `conditionIndex` is still open at `index`. */
function isInsideConditionBlock(
  lines: ReadonlyArray<string>,
  conditionIndex: number,
  index: number,
): boolean {
  if (!(lines[conditionIndex] ?? '').includes('{')) return index === conditionIndex + 1;
  let depth = 0;
  for (const line of lines.slice(conditionIndex, index)) {
    for (const character of line) {
      if (character === '{') depth++;
      if (character === '}') depth--;
      if (character === '}' && depth <= 0) return false;
    }
  }
  return depth > 0;
}

/**
 * An early return when consent is missing, guarding a call: everything after the guard runs
 * with consent. Checked in steps instead of one regex, which backtracked quadratically on
 * lines with many "consent" occurrences. The first negated condition leaves the longest rest of
 * the line, so a later one can only match when the first one does.
 */
function isConsentEarlyReturn(line: string): boolean {
  const conditionStart = negatedConditionStartPattern.exec(line);
  if (conditionStart === null) return false;
  const afterConditionStart = line.slice(conditionStart.index + conditionStart[0].length);
  const consentIndex = afterConditionStart.toLowerCase().indexOf('consent');
  if (consentIndex === -1) return false;
  return conditionReturnPattern.test(afterConditionStart.slice(consentIndex + 'consent'.length));
}

/**
 * Whether the tracking call or cookie write on `index` only runs with consent: it is guarded on
 * its own line, sits inside a block opened by a positive consent condition, or follows an early
 * return when consent is missing. A mere mention of consent (an import, a comment, a variable)
 * does not count.
 */
function isConsentGuarded(lines: ReadonlyArray<string>, index: number): boolean {
  const line = lines[index] ?? '';
  if (consentInlineGuardPattern.test(line) || consentConditionPattern.test(line)) return true;
  for (
    let lineIndex = index - 1;
    lineIndex >= Math.max(0, index - consentLookbackLines);
    lineIndex--
  ) {
    const previous = (lines[lineIndex] ?? '').trim();
    if (previous.startsWith('//')) continue;
    if (isConsentEarlyReturn(previous)) return true;
    if (consentConditionPattern.test(previous) && isInsideConditionBlock(lines, lineIndex, index)) {
      return true;
    }
  }
  return false;
}

const privacyPatterns: ReadonlyArray<PrivacyPattern> = [
  {
    name: 'PII in console.log',
    regex:
      /console\.(?:log|info|debug|warn|error)\s*\(.*(?:email|password|ssn|creditCard|credit_card|phone|phoneNumber|phone_number|socialSecurity|dateOfBirth|date_of_birth)/i,
    isMatchedOnCodeOnly: true,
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
    isSkippedWhenConsentChecked: true,
    severity: 'medium',
    recommendation:
      'Ensure tracking/analytics calls are gated behind user consent. Check for consent management before sending analytics events.',
    scoreDeduction: 5,
  },
  {
    name: 'Cookie set without consent',
    regex: /document\.cookie\s*=/,
    isSkippedWhenConsentChecked: true,
    severity: 'medium',
    recommendation:
      'Check for user consent before setting cookies, especially for tracking purposes. Use a cookie consent library.',
    scoreDeduction: 5,
  },
  {
    name: 'PII in error messages',
    regex:
      /(?:throw\s+new\s+Error|reject)\s*\(.*(?:email|password|phone|ssn|creditCard|credit_card)/i,
    isMatchedOnCodeOnly: true,
    severity: 'medium',
    recommendation:
      'Avoid including PII in error messages. Use generic error messages and log details separately with PII redaction.',
    scoreDeduction: 5,
  },
  {
    name: 'Unencrypted password handling',
    regex: /password\s*[=:]\s*(?:req\.|request\.|body\.|params\.|query\.)/i,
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

    const codeOnly = stripStringLiteralText(trimmed);
    for (const pattern of privacyPatterns) {
      const target = pattern.isMatchedOnCodeOnly === true ? codeOnly : trimmed;
      if (!pattern.regex.test(target)) continue;
      if (pattern.isSkippedWhenConsentChecked === true && isConsentGuarded(lines, index)) {
        continue;
      }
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
