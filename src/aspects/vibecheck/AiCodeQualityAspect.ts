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

interface QualityPattern {
  readonly name: string;
  readonly regex: RegExp;
  readonly severity: Severity;
  readonly recommendation: string;
  readonly scoreDeduction: number;
}

const staticPatterns: ReadonlyArray<QualityPattern> = [
  {
    name: 'Prompt injection risk: user input in AI prompt',
    regex:
      /(?:prompt|system|message)\s*[:=]\s*(?:`[^`]*\$\{.*(?:input|query|user|request|body|params)|['"][^'"]*['"]\s*\+\s*(?:input|query|user|request|body|params))/,
    severity: 'critical',
    recommendation:
      'Never interpolate user input directly into AI prompts. Use parameterized prompts or validate/sanitize input to prevent prompt injection.',
    scoreDeduction: 15,
  },
  {
    name: 'AI output rendered without sanitization',
    regex:
      /(?:dangerouslySetInnerHTML|innerHTML)\s*(?:=|:)\s*(?:\{?\s*(?:__html\s*:\s*)?(?:response|result|output|completion|aiResponse|generated))/,
    severity: 'high',
    recommendation:
      'Sanitize AI-generated content before rendering as HTML. AI output may contain executable scripts or malicious markup.',
    scoreDeduction: 10,
  },
  {
    name: 'Over-commented trivial code',
    regex: /^$/,
    severity: 'info',
    recommendation:
      'Remove redundant comments that describe obvious code. Good code is self-documenting.',
    scoreDeduction: 0,
  },
];

function detectOverCommentedCode(
  content: string,
  filePath: string,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const lines = content.split('\n');
  let consecutiveComments = 0;
  let consecutiveCode = 0;
  let commentBlockStart = 0;

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      if (consecutiveComments === 0) {
        commentBlockStart = index;
      }
      consecutiveComments++;
      consecutiveCode = 0;
    } else if (trimmed.length > 0) {
      if (consecutiveComments >= 5 && consecutiveCode === 0) {
        // 5+ consecutive comment lines before a single line of code
        findings.push({
          issue: {
            severity: 'low',
            message: 'Excessive inline comments block',
            filePath,
            line: commentBlockStart + 1,
            snippet: `${consecutiveComments.toString()} consecutive comment lines`,
            recommendation:
              'AI-generated code often has excessive comments. Remove obvious comments and keep only those explaining "why", not "what".',
          },
          deduction: 1,
        });
      }
      consecutiveCode++;
      consecutiveComments = 0;
    }
  }

  return findings;
}

function detectIdenticalCatchBlocks(
  content: string,
  filePath: string,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const catchRegex = /catch\s*\([^)]*\)\s*\{([^}]*)\}/g;
  const catchBodies: Array<string> = [];

  let match: RegExpExecArray | null;
  while ((match = catchRegex.exec(content)) !== null) {
    const body = (match[1] ?? '').trim();
    if (body.length > 10) {
      catchBodies.push(body);
    }
  }

  // Count identical catch blocks
  const bodyCounts = new Map<string, number>();
  for (const body of catchBodies) {
    bodyCounts.set(body, (bodyCounts.get(body) ?? 0) + 1);
  }

  for (const [body, count] of bodyCounts) {
    if (count >= 5) {
      findings.push({
        issue: {
          severity: 'medium',
          message: `${count.toString()} identical catch blocks found`,
          filePath,
          snippet: body.slice(0, 80),
          recommendation:
            'Multiple identical error handling blocks suggest copy-paste patterns. Extract shared error handling into a utility function.',
        },
        deduction: 5,
      });
    }
  }

  return findings;
}

function scanFileForAiQuality(
  content: string,
  file: string,
  projectRoot: string,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const relativePath = toRelativePosixPath(file, projectRoot);
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }

    // Check static patterns (skip the placeholder over-commented pattern)
    for (const pattern of staticPatterns) {
      if (pattern.scoreDeduction === 0) continue;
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

  // Detect over-commented code
  findings.push(...detectOverCommentedCode(content, relativePath));

  // Detect identical catch blocks
  findings.push(...detectIdenticalCatchBlocks(content, relativePath));

  return findings;
}

export class AiCodeQualityAspect implements AuditAspect {
  public readonly id = 'ai-code-quality' as AspectId;
  public readonly name = 'AI Code Quality (Vibe Check)';
  public readonly aiMode = 'optional' as const;

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        const findings = scanFileForAiQuality(content, file, context.projectRoot);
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
          ? `Found ${issues.length.toString()} AI code quality issue(s).`
          : 'No AI code quality issues detected.',
      details: `Scanned ${sourceFiles.length.toString()} files for AI-related quality issues (prompt injection, unsanitized AI output, over-commenting, copy-paste error handling).`,
      issues,
    };
  }
}
