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

    const prompt = `You are an expert technical writer and software architect. 
Review the provided README file for a frontend project.
Evaluate it based on:
1. Clarity of purpose (What does the project do?)
2. Installation instructions (How to run it?)
3. Usage examples
4. Completeness

Return a JSON object with the following structure:
{
  "score": number (0-100),
  "summary": "One sentence summary",
  "findings": ["Finding 1", "Finding 2"],
  "recommendations": [
     { "severity": "low"|"medium"|"high", "title": "Issue title", "description": "How to fix" }
  ]
}

README Content:
${readmeContent}`;

    try {
      const response = await context.aiService.generate(
        prompt,
        'You are a documentation expert. Output only valid JSON, no trailing commas.',
      );

      // Find JSON in response
      const jsonMatch = /\{[\s\S]*\}/.exec(response);
      if (!jsonMatch) {
        throw new Error('No JSON found in AI response');
      }

      let jsonString = jsonMatch[0];

      // Clean up common JSON issues from AI responses
      // Remove trailing commas before closing brackets/braces
      jsonString = jsonString.replace(/,(\s*[}\]])/g, '$1');

      // Try to parse
      let result: DocumentationAnalysisResult;
      try {
        result = JSON.parse(jsonString) as DocumentationAnalysisResult;
      } catch (parseError) {
        // If parsing fails, log the problematic JSON for debugging
        console.error('Failed to parse JSON from AI:', jsonString.substring(0, 500));
        throw new Error(
          `Invalid JSON from AI: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
        );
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
