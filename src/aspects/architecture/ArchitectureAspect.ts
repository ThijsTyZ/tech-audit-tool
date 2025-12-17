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

interface DetailedAnalysis {
  techStack?: {
    frontend?: Array<string>;
    backend?: Array<string>;
    database?: Array<string>;
    buildTools?: Array<string>;
    otherTools?: Array<string>;
  };
  designPatterns?: Array<{
    pattern?: string;
    location?: string;
    example?: string;
    assessment?: string;
  }>;
  architecturalLayers?: Array<{
    layer?: string;
    location?: string;
    technologies?: Array<string>;
    quality?: string;
  }>;
  keyObservations?: Array<string>;
}

interface ArchitectureAnalysisResult {
  score?: number;
  summary?: string;
  architecturalStyle?: string;
  detailedAnalysis?: DetailedAnalysis;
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

    // Filter out images and media files (not useful for architecture analysis)
    const isMediaFile = (file: string): boolean => {
      const mediaExtensions = [
        '.png',
        '.jpg',
        '.jpeg',
        '.gif',
        '.svg',
        '.webp',
        '.ico',
        '.mp4',
        '.webm',
        '.mp3',
        '.wav',
        '.pdf',
        '.woff',
        '.woff2',
        '.ttf',
        '.eot',
        '.otf',
      ];
      return mediaExtensions.some((extension) => file.toLowerCase().endsWith(extension));
    };

    const codeFiles = allFiles.filter((file) => !isMediaFile(file));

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
    const sortedFiles = codeFiles.sort((a, b) => prioritizeFile(a) - prioritizeFile(b));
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
You are an experienced Software Architect conducting a DETAILED, EVIDENCE-BASED technical assessment.

CRITICAL RULES TO PREVENT ERRORS:
1. NEVER guess or assume - only state what you can PROVE from the files
2. If package.json lists a dependency but there's no evidence it's used → DON'T mention it
3. VERIFY your claims against the file structure before stating them
4. If unsure → say "unclear from available files" instead of guessing

EXAMPLE OF WRONG ANALYSIS:
❌ "Uses Next.js with server-side rendering" (but only vite.config.ts exists, no next.config.js)
❌ "Backend: Express" (but Express is just in package.json, no server files visible)

EXAMPLE OF CORRECT ANALYSIS:
✅ "Uses Vite for build tooling (vite.config.ts present)"
✅ "React application with client-side routing via React Router (src/App.tsx shows BrowserRouter)"

Analyze the following project:

SOURCE CODE FILES (first 500):
${fileTree}

KEY CONFIGURATION:
${configContent}

REQUIRED OUTPUT - JSON ONLY:

{
  "score": <number 0-100>,
  "summary": "<1-2 sentence evidence-based verdict>",
  "architecturalStyle": "<PROVEN style based on actual files, e.g., 'Vite-based React SPA with client-side routing'>",
  "detailedAnalysis": {
    "techStack": {
      "frontend": ["React 18.2.0 (package.json + JSX files in src/)"],
      "backend": ["None - client-side only (no API routes visible)"],
      "database": ["PostgreSQL via REST calls (dataProvider.ts)"],
      "buildTools": ["Vite 3.1.0 (vite.config.ts present)"],
      "otherTools": ["Jest, Vitest (test files visible)"]
    },
    "designPatterns": [
      {
        "pattern": "Custom Hooks Pattern",
        "location": "src/hooks/",
        "example": "useBoolean.ts, useDebouncedValue.ts - 20+ custom hooks",
        "assessment": "Excellent code reuse, follows React conventions"
      }
    ],
    "architecturalLayers": [
      {
        "layer": "Presentation Layer",
        "location": "src/ui/, src/components/",
        "technologies": ["React", "Material-UI (MUI imports visible)"],
        "quality": "Well-organized component structure"
      }
    ],
    "keyObservations": [
      "State management via Zustand (src/data/store.ts) - lightweight, suitable for this scale",
      "Data fetching via custom dataProvider (src/data/provider/) - abstraction over REST API"
    ]
  },
  "recommendations": [...]
}

EVIDENCE REQUIREMENTS:

1. **Build Tool Identification** (CRITICAL - COMMON ERROR SOURCE)
   VERIFY with config files:
   - Vite → vite.config.ts/js must exist
   - Next.js → next.config.js must exist + pages/ or app/ directory
   - Create React App → react-scripts in package.json
   - Webpack → webpack.config.js must exist
   
   ❌ WRONG: "Next.js" when only seeing it in package.json
   ✅ RIGHT: "Vite (vite.config.ts present, no Next.js config)"

2. **Frontend Framework**
   VERIFY with actual code:
   - React → .jsx/.tsx files + React imports
   - Vue → .vue files
   - Svelte → .svelte files
   
