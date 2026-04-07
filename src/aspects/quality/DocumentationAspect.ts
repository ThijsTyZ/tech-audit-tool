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
    if (!context.aiService) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Documentation analysis skipped.',
        details: 'No AI Service provided. Please provide an API key.',
        issues: [],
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

      const issues: Array<AuditIssue> = (result.recommendations || []).map((rec) => ({
        severity: (rec.severity || 'medium') as Severity,
        message: rec.title || 'Documentation recommendation',
        recommendation: rec.description || 'No specific recommendation',
      }));

      return {
        aspectId: this.id,
        aspectName: this.name,
        score: result.score ?? 50,
        summary: result.summary || 'Documentation Analysis Complete',
        details: `Key Findings:\n${(result.findings || []).join('\n')}`,
        issues,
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
}
