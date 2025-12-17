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
You are an experienced Software Architect conducting a DETAILED technical assessment.

Your task is to provide a COMPREHENSIVE architectural analysis, not just a summary.

IMPORTANT:
- Be SPECIFIC: Name exact libraries, frameworks, patterns used
- Provide CODE EXAMPLES from the actual files you see
- Explain WHY certain patterns are used and their benefits/drawbacks
- This should be a technical deep-dive, not a surface-level review

Analyze the following project:

SOURCE CODE FILES:
${fileTree}

KEY CONFIGURATION:
${configContent}

REQUIRED OUTPUT FORMAT:

You MUST provide a detailed analysis in the following JSON structure:

{
  "score": <number 0-100>,
  "summary": "<1-2 sentence high-level verdict>",
  "architecturalStyle": "<e.g., 'Next.js-based React application with server-side rendering'>",
  "detailedAnalysis": {
    "techStack": {
      "frontend": ["library names with versions if visible"],
      "backend": ["framework names"],
      "database": ["database tech"],
      "buildTools": ["webpack, vite, etc."],
      "otherTools": ["testing frameworks, etc."]
    },
    "designPatterns": [
      {
        "pattern": "<pattern name, e.g., 'Repository Pattern'>",
        "location": "<where it's used, e.g., 'src/repositories/'>",
        "example": "<actual code snippet or file reference>",
        "assessment": "<why it's good/bad here>"
      }
    ],
    "architecturalLayers": [
      {
        "layer": "<e.g., 'Presentation Layer'>",
        "location": "<directory structure>",
        "technologies": ["React", "TailwindCSS"],
        "quality": "<assessment of this layer>"
      }
    ],
    "keyObservations": [
      "<Specific technical observation with evidence>",
      "<e.g., 'Uses React Context for state management (src/contexts/AppContext.tsx) - good for small apps but may not scale'>"
    ]
  },
  "recommendations": [
    {
      "severity": "critical|high|medium|low",
      "message": "<specific recommendation>",
      "details": "<detailed explanation with code references>"
    }
  ]
}

ANALYSIS REQUIREMENTS:

1. **Tech Stack Identification** (REQUIRED)
   Look at package.json dependencies and identify:
   - Frontend frameworks (React, Vue, Angular, Svelte, etc.)
   - State management (Redux, Zustand, MobX, Context API)
   - Backend frameworks (Express, Fastify, NestJS, Next.js API routes)
   - Database libraries (Prisma, TypeORM, Mongoose)
   - Build tools (Webpack, Vite, Turbopack, esbuild)
   - Testing frameworks (Jest, Vitest, Playwright, Cypress)
   - UI libraries (MUI, Ant Design, Chakra, shadcn/ui)

2. **Design Patterns Discovery** (REQUIRED)
   Identify from file structure:
   - Repository pattern (*/repositories/, */repos/)
   - Service pattern (*/services/)
   - Controller pattern (*/controllers/, */api/)
   - Factory pattern (*/factories/)
   - Observer pattern (observable, Subject classes)
   - Dependency injection (constructors, providers)
   - HOC pattern (withAuth, withLayout)
   - Hooks pattern (use*, custom hooks)

3. **Architectural Layers** (REQUIRED)
   Describe the layering:
   - How is the app organized? (by feature? by layer?)
   - Clear separation of concerns?
   - Data flow direction?

4. **Code Examples** (REQUIRED)
   Reference actual files:
   - "State management via Redux store in src/store/index.ts"
   - "API routes follow RESTful pattern in pages/api/"
   - "Component composition in src/components/common/"

SCORING (be realistic 70-85 is normal):
- 90-100: Exceptional architecture, industry best practices
- 80-89: Strong architecture, well-designed
- 70-79: Solid, professional code with minor issues  
- 60-69: Some architectural concerns
- <60: Serious problems

OUTPUT: Valid JSON only, no markdown, no extra text.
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
