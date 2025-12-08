import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';

interface DocumentationAnalysisResult {
  score: number;
  summary: string;
  issues?: Array<AuditIssue>;
}

export class DocumentationAspect implements AuditAspect {
  public readonly id = 'documentation';
  public readonly name = 'Documentation (AI)';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;
    let summary = 'Documentation analysis skipped (No AI Service).';
    let details = 'AI Service is required for this aspect.';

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

    try {
      const systemPrompt = `You are an expert technical writer and software architect. 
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
        "issues": [
           { "severity": "low"|"medium"|"high", "message": "Issue description", "recommendation": "How to fix" }
        ]
      }
      Only return the JSON.`;

      const response = await context.aiService.generate(readmeContent, systemPrompt);

      // Robust JSON extraction
      let jsonString = response.trim();
      const firstBrace = jsonString.indexOf('{');
      const lastBrace = jsonString.lastIndexOf('}');

      if (firstBrace !== -1 && lastBrace !== -1) {
        jsonString = jsonString.substring(firstBrace, lastBrace + 1);
      }

      const analysis = JSON.parse(jsonString) as DocumentationAnalysisResult;

      score = analysis.score;
      summary = analysis.summary;
      details = 'AI analysis of README.md';

      if (analysis.issues && Array.isArray(analysis.issues)) {
        issues.push(...analysis.issues);
      }
    } catch (error) {
      console.error('AI Analysis failed:', error);
      score = 50;
      summary = 'AI Analysis failed.';
      issues.push({ severity: 'low', message: 'Could not analyze documentation with AI' });
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues,
    };
  }
}
