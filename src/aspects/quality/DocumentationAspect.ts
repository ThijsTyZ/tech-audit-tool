import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type Severity,
  type AspectId,
} from '../../types';

interface DocumentationAnalysisResult {
  score?: number;
  summary?: string;
  findings?: Array<string>;
  recommendations?: Array<{
    severity?: string;
    title?: string;
    description?: string;
  }>;
}

export class DocumentationAspect implements AuditAspect {
  public readonly id = 'documentation' as AspectId;
  public readonly name = 'Documentation (AI)';
  public readonly aiMode = 'required' as const;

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
${truncatedContent}`;

    try {
      const response = await context.aiService.generate(
        prompt,
        'Output only valid JSON. No markdown code blocks.',
      );

      // Clean markdown code blocks
      const cleanResponse = response.replaceAll('```json', '').replaceAll('```', '').trim();

      // Find JSON object
      const start = cleanResponse.indexOf('{');
      const end = cleanResponse.lastIndexOf('}');
      if (start === -1 || end === -1) {
        throw new Error('No JSON object found in response');
      }

      const jsonString = cleanResponse.slice(start, end + 1);

      let result: DocumentationAnalysisResult;
      try {
        result = JSON.parse(jsonString) as DocumentationAnalysisResult;
      } catch {
        // Simple repair for trailing commas
        const repaired = jsonString.replaceAll(/,(\s*[}\]])/g, '$1');
        try {
          result = JSON.parse(repaired) as DocumentationAnalysisResult;
        } catch (parseError) {
          console.debug('Failed JSON:', jsonString);
          throw new Error(
            `Failed to parse AI response as JSON: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
          );
        }
      }

      const aiIssues: Array<AuditIssue> = (result.recommendations || []).map((rec) => ({
        severity: (rec.severity || 'medium') as Severity,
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
      };
    } catch (error) {
      console.error('AI Analysis failed:', error);
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'AI Analysis Failed',
        details: `Error: ${error instanceof Error ? error.message : String(error)}`,
        issues: [],
      };
    }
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
