import { z } from 'zod';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';
import {
  coverageOf,
  requestAiJson,
  scoreSchema,
  severitySchema,
} from '../../utils/aiStructuredResponse';
import { splitDiffByFile } from '../../utils/diffContext';
import { withUntrustedDataPolicy, wrapUntrustedData } from '../../utils/promptContext';

const maxDiffContextLength = 6000;

function isDocumentationRelevantFile(file: string): boolean {
  const lower = file.toLowerCase();
  return (
    lower.endsWith('.md') ||
    lower.endsWith('.mdx') ||
    lower.includes('/docs/') ||
    lower.startsWith('docs/')
  );
}

const documentationResponseSchema = z.object({
  score: scoreSchema.optional(),
  summary: z.string().optional(),
  findings: z.array(z.string()).optional(),
  recommendations: z
    .array(
      z.object({
        severity: severitySchema.optional(),
        title: z.string().optional(),
        description: z.string().optional(),
      }),
    )
    .optional(),
});

export class DocumentationAspect implements AuditAspect {
  public readonly id = 'documentation' as AspectId;
  public readonly name = 'Documentation (AI)';
  // Static checks run without AI; an AI provider adds the README analysis.
  public readonly aiMode = 'optional' as const;

  public async run(context: AuditContext): Promise<AspectResult> {
    // Always run static checks
    const staticIssues = this.runStaticChecks(context);

    if (!context.aiService) {
      const staticScore = Math.max(0, 100 - staticIssues.length * 5);
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: staticScore,
        summary:
          staticIssues.length > 0
            ? `Found ${staticIssues.length.toString()} documentation issue(s) (AI analysis skipped).`
            : 'Documentation looks good (AI analysis skipped).',
        details: 'No AI Service provided. Static checks only.',
        issues: [...staticIssues],
      };
    }

    const readmeFiles = ['README.md', 'readme.md', 'README.txt'];
    let readmeContent = '';

    for (const file of readmeFiles) {
      if (await context.fileExists(file)) {
        readmeContent = await context.readFile(file);
        break;
      }
    }

    if (!readmeContent) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'No README found.',
        details: 'A README file is essential for project documentation.',
        issues: [{ severity: 'high', message: 'Missing README.md' }],
      };
    }

    const truncatedContent = readmeContent.slice(0, 15_000);
    const isTruncated = readmeContent.length > 15_000;
    const documentationDiffSection = await this.gatherDocumentationDiffSection(context);

    const prompt = `You are an expert technical writer. Review the provided README for a frontend project.
Evaluate clarity, installation, usage, and completeness.
Keep your response CONCISE.
Do not flag optional AI/LLM integration as a critical documentation gap if API keys and environment variables are already documented.
${isTruncated ? 'Note: The README content below has been truncated for analysis. Do not report truncation as a finding.' : ''}
Return a STRICT JSON object (no markdown, no trailing commas):
{
  "score": number,
  "summary": "Short summary",
  "findings": ["Finding 1", "Finding 2"],
  "recommendations": [
     { "severity": "low"|"medium"|"high", "title": "Issue title", "description": "Fix instructions" }
  ]
}

README Content:
${wrapUntrustedData('README', truncatedContent)}
${documentationDiffSection}`;

    // An AI call or response that fails is not caught here: the runner retries the aspect
    // once and then lists it under failedAspects, instead of scoring the code 0 for it.
    const response = await requestAiJson(context.aiService, {
      prompt,
      systemPrompt: withUntrustedDataPolicy('Output only valid JSON. No markdown code blocks.'),
      schema: documentationResponseSchema,
      schemaName: 'documentation_analysis',
    });
    const result = response.value;

    const aiIssues: Array<AuditIssue> = (result.recommendations || []).map((rec) => ({
      severity: rec.severity ?? 'medium',
      message: rec.title || 'Documentation recommendation',
      recommendation: rec.description || 'No specific recommendation',
    }));

    const allIssues = [...staticIssues, ...aiIssues];
    const aiScore = result.score ?? 50;
    const staticPenalty = staticIssues.length * 3;
    const combinedScore = Math.max(0, aiScore - staticPenalty);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: combinedScore,
      summary: result.summary || 'Documentation Analysis Complete',
      details: `Key Findings:\n${(result.findings || []).join('\n')}`,
      issues: allIssues,
      aiCoverage: coverageOf(response),
    };
  }

  /**
   * In PR mode, includes the diff of docs-relevant changed files (README,
   * docs/*, other markdown) alongside the README snapshot, so the AI can
   * judge documentation changes against what the PR actually changed rather
   * than only the resulting README content.
   */
  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async gatherDocumentationDiffSection(context: AuditContext): Promise<string> {
    if (!context.isPullRequestMode) {
      return '';
    }

    let changedFiles: ReadonlyArray<string> = [];
    try {
      changedFiles = await context.getChangedFiles();
    } catch {
      return '';
    }

    const documentationFiles = new Set(
      changedFiles.filter((file) => isDocumentationRelevantFile(file)),
    );
    if (documentationFiles.size === 0) {
      return '';
    }

    let diff = '';
    try {
      diff = await context.getDiff();
    } catch {
      return '';
    }

    const documentationDiff = splitDiffByFile(diff)
      .filter((file) => documentationFiles.has(file.filePath))
      .map((file) => file.diffText)
      .join('\n');

    if (documentationDiff.trim() === '') {
      return '';
    }

    const truncated =
      documentationDiff.length > maxDiffContextLength
        ? `${documentationDiff.slice(0, maxDiffContextLength)}\n... (diff truncated)`
        : documentationDiff;

    return `\nDocumentation changes in this PR:\n${wrapUntrustedData('documentation diff', truncated)}\n\nJudge whether these changes to the documentation are consistent, complete, and correctly reflect the rest of the project.`;
  }

  private runStaticChecks(context: AuditContext): ReadonlyArray<AuditIssue> {
    const issues: Array<AuditIssue> = [];
    const lowerFiles = context.files.map((file) => file.toLowerCase());

    // CONTRIBUTING.md
    if (!lowerFiles.some((file) => file.includes('contributing.md'))) {
      issues.push({
        severity: 'low',
        message: 'No CONTRIBUTING.md found',
        recommendation:
          'Add a CONTRIBUTING.md with guidelines for code style, PR process, and development setup.',
      });
    }

    // Architecture docs
    const hasArchDocumentation =
      lowerFiles.some((file) => file.includes('architecture.md')) ||
      lowerFiles.some((file) => file.includes('/adr/') || file.includes('/adrs/'));
    if (!hasArchDocumentation) {
      issues.push({
        severity: 'low',
        message: 'No architecture documentation found',
        recommendation:
          'Add architecture docs (docs/architecture.md or ADR directory) to help new developers understand the system design.',
      });
    }

    // .env.example
    if (!lowerFiles.some((file) => file.includes('.env.example') || file.includes('.env.sample'))) {
      issues.push({
        severity: 'low',
        message: 'No .env.example file found',
        recommendation:
          'Add a .env.example documenting all required environment variables with placeholder values.',
      });
    }

    // CHANGELOG.md
    if (!lowerFiles.some((file) => file.includes('changelog.md'))) {
      issues.push({
        severity: 'info',
        message: 'No CHANGELOG.md found',
        recommendation: 'Add a CHANGELOG.md to track notable changes between releases.',
      });
    }

    return issues;
  }
}