   State the VERSION from package.json if visible

3. **Backend/API**
   ONLY state if you see PROOF:
   - Express → server.js/index.js with Express setup
   - Next.js API → pages/api/ or app/api/ directory
   - None → If no server files visible, say "Client-side only"
   
   ❌ WRONG: Guessing "Express backend" from package.json
   ✅ RIGHT: "No backend visible - appears to be SPA calling external API"

4. **Design Patterns**
   REFERENCE actual files:
   - ✅ "Repository pattern in src/repositories/ (UserRepository.ts, ProductRepository.ts)"
   - ❌ "Uses Repository pattern" (without file evidence)

5. **State Management**
   VERIFY the approach:
   - Look for store files, Context providers, Redux setup
   - Reference the actual files: "Zustand store at src/store.ts"

ANTI-HALLUCINATION CHECKLIST:
Before stating ANYTHING, ask yourself:
□ Did I see a config file proving this? (for build tools)
□ Did I see actual code files proving this? (for frameworks)
□ Is this in package.json BUT NOT used in code? (skip if yes)
□ Am I contradicting myself? (e.g., saying both Vite AND Next.js)

SCORING (realistic):
- 85-95: Excellent, proven best practices
- 75-84: Good structure with minor issues
- 65-74: Decent but some concerns
- <65: Significant problems

OUTPUT: Valid JSON only, no markdown.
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
      const detailedAnalysis = result.detailedAnalysis;

      // Build list of analyzed files for transparency
      const fileListSummary =
        filesToAnalyze.length < codeFiles.length
          ? `Analyzed ${filesToAnalyze.length.toString()} of ${codeFiles.length.toString()} code files (prioritized: config files first, then src/, then tests). Excluded ${(allFiles.length - codeFiles.length).toString()} media files.`
          : `All ${filesToAnalyze.length.toString()} code files analyzed.`;

      // Format detailed analysis
      let detailedSection = '';
      if (detailedAnalysis) {
        detailedSection = '\n\n## Detailed Technical Analysis\n\n';

        // Tech Stack
        if (detailedAnalysis.techStack) {
          const stack = detailedAnalysis.techStack;
          detailedSection += '### Technology Stack\n\n';
          if (stack.frontend && stack.frontend.length > 0)
            detailedSection += `**Frontend:** ${stack.frontend.join(', ')}\n`;
          if (stack.backend && stack.backend.length > 0)
            detailedSection += `**Backend:** ${stack.backend.join(', ')}\n`;
          if (stack.database && stack.database.length > 0)
            detailedSection += `**Database:** ${stack.database.join(', ')}\n`;
          if (stack.buildTools && stack.buildTools.length > 0)
            detailedSection += `**Build Tools:** ${stack.buildTools.join(', ')}\n`;
          if (stack.otherTools && stack.otherTools.length > 0)
            detailedSection += `**Other Tools:** ${stack.otherTools.join(', ')}\n`;
        }

        // Design Patterns
        if (detailedAnalysis.designPatterns && detailedAnalysis.designPatterns.length > 0) {
          detailedSection += '\n### Design Patterns\n\n';
          for (const pattern of detailedAnalysis.designPatterns) {
            detailedSection += `**${pattern.pattern || 'Pattern'}**\n`;
            if (pattern.location) detailedSection += `- Location: \`${pattern.location}\`\n`;
            if (pattern.example) detailedSection += `- Example: ${pattern.example}\n`;
            if (pattern.assessment) detailedSection += `- Assessment: ${pattern.assessment}\n`;
            detailedSection += '\n';
          }
        }

        // Architectural Layers
        if (
          detailedAnalysis.architecturalLayers &&
          detailedAnalysis.architecturalLayers.length > 0
        ) {
          detailedSection += '### Architectural Layers\n\n';
          for (const layer of detailedAnalysis.architecturalLayers) {
            detailedSection += `**${layer.layer || 'Layer'}**\n`;
            if (layer.location) detailedSection += `- Location: \`${layer.location}\`\n`;
            if (layer.technologies && layer.technologies.length > 0)
              detailedSection += `- Technologies: ${layer.technologies.join(', ')}\n`;
            if (layer.quality) detailedSection += `- Quality: ${layer.quality}\n`;
            detailedSection += '\n';
          }
        }

        // Key Observations
        if (detailedAnalysis.keyObservations && detailedAnalysis.keyObservations.length > 0) {
          detailedSection += '### Key Observations\n\n';
          for (const obs of detailedAnalysis.keyObservations) {
            detailedSection += `- ${obs}\n`;
          }
        }
      }

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary,
        details: `Architectural Style: ${architecturalStyle}

${fileListSummary}${detailedSection}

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
