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

// Numbers that are commonly acceptable and don't need constants
const allowedNumbers = new Set([
  0, 1, -1, 2, 10, 100, 1000,
  // Common ports
  80, 443, 3000, 3001, 8080, 8443,
  // Common HTTP status codes
  200, 201, 204, 301, 302, 400, 401, 403, 404, 500,
  // Array/math constants
  24, 60, 1024,
]);

const comparisonNumberPattern = /(?:===?\s*|!==?\s*)(-?\d+(?:\.\d+)?)\b/;
const returnNumberPattern = /(?:return\s+|:\s*|[<>]=?\s*)(-?\d+(?:\.\d+)?)\b/;
const constDeclarationPattern = /^\s*(?:const|readonly|static\s+readonly)\s/;
const enumPattern = /^\s*(?:enum\s|[A-Z_]+\s*=)/;

function detectMagicNumbers(
  content: string,
  filePath: string,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith('//') ||
      trimmed.startsWith('*') ||
      trimmed.startsWith('/*') ||
      trimmed.startsWith('import') ||
      constDeclarationPattern.test(trimmed) ||
      enumPattern.test(trimmed)
    ) {
      continue;
    }

    const match = comparisonNumberPattern.exec(trimmed) ?? returnNumberPattern.exec(trimmed);
    if (match?.[1] !== undefined) {
      const value = Number(match[1]);
      if (!allowedNumbers.has(value) && !Number.isNaN(value)) {
        findings.push({
          issue: {
            severity: 'low',
            message: `Magic number ${match[1]} in condition or return`,
            filePath,
            line: index + 1,
            snippet: trimmed.slice(0, 120),
            recommendation:
              'Extract magic numbers into named constants to improve readability and maintainability.',
          },
          deduction: 1,
        });
      }
    }
  }

  return findings;
}

const commonStrings = new Set([
  // HTTP methods
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  // Encodings and content types
  'utf8',
  'ascii',
  'base64',
  'hex',
  'application/json',
  'text/html',
  'text/plain',
  'multipart/form-data',
  // DOM events
  'click',
  'submit',
  'change',
  'input',
  'focus',
  'blur',
  'keydown',
  'keyup',
  'mousedown',
  'mouseup',
  'mouseover',
  'scroll',
  'resize',
  'load',
  'error',
  // Common framework strings
  'development',
  'production',
  'test',
  'staging',
  'true',
  'false',
  'null',
  'undefined',
  'asc',
  'desc',
  'ASC',
  'DESC',
  'div',
  'span',
  'button',
  'input',
]);

const repeatedStringPattern = /(['"])([^'"]{3,})\1/g;

function detectMagicStrings(
  content: string,
  filePath: string,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const stringCounts = new Map<string, Array<number>>();
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (
      trimmed.startsWith('//') ||
      trimmed.startsWith('*') ||
      trimmed.startsWith('import') ||
      constDeclarationPattern.test(trimmed)
    ) {
      continue;
    }

    let match: RegExpExecArray | null;
    repeatedStringPattern.lastIndex = 0;
    while ((match = repeatedStringPattern.exec(trimmed)) !== null) {
      const value = match[2] ?? '';
      // Skip common non-magic strings (paths, URLs, sentences, framework constants)
      if (
        value.startsWith('/') ||
        value.startsWith('http') ||
        value.includes(' ') ||
        commonStrings.has(value)
      ) {
        continue;
      }
      const occurrences = stringCounts.get(value) ?? [];
      occurrences.push(index + 1);
      stringCounts.set(value, occurrences);
    }
  }

  for (const [value, occurrences] of stringCounts) {
    if (occurrences.length >= 3) {
      const firstLine = occurrences[0] ?? 1;
      findings.push({
        issue: {
          severity: 'low',
          message: `Magic string "${value}" repeated ${occurrences.length.toString()} times`,
          filePath,
          line: firstLine,
          recommendation:
            'Extract repeated string literals into named constants to prevent typos and improve maintainability.',
        },
        deduction: 2,
      });
    }
  }

  return findings;
}

export class MagicValuesAspect implements AuditAspect {
  public readonly id = 'magic-values' as AspectId;
  public readonly name = 'Magic Values Detection';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);

        const numberFindings = detectMagicNumbers(content, relativePath);
        const stringFindings = detectMagicStrings(content, relativePath);

        for (const { issue, deduction } of [...numberFindings, ...stringFindings]) {
          score -= deduction;
          issues.push(issue);
        }
      } catch {
        // Ignore read errors
      }
    }

    // Cap deductions based on density
    const fileCount = Math.max(1, sourceFiles.length);
    const densityPenalty = Math.min(issues.length * 1.5, (issues.length / fileCount) * 30);
    score = Math.max(0, Math.round(100 - densityPenalty));

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} magic value(s).`
          : 'No magic values detected.',
      details: `Scanned ${sourceFiles.length.toString()} files for magic numbers and repeated string literals.`,
      issues,
    };
  }
}
