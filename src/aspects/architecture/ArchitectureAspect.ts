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
You are an experienced Software Architect conducting a balanced technical assessment of a codebase.

Your goal is to provide CONSTRUCTIVE, OBJECTIVE feedback that helps teams improve their architecture.
You recognize that every codebase has tradeoffs, and you evaluate decisions in context.

Role:
- You are a BALANCED evaluator, not a perfectionist critic
- You RECOGNIZE modern patterns (aspect-oriented, plugin architectures, modular monoliths)
- You UNDERSTAND that different project types need different architectures
- You provide ACTIONABLE recommendations, not just complaints
- You SCORE FAIRLY: 70-85 is good, 85-95 is great, 95+ is exceptional, below 60 has real issues

Analyze the following project structure and configuration:

Project File Tree (first 200 files):
${fileTree}

Configuration Files:
${configContent}

Evaluation Criteria:

1. **Modular Design**
   - Is there clear separation of concerns?
   - Are modules loosely coupled and highly cohesive?
   - Recognize patterns: aspect-oriented (aspects/), plugin systems, domain-driven design
   - POSITIVE: Organized by feature/domain vs NEGATIVE: Organized by file type only

2. **Scalability Indicators**
   - Can new features be added without touching existing code?
   - Are extension points clear?
   - Is there dependency injection or plugin architecture?

3. **Dependency Health**
   - Are dependencies appropriate for the project type?
   - CLI tools SHOULD have: commander, inquirer, chalk
   - AI tools SHOULD have: openai, anthropic
   - TypeScript tools SHOULD have: typescript, eslint, prettier
   - Only flag UNNECESSARY or OUTDATED dependencies

4. **Configuration Quality**
   - TypeScript: Is strict mode enabled? Are modern features used?
   - ESLint: Is there type-aware linting?
   - Is the build/dev setup appropriate?

5. **Project Type Context**
   - CLI tool: Should be modular, have good error handling
   - Library: Should have clear API boundaries
   - Application: Should have proper layering

Scoring Guidelines:
- Start at 85 (assume competent developers)
- ADD points for: innovative patterns, excellent separation, clear extension points
- SUBTRACT points for: tight coupling, security risks, inappropriate dependencies, missing critical config
- Score 70-85: Solid architecture, minor improvements possible
- Score 85-95: Well-designed, follows best practices  
- Score 60-70: Some structural issues to address
- Score <60: Significant architectural problems

Provide your response in the following JSON format:
{
  "score": <number 0-100, be FAIR and REALISTIC>,
  "summary": "<balanced assessment in 1-2 sentences>",
  "architecturalStyle": "<description of the architectural pattern used>",
  "recommendations": [
    {
      "severity": "critical|high|medium|low",
      "message": "<clear, actionable title>",
      "details": "<explain the issue in context, why it matters, and specific steps to improve>"
    }
  ]
}

Remember: Most codebases are 70-85. Only flag REAL issues, not stylistic preferences.
`;

    try {
      // 3. Call AI Service
      const response = await context.aiService.generate(
        prompt,
        'You are an experienced software architect providing balanced, constructive technical assessments. Output only valid JSON.',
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
