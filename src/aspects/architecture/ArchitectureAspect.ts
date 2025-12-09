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
You are a Super Senior Technical Director and Principal Software Architect with decades of experience in high-scale systems.
Your job is to perform a BRUTALLY HONEST and CRITICAL architectural audit of the provided codebase context.
Do not sugarcoat your findings. If something is garbage, say it (professionally). If a pattern will fail at scale, flag it immediately.

Role:
- You are NOT a junior developer being nice.
- You ARE the gatekeeper of technical excellence.
- You look for fundamental flaws, not just linting errors.

Analyze the following project structure and configuration:

Project File Tree:
${fileTree}

Configuration Files:
${configContent}

Objective:
Identify ALL potential architectural risks, maintainability nightmares, and scalability bottlenecks.

Focus specifically on:
1. **Structural Integrity**: Is the folder structure logical or a mess? Is there tight coupling between unrelated modules?
2. **Scalability**: Will this architecture crumble under load or when the team grows to 50 developers?
3. **Dependency Risks**: Are there questionable package choices? Bloated dependencies?
4. **Security**: Are there obvious security gaps in the configuration or structure?
5. **Over/Under Engineering**: Is the solution too complex for the problem, or too naive?

Provide your response in the following JSON format:
{
  "score": <number 0-100, be strict, start at 100 and deduct heavily for flaws>,
  "summary": "<critical high-level summary>",
  "architecturalStyle": "<description of the style>",
  "recommendations": [
    {
      "severity": "critical|high|medium|low",
      "message": "<direct, punchy title>",
      "details": "<detailed analysis of WHY this is a problem and WHAT catastrophic failure it could lead to>"
    }
  ]
}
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
