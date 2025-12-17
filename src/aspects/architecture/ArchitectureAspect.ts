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

    // Get all non-ignored files
    const allFiles = context.files.filter((file) => !ignoreInstance.ignores(file));

    // Smart prioritization: analyze important files first
    const prioritizeFile = (file: string): number => {
      // Priority 1: Configuration files (highest priority)
      if (
        file.endsWith('package.json') ||
        file.endsWith('tsconfig.json') ||
        file.endsWith('eslint.config.mjs') ||
        file.endsWith('eslint.config.js') ||
        file.endsWith('.eslintrc.js') ||
        file.endsWith('.eslintrc.json') ||
        file.endsWith('vite.config.ts') ||
        file.endsWith('webpack.config.js') ||
        file.endsWith('README.md')
      ) {
        return 1;
      }

      // Priority 2: Source code files
      if (file.includes('/src/') && !file.includes('.test.') && !file.includes('.spec.')) {
        return 2;
      }

      // Priority 3: Other non-test files
      if (!file.includes('.test.') && !file.includes('.spec.') && !file.includes('/__tests__/')) {
        return 3;
      }

      // Priority 4: Test files (lowest priority, still included)
      return 4;
    };

    // Sort files by priority, then take up to 500
    const sortedFiles = allFiles.sort((a, b) => prioritizeFile(a) - prioritizeFile(b));
    const filesToAnalyze = sortedFiles.slice(0, 500);

    // Build file tree
    const fileTree = filesToAnalyze.join('\n');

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
- Most professional codebases score 70-85 (this is GOOD)
- Only score below 60 if there are SERIOUS architectural flaws
- Score 85-95 for well-designed systems following best practices
- Recognize and REWARD good patterns, don't just look for problems

Analyze the following project:

SOURCE CODE FILES:
${fileTree}

KEY CONFIGURATION:
${configContent}

EVALUATION FRAMEWORK:

1. **Project Organization** (0-25 points)
   GOOD indicators:
   - Clear separation by feature/domain/module (NOT just by file type like /controllers, /models)
   - Consistent naming conventions
   - Logical folder hierarchy
   
   BAD indicators:
   - Everything in one folder
   - Unclear purpose of directories
   - Mix of concerns in single folders

2. **Modularity & Coupling** (0-25 points)
   GOOD indicators:
   - Features can be added by creating new files, not editing many existing ones
   - Clear module boundaries
   - Dependencies flow in one direction
   - Plugin/adapter patterns for extensibility
   
   BAD indicators:
   - Circular dependencies visible in structure
   - Everything depends on everything
   - No clear extension points

3. **Dependency Management** (0-25 points)
   Evaluate dependencies based on PROJECT TYPE:
   - Web frontend: React/Vue/Angular + build tools = normal
   - Backend API: Express/Fastify + database clients = normal
   - CLI tool: commander/inquirer/chalk = normal
   - Library: Minimal dependencies = good
   
   Only flag if you see:
   - Clearly UNUSED dependencies
   - Multiple libraries doing the same thing
   - OUTDATED major versions (check package.json dates if visible)

4. **Technical Configuration** (0-25 points)
   TypeScript projects should have:
   - Strict mode enabled
   - Modern compiler options
   
   All projects should have:
   - Linting setup (ESLint, Biome, etc.)
   - Clear build/dev scripts
   - Appropriate tooling for project type

SCORING GUIDELINES:
- Start at 80 (assume competent developers)
- ADD points (+5 each) for:
  - Excellent separation of concerns
  - Clear plugin/extension architecture
  - Innovative use of patterns
  - Very strict TypeScript config
  
- SUBTRACT points (-10 to -20 each) for:
  - Fundamental architectural issues (will cause scaling problems)
  - Missing critical configuration (no TypeScript strict mode in TS project)
  - Obvious security risks in dependencies
  - Tight coupling that will hinder maintenance

COMMON PATTERNS TO RECOGNIZE AS POSITIVE:
✅ Domain/Feature-based folders (e.g., /features, /modules, /domains)
✅ Layered architecture (e.g., /api, /business, /data)
✅ Plugin/Aspect/Adapter patterns for extensibility
✅ Modular monolith or microservices structure
✅ Clean separation of concerns

AVOID THESE MISTAKES:
❌ Don't penalize single-binary CLI tools as "monolithic"
❌ Don't flag appropriate dependencies as "bloat"
❌ Don't expect microservices for small projects
❌ Don't penalize lack of over-engineering in simple tools

PROJECT TYPE CONTEXT:
Determine what this likely is based on dependencies and structure, then evaluate appropriately:
- CLI tool → Should be modular, good error handling, clear commands
- Web app → Should have proper layering, component organization
- Library → Should have minimal dependencies, clear API, good docs
- Backend API → Should have routes/controllers/services separation

Provide response as JSON:
{
  "score": <number 0-100, be REALISTIC - 75-85 is normal for solid code>,
  "summary": "<1-2 sentences: balanced assessment of overall quality>",
  "architecturalStyle": "<e.g., 'Feature-based modular architecture', 'Layered monolith', 'Plugin-based system'>",
  "recommendations": [
    {
      "severity": "critical|high|medium|low",
      "message": "<specific, actionable recommendation>",
      "details": "<explain the issue, why it matters for THIS project type, and how to improve>"
    }
  ]
}

FINAL REMINDER: 
- 70-85 = solid, professional code
- 85-95 = excellent architecture
- Only score <60 if there are REAL problems that will cause issues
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

      // Build list of analyzed files for transparency
      const fileListSummary =
        filesToAnalyze.length < allFiles.length
          ? `Analyzed ${filesToAnalyze.length.toString()} of ${allFiles.length.toString()} files (prioritized: config files first, then src/, then tests).`
          : `All ${filesToAnalyze.length.toString()} files analyzed.`;

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary,
        details: `Architectural Style: ${architecturalStyle}

${fileListSummary}

Files analyzed:
${filesToAnalyze.map((f) => `- ${f}`).join('\n')}

Analysis based on file structure and configuration files.`,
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
