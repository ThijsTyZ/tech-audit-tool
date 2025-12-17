import ignore from 'ignore';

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

    // 1. Gather Context - Use .gitignore for filtering
    const ignoreInstance = ignore();

    // Read .gitignore if it exists
    try {
      if (await context.fileExists('.gitignore')) {
        const gitignoreContent = await context.readFile('.gitignore');
        ignoreInstance.add(gitignoreContent);
      }
    } catch {
      // .gitignore doesn't exist or can't be read, continue with defaults
    }

    // Always exclude these common build/generated directories
    ignoreInstance.add([
      'node_modules',
      'dist',
      'build',
      '.git',
      'coverage',
      '.cache',
      '.turbo',
      '.next',
    ]);

    // Build a file tree using gitignore patterns
    const fileTree = context.files
      .filter((file) => !ignoreInstance.ignores(file))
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
You are an experienced Software Architect conducting a balanced technical assessment.

IMPORTANT CALIBRATION:
- Most professional codebases score 70-85 (this is GOOD, not bad)
- Only score below 60 if there are SERIOUS architectural flaws
- A score of 65 suggests major problems, but this is a well-structured Node.js CLI tool
- Recognize and REWARD modern patterns, don't penalize them

Analyze this TypeScript CLI tool project:

SOURCE CODE (excludes node_modules, dist, coverage, audit-reports):
${fileTree}

Configuration:
${configContent}

RECOGNIZE These POSITIVE Patterns:

✅ **Aspect-Oriented Design**
Pattern: src/aspects/[domain]/[Aspect]Aspect.ts
Why it's GOOD: Easy to add new audits without modifying existing code (Open/Closed Principle)
Example in this project: aspects/quality/, aspects/eslint/, aspects/ai/

✅ **Plugin Architecture**  
Pattern: Core runner + pluggable aspects registered via getAvailableAspects()
Why it's GOOD: Extensible, testable, loosely coupled
Example: AuditRunner accepts any AuditAspect implementation

✅ **Clear Layering**
Pattern: bin/ (CLI) → core/ (engine) → aspects/ (plugins) → services/ (external)
Why it's GOOD: Dependency flow is one-directional, easy to understand

✅ **Appropriate Dependencies**
For a CLI + AI audit tool, expect: commander, inquirer, chalk, openai, anthropic, eslint, typescript
These are NOT bloat, they're appropriate tools

EVALUATION CHECKLIST:

1. **Modularity** (0-25 points)
   - Are aspects independent? ✅ Yes = 20-25 pts
   - Can I add a new aspect without editing 10 files? ✅ Yes = bonus
   - Is src/ organized by domain/feature? ✅ Yes = good

2. **Dependencies** (0-25 points)
   - Are they appropriate for project type? CLI tools need: commander, inquirer, chalk
   - Any security vulnerabilities visible? No = 20-25 pts
   - Only deduct if you see UNUSED or DANGEROUS dependencies

3. **Configuration** (0-25 points)
   - TypeScript strict mode? ✅ = 20 pts
   - ESLint configured? ✅ = +5 pts
   - Modern tsconfig? ✅ = +5pts

4. **Extensibility** (0-25 points)
   - Can features be added via new files (not edits)? ✅ = 20-25 pts
   - Clear extension points? ✅ = bonus

SCORING FORMULA:
- Start at 85 (assume competent team)
- Aspect pattern recognized? +5 pts
- Strict TypeScript? +5 pts
- Clear layering? +5 pts
- SUBTRACT only for: tight coupling, missing critical config, inappropriate dependencies

Common Mistakes to AVOID:
❌ Don't call it "monolithic" - CLI tools are single binaries, that's correct
❌ Don't call it "tightly coupled" if aspects/ are separate files
❌ Don't flag dependencies like "chalk" or "commander" as bloat in a CLI tool
❌ Don't penalize having config files - tsconfig.json, eslint.config.mjs are EXPECTED

Expected Score Range: 80-90 for this type of well-structured CLI tool.

Provide response as JSON:
{
  "score": <number 0-100, be REALISTIC - 80-90 is normal for good code>,
  "summary": "<1-2 sentence balanced assessment>",
  "architecturalStyle": "<e.g., 'Aspect-oriented plugin architecture' or 'Modular monolith CLI'>",
  "recommendations": [
    {
      "severity": "critical|high|medium|low",
      "message": "<specific, actionable>",
      "details": "<explain context, why it matters, how to improve>"
    }
  ]
}

FINAL REMINDER: If you see clean aspect separation + proper TypeScript + appropriate dependencies, score 85+.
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
