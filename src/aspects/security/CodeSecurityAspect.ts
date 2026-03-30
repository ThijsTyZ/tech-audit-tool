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

const securityPatterns: ReadonlyArray<SecurityPattern> = [
  {
    name: 'exec() with string interpolation',
    regex: /(?<!\.)\bexec\s*\(\s*(`[^`]*\$\{|['"][^'"]*\+)/,
    severity: 'high',
    recommendation:
      'Use execFile() or execFileSync() instead of exec() with string interpolation to prevent command injection. execFile() does not spawn a shell and handles arguments safely.',
    scoreDeduction: 10,
  },
  {
    name: 'exec() with variable argument',
    regex: /(?<!\.)\bexec\s*\(\s*[a-zA-Z_$][a-zA-Z0-9_$]*(?:\s*[,)])/,
    severity: 'medium',
    recommendation:
      'Prefer execFile() over exec() when passing commands as variables. exec() spawns a shell and is vulnerable to command injection if the variable contains user input.',
    scoreDeduction: 5,
  },
  {
    name: 'child_process.exec() usage',
    regex: /(?:child_process|childProcess)\.exec\s*\(/,
    severity: 'high',
    recommendation:
      'Use execFile() or execFileSync() instead of child_process.exec() to prevent command injection. exec() spawns a shell and is vulnerable if arguments contain user input.',
    scoreDeduction: 10,
  },
  {
    name: 'eval() usage',
    regex: /\beval\s*\(/,
    severity: 'critical',
    recommendation:
      'Never use eval(). It executes arbitrary code and is a major security risk. Use JSON.parse() for JSON data, or refactor to avoid dynamic code execution.',
    scoreDeduction: 15,
  },
  {
    name: 'Function() constructor',
    regex: /new\s+Function\s*\(/,
    severity: 'critical',
    recommendation:
      'The Function() constructor is equivalent to eval() and should be avoided. Refactor to use static function definitions or safe alternatives.',
    scoreDeduction: 15,
  },
  {
    name: 'innerHTML assignment',
    regex: /\.innerHTML\s*\+?=(?!=)/,
    severity: 'high',
    recommendation:
      'Avoid direct innerHTML assignments as they can lead to XSS vulnerabilities. Use textContent for plain text, or use a sanitization library (like DOMPurify) for HTML content.',
    scoreDeduction: 8,
  },
  {
    name: 'document.write() usage',
    regex: /document\.write\s*\(/,
    severity: 'high',
    recommendation:
      'Avoid document.write() as it can overwrite the entire page and is vulnerable to XSS. Use DOM manipulation methods instead.',
    scoreDeduction: 8,
  },
  {
    name: 'outerHTML assignment',
    regex: /\.outerHTML\s*\+?=(?!=)/,
    severity: 'high',
    recommendation:
      'Avoid direct outerHTML assignments as they can lead to XSS vulnerabilities. Use DOM manipulation methods instead.',
    scoreDeduction: 8,
  },
  {
    name: 'Unparameterized SQL query',
    regex: /(?:query|execute|run)\s*\(\s*(`[^`]*\$\{|['"][^'"]*\+)/,
    severity: 'critical',
    recommendation:
      'Use parameterized queries or prepared statements instead of string interpolation in SQL queries to prevent SQL injection.',
    scoreDeduction: 15,
  },
  {
    name: 'crypto.createHash with MD5 or SHA1',
    regex: /createHash\s*\(\s*['"](?:md5|sha1)['"]\s*\)/,
    severity: 'medium',
    recommendation:
      'MD5 and SHA1 are cryptographically broken. Use SHA-256 or stronger hash algorithms for security-sensitive operations.',
    scoreDeduction: 5,
  },
  {
    name: 'Disabled TLS certificate validation',
    regex: /NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]0['"]/,
    severity: 'high',
    recommendation:
      'Never disable TLS certificate validation in production. This makes the application vulnerable to man-in-the-middle attacks.',
    scoreDeduction: 10,
  },
  {
    name: 'Disabled TLS via rejectUnauthorized',
    regex: /rejectUnauthorized\s*:\s*false/,
    severity: 'high',
    recommendation:
      'Setting rejectUnauthorized to false disables TLS certificate verification. This should never be used in production.',
    scoreDeduction: 10,
  },
  {
    name: 'dangerouslySetInnerHTML usage',
    regex: /dangerouslySetInnerHTML\s*=\s*\{/,
    severity: 'high',
    recommendation:
      'Avoid dangerouslySetInnerHTML as it can lead to XSS vulnerabilities. Use a sanitization library (like DOMPurify) to sanitize HTML before rendering, or use safe React APIs instead.',
    scoreDeduction: 8,
  },
  {
    name: 'setTimeout() with string argument',
    regex: /(?<![.\w])(?:window\.|globalThis\.)?setTimeout\s*\(\s*['"`]/,
    severity: 'high',
    recommendation:
      'Passing a string to setTimeout() causes implicit eval() and is a security risk. Pass a function reference instead: setTimeout(() => { ... }, delay).',
    scoreDeduction: 10,
  },
  {
    name: 'setInterval() with string argument',
    regex: /(?<![.\w])(?:window\.|globalThis\.)?setInterval\s*\(\s*['"`]/,
    severity: 'high',
    recommendation:
      'Passing a string to setInterval() causes implicit eval() and is a security risk. Pass a function reference instead: setInterval(() => { ... }, interval).',
    scoreDeduction: 10,
  },
  {
    name: 'Unsafe window.location assignment',
    regex: /window\.location(?:\.href)?\s*=(?!=)/,
    severity: 'medium',
    recommendation:
      'Direct window.location assignments with dynamic values can lead to open redirect vulnerabilities. Validate and sanitize URLs before assigning them to window.location.',
    scoreDeduction: 5,
  },
  {
    name: 'postMessage without target origin',
    regex: /\.postMessage\s*\([^,)]+,\s*['"`]\*['"`]\s*\)/,
    severity: 'high',
    recommendation:
      "Using '*' as the target origin in postMessage allows any window to receive the message. Specify the exact target origin to prevent data leakage to untrusted origins.",
    scoreDeduction: 8,
  },
];

const propertyDefinitionPattern =
  /^\s*(?:regex|pattern|name|recommendation|message|description)\s*:\s*(.+)/;

function shouldSkipLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
    return true;
  }
  // Skip object property definition lines only when value is a safe literal (string, regex, number)
  const propertyMatch = propertyDefinitionPattern.exec(line);
  if (propertyMatch?.[1]) {
    const value = propertyMatch[1].trim();
    return /^['"`/\d]/.test(value);
  }
  return false;
}

interface SecurityFinding {
  readonly issue: AuditIssue;
  readonly deduction: number;
}

function scanLineForPatterns(
  line: string,
  index: number,
  relativePath: string,
): ReadonlyArray<SecurityFinding> {
  const findings: Array<SecurityFinding> = [];
  for (const pattern of securityPatterns) {
    if (pattern.regex.test(line)) {
      findings.push({
        issue: {
          severity: pattern.severity,
          message: `${pattern.name} detected`,
          filePath: relativePath,
          line: index + 1,
          snippet: line.trim().slice(0, 120),
          recommendation: pattern.recommendation,
        },
        deduction: pattern.scoreDeduction,
      });
    }
  }
  return findings;
}

const targetBlankRegex = /target\s*=\s*['"]_blank['"]/g;

function scanForTargetBlankIssues(
  content: string,
  relativePath: string,
): ReadonlyArray<SecurityFinding> {
  const findings: Array<SecurityFinding> = [];
  let match: RegExpExecArray | null = targetBlankRegex.exec(content);

  while (match !== null) {
    const matchIndex = match.index;
    const tagStart = content.lastIndexOf('<', matchIndex);
    const tagEnd = content.indexOf('>', matchIndex);
    if (tagStart !== -1 && tagEnd !== -1) {
      const tagContent = content.slice(tagStart, tagEnd + 1);
      if (!tagContent.includes('noopener')) {
        const lineNumber = content.slice(0, matchIndex).split('\n').length;
        const line = content.split('\n')[lineNumber - 1] ?? '';
        findings.push({
          issue: {
            severity: 'low',
            message: 'target="_blank" without rel="noopener" detected',
            filePath: relativePath,
            line: lineNumber,
            snippet: line.trim().slice(0, 120),
            recommendation:
              'Links with target="_blank" without rel="noopener" can allow the opened page to access window.opener. Add rel="noopener noreferrer" to prevent this.',
          },
          deduction: 3,
        });
      }
    }
    match = targetBlankRegex.exec(content);
  }

  return findings;
}

function processFileForSecurity(
  content: string,
  file: string,
  projectRoot: string,
): ReadonlyArray<SecurityFinding> {
  const findings: Array<SecurityFinding> = [];
  const lines = content.split('\n');
  const relativePath = toRelativePosixPath(file, projectRoot);
  let inBlockComment = false;

  for (const [index, line] of lines.entries()) {
    if (!line || line.length > 500) continue;
    const trimmed = line.trim();
    if (trimmed.includes('/*') && !trimmed.includes('*/')) inBlockComment = true;

    const wasInBlockComment = inBlockComment;
    if (inBlockComment && trimmed.includes('*/')) inBlockComment = false;

    if (wasInBlockComment) continue;
    if (shouldSkipLine(line)) continue;

    findings.push(...scanLineForPatterns(line, index, relativePath));
  }

  findings.push(...scanForTargetBlankIssues(content, relativePath));

  return findings;
}

export class CodeSecurityAspect implements AuditAspect {
  public readonly id = 'code-security' as AspectId;
  public readonly name = 'Code Security Patterns';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPrMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        const findings = processFileForSecurity(content, file, context.projectRoot);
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
          ? `Found ${issues.length.toString()} code security issue(s).`
          : 'No code security issues found.',
      details: `Scanned ${sourceFiles.length.toString()} files for dangerous patterns (exec, eval, innerHTML, dangerouslySetInnerHTML, setTimeout/setInterval strings, document.write, window.location, postMessage, target="_blank", SQL injection, weak crypto, TLS bypass).`,
      issues,
    };
  }
}
