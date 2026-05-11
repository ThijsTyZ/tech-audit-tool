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

interface ValidationPattern {
  readonly name: string;
  readonly regex: RegExp;
  readonly severity: Severity;
  readonly recommendation: string;
  readonly scoreDeduction: number;
}

const validationPatterns: ReadonlyArray<ValidationPattern> = [
  {
    name: 'req.body used without validation',
    regex: /req\.body(?:\[|\.(?!(?:pipe|on|destroy|read)\b))/,
    severity: 'medium',
    recommendation:
      'Validate request body before use. Consider using zod, yup, joi, or class-validator to define and enforce schemas.',
    scoreDeduction: 5,
  },
  {
    name: 'req.query used directly',
    regex: /req\.query(?:\[|\.(?!(?:pipe|on|destroy|read)\b))/,
    severity: 'medium',
    recommendation:
      'Validate and sanitize query parameters before use. Use a validation library to parse query params safely.',
    scoreDeduction: 5,
  },
  {
    name: 'req.params used directly',
    regex: /req\.params(?:\[|\.(?!(?:pipe|on|destroy|read)\b))/,
    severity: 'low',
    recommendation:
      'Validate route parameters to ensure they match expected formats (e.g., UUIDs, numeric IDs).',
    scoreDeduction: 3,
  },
  {
    name: 'File upload without size or type restriction',
    regex: /multer\s*\(\s*\{(?![\s\S]*(?:limits|fileFilter))/,
    severity: 'high',
    recommendation:
      'Configure file upload limits (file size, file type) to prevent abuse. Use multer limits and fileFilter options.',
    scoreDeduction: 8,
  },
];

function checkValidationDependencies(
  packageJson: Record<string, unknown>,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const allDependencies = {
    ...(packageJson['dependencies'] as Record<string, string> | undefined),
    ...(packageJson['devDependencies'] as Record<string, string> | undefined),
  };

  const hasServer =
    'express' in allDependencies ||
    'fastify' in allDependencies ||
    '@nestjs/core' in allDependencies ||
    'koa' in allDependencies;

  if (hasServer) {
    const hasValidation =
      'zod' in allDependencies ||
      'yup' in allDependencies ||
      'joi' in allDependencies ||
      'class-validator' in allDependencies ||
      'class-transformer' in allDependencies ||
      'ajv' in allDependencies;

    if (!hasValidation) {
      findings.push({
        issue: {
          severity: 'medium',
          message: 'No input validation library detected for server application',
          recommendation:
            'Add an input validation library (zod, yup, joi, class-validator) to validate incoming data at API boundaries.',
        },
        deduction: 8,
      });
    }
  }

  return findings;
}

function scanFileForValidation(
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

    for (const pattern of validationPatterns) {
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

export class InputValidationAspect implements AuditAspect {
  public readonly id = 'input-validation' as AspectId;
  public readonly name = 'Input Validation';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Check package.json for validation libraries
    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as Record<string, unknown>;
      const depFindings = checkValidationDependencies(packageJson);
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
        const findings = scanFileForValidation(content, file, context.projectRoot);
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
          ? `Found ${issues.length.toString()} input validation issue(s).`
          : 'No input validation issues found.',
      details: `Scanned ${sourceFiles.length.toString()} files for input validation patterns (unvalidated req.body/query/params, file uploads).`,
      issues,
    };
  }
}
