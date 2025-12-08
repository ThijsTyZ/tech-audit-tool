import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type Severity,
} from '../../types';

interface ArchitectureRecommendation {
  severity?: string;
  message?: string;
  details?: string;
}

interface ArchitectureAnalysisResult {
  score?: number;
  summary?: string;
  architecturalStyle?: string;
  recommendations?: Array<ArchitectureRecommendation>;
}

export class ArchitectureAspect implements AuditAspect {
  public readonly id = 'architecture-analysis';
  public readonly name = 'Architecture Analysis (AI)';

  public async run(context: AuditContext): Promise<AspectResult> {
    if (!context.aiService) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'AI Service not available.',
        details:
          'Skipping architecture analysis because no AI service is configured. Please set ANTHROPIC_API_KEY or OPENAI_API_KEY.',
        issues: [],
      };
    }

    // 1. Gather Context
    // We'll build a simplified file tree to give the AI an idea of the project structure
    const fileTree = context.files
      .filter((f) => !f.includes('node_modules') && !f.includes('dist') && !f.includes('.git'))
      .slice(0, 200) // Limit to 200 files to avoid token limits
      .join('\n');

    // Read key config files
    let configContent = '';
    const configFiles = ['package.json', 'tsconfig.json', 'README.md'];
    for (const file of configFiles) {
      if (await context.fileExists(file)) {
        try {
          const content = await context.readFile(file);
          // Truncate large files
          const truncated =
            content.length > 2000 ? `${content.substring(0, 2000)}... (truncated)` : content;
          configContent += `\n--- ${file} ---\n${truncated}\n`;
        } catch (_error) {
          // Ignore read errors
        }
      }
    }

    // 2. Construct Prompt
    const prompt = `
You are a senior software architect specializing in frontend web development.
Analyze the following project structure and configuration to provide an architectural assessment.

Project File Tree:
${fileTree}

Configuration Files:
${configContent}

Please provide your response in the following JSON format:
{
  "score": <number 0-100>,
  "summary": "<short summary string>",
  "architecturalStyle": "<description of the style>",
  "recommendations": [
    {
      "severity": "high|medium|low",
      "message": "<recommendation title>",
      "details": "<detailed explanation>"
    }
  ]
}

Focus on:
1. Project structure organization.
2. Technology stack choices (from package.json).
3. Best practices for the detected framework/language.
4. Potential scalability or maintainability issues.
`;

    try {
      // 3. Call AI Service
      const response = await context.aiService.generate(
        prompt,
        'You are a helpful AI architect. Output only valid JSON.',
      );

      // 4. Parse Response
      // Find JSON in the response (in case of extra text)
      const jsonMatch = /\{[\s\S]*\}/.exec(response);
      if (!jsonMatch) {
        throw new Error('No JSON found in AI response');
      }

      const result = JSON.parse(jsonMatch[0]) as ArchitectureAnalysisResult;

      const issues: Array<AuditIssue> = (result.recommendations || []).map((rec) => ({
        severity: (rec.severity || 'medium') as Severity,
        message: rec.message || 'Architectural Recommendation',
        recommendation: rec.details || rec.message || 'No specific recommendation provided',
      }));

      const score = result.score ?? 50;
      const summary = result.summary ?? 'AI Analysis Complete';
      const architecturalStyle = result.architecturalStyle ?? 'Unknown';

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary,
        details: `Architectural Style: ${architecturalStyle}\n\nAnalysis based on file structure and configuration files.`,
        issues,
      };
    } catch (error) {
      console.error('AI Analysis failed:', error);
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'AI Analysis Failed',
        details: `Error generating analysis: ${error instanceof Error ? error.message : String(error)}`,
        issues: [
          {
            severity: 'medium',
            message: 'AI Analysis failed',
            recommendation: 'Check API keys and network connection.',
          },
        ],
      };
    }
  }
}
