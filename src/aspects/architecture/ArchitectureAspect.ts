import ignore from 'ignore';
import path from 'node:path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type Severity,
  type AspectId,
} from '../../types';
import { runChunkedAiAnalysis } from '../../utils/chunkedAiAnalysis';
import { chunkDiffText } from '../../utils/diffContext';
import { buildPullRequestPromptContext } from '../../utils/promptContext';

interface ArchitectureRecommendation {
  severity?: string;
  message?: string;
  details?: string;
  filePath?: string;
  line?: number;
  recommendation?: string;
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

const maxChunkLength = 8000;
const systemPrompt =
  'You are an automated code analysis tool. You must output ONLY RAW JSON. Do not use Markdown formatting. Do not explain your output.';

export class ArchitectureAspect implements AuditAspect {
  public readonly id = 'architecture-analysis' as AspectId;
  public readonly name = 'Architecture Analysis (AI)';
  public readonly aiMode = 'required' as const;
  public async run(context: AuditContext): Promise<AspectResult> {
    if (!context.aiService) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'AI Service not available.',
        details: 'Skipping architecture analysis because no AI service is configured.',
        issues: [],
      };
    }

    const { filesToAnalyze, codeFilesCount, totalFilesCount } = await this.gatherFiles(context);
    const fileTree = filesToAnalyze.join('\n');
    const configContent = await this.gatherConfigContents(context);
    const diffChunks = await this.gatherDiffChunks(context);

    try {
      const prompts =
        diffChunks.length > 0
          ? diffChunks.map((diffChunk, index) =>
              this.constructPrompt(
                fileTree,
                configContent,
                context,
                diffChunk,
                index,
                diffChunks.length,
              ),
            )
          : [this.constructPrompt(fileTree, configContent, context)];

      const chunkResults = await runChunkedAiAnalysis<ArchitectureAnalysisResult>(
        context.aiService,
        systemPrompt,
        prompts,
        (response) => this.parseAiResponse(response),
      );

      return this.mergeResults(
        chunkResults,
        new Set(filesToAnalyze),
        filesToAnalyze,
        codeFilesCount,
        totalFilesCount,
      );
    } catch (error) {
      console.error('AI Analysis failed:', error);
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'AI Analysis Failed',
        details: `Error: ${error instanceof Error ? error.message : String(error)}`,
        issues: [
          { severity: 'medium', message: 'AI Analysis failed', recommendation: 'Check API keys.' },
        ],
      };
    }
  }

  private async gatherFiles(context: AuditContext): Promise<{
    filesToAnalyze: Array<string>;
    codeFilesCount: number;
    totalFilesCount: number;
  }> {
    const ignoreInstance = ignore();
    try {
      if (await context.fileExists('.gitignore')) {
        const gitignoreContent = await context.readFile('.gitignore');
        ignoreInstance.add(gitignoreContent);
      }
    } catch {
      /* ignore */
    }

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

    const baseFiles = context.isPullRequestMode ? await context.getChangedFiles() : context.files;
    const allFiles = baseFiles.filter((file) => {
      // The `ignore` package requires paths to be relative to the root it was initialized for.
      const relativePath = path.relative(context.projectRoot, file);
      // If the path is outside the project root (e.g. starts with '..'), we shouldn't test it
      if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) return false;
      return !ignoreInstance.ignores(relativePath);
    });
    const codeFiles = allFiles.filter((file) => !this.isMediaFile(file));

    // Fix sonarjs/no-misleading-array-reverse by separating sort
    codeFiles.sort((a, b) => this.getFilePriority(a) - this.getFilePriority(b));
    const filesToAnalyze = codeFiles.slice(0, 500);

    return {
      filesToAnalyze,
      codeFilesCount: codeFiles.length,
      totalFilesCount: allFiles.length,
    };
  }

  private isMediaFile(file: string): boolean {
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
      '.pdf',
    ];
    return mediaExtensions.some((extension) => file.toLowerCase().endsWith(extension));
  }

  private getFilePriority(file: string): number {
    if (
      file.endsWith('package.json') ||
      file.endsWith('tsconfig.json') ||
      file.endsWith('README.md') ||
      file.includes('config')
    )
      return 1;
    if (file.includes('/src/') && !file.includes('.test.') && !file.includes('.spec.')) return 2;
    if (!file.includes('.test.') && !file.includes('.spec.')) return 3;
    return 4;
  }

  private async gatherConfigContents(context: AuditContext): Promise<string> {
    let content = '';
    const configFiles = ['package.json', 'tsconfig.json', 'README.md'];
    for (const file of configFiles) {
      if (await context.fileExists(file)) {
        try {
          const raw = await context.readFile(file);
          const truncated = raw.length > 2000 ? `${raw.slice(0, 2000)}... (truncated)` : raw;
          content += `\n--- ${file} ---\n${truncated}\n`;
        } catch {
          /* ignore */
        }
      }
    }
    return content;
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async gatherDiffChunks(context: AuditContext): Promise<ReadonlyArray<string>> {
    if (!context.isPullRequestMode) {
      return [];
    }

    let diff = '';
    try {
      diff = await context.getDiff();
    } catch {
      // ignore — diff may be unavailable
    }

    return diff.trim() === '' ? [] : chunkDiffText(diff, maxChunkLength);
  }

  private constructPrompt(
    fileTree: string,
    configContent: string,
    context: AuditContext,
    diffChunk?: string,
    chunkIndex?: number,
    totalChunks?: number,
  ): string {
    const chunkNote =
      totalChunks !== undefined && totalChunks > 1 && chunkIndex !== undefined
        ? `\nNote: this PR's diff is large and has been split into ${totalChunks.toString()} parts; you are reviewing part ${(chunkIndex + 1).toString()} of ${totalChunks.toString()}.\n`
        : '';
    const diffSection =
      diffChunk === undefined
        ? ''
        : `\nPULL REQUEST DIFF:\n${diffChunk}\n\nJudge the architectural impact of the diff above in the context of the overall project structure below.\n`;

    return `${buildPullRequestPromptContext(context)}${chunkNote}Analyze this project structure and evidence.
IMPORTANT: Output ONLY valid JSON. No markdown, no conversational text, no preambles.
FILES:
${fileTree}
CONFIGS:
${configContent}
${diffSection}
Pay special attention to these architectural anti-patterns and include them in recommendations if found:
1. Inconsistent import strategies: files mixing static imports (top-level) with dynamic imports (inside functions) for similar modules. Flag when both patterns coexist without clear justification (e.g. lazy loading).
2. Unnecessary wrapper objects: functions returning single-property objects like { context } that are immediately destructured by callers. The wrapper adds no value.
3. Single-responsibility violations: files or functions that handle multiple unrelated concerns.
4. Inconsistent error handling: mixing try/catch, .catch(), and unhandled promises within the same module.
5. Overly complex module boundaries: circular or deeply nested import chains.
6. Mixed concerns: API calls (fetch, axios) directly inside UI component files instead of in dedicated hooks or service modules.
7. Business logic in frontend only: complex calculations, validation rules, or authorization logic implemented only in .tsx/.vue files without backend equivalents.
8. Inconsistent state management: mixing multiple state management approaches (Redux + Context + Zustand) without clear boundaries.
9. "God components": oversized components (300+ lines) that handle routing, state, API calls, and rendering in a single file.

Expected JSON Structure:
{
  "score": <number 0-100>,
  "summary": "<string summary>",
  "architecturalStyle": "<string style>",
  "detailedAnalysis": {
    "techStack": { "frontend": [], "backend": [], "database": [], "buildTools": [] },
    "designPatterns": [{ "pattern": "...", "assessment": "..." }],
    "architecturalLayers": [],
    "keyObservations": []
  },
  "recommendations": [{ "severity": "medium", "message": "...", "details": "...", "filePath": "...", "line": 1, "recommendation": "..." }]
}

Rules for recommendations:
- "filePath" MUST be one of the exact paths from FILES above (repo-relative). Omit it if the issue is not tied to a specific file.
- "line" is the 1-based line number the issue applies to. Only include it when you are confident (e.g. a line you saw in CONFIGS). Omit it otherwise.
- For project-wide issues, point at the most relevant config file (e.g. tsconfig.json for compiler settings, package.json for dependency issues).
- "recommendation" is a concrete, actionable fix instruction (what to change and to what value), not a restatement of the problem.
`;
  }

  private parseAiResponse(response: string): ArchitectureAnalysisResult {
    try {
      // 1. Strip markdown code blocks if present
      let cleanResponse = response.trim();
      if (cleanResponse.startsWith('```json')) {
        cleanResponse = cleanResponse.replace(/^```json/, '').replace(/```$/, '');
      } else if (cleanResponse.startsWith('```')) {
        cleanResponse = cleanResponse.replace(/^```/, '').replace(/```$/, '');
      }

      // 2. Find the first JSON object if there's extra text
      const jsonStart = cleanResponse.indexOf('{');
      const jsonEnd = cleanResponse.lastIndexOf('}');

      if (jsonStart !== -1 && jsonEnd !== -1 && jsonEnd > jsonStart) {
        cleanResponse = cleanResponse.slice(jsonStart, jsonEnd + 1);
        return JSON.parse(cleanResponse) as ArchitectureAnalysisResult;
      }

      throw new Error('No JSON object found in response');
    } catch (error) {
      console.error('Failed to parse AI response. Raw output:', response);
      throw new Error(`Parse error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private mapRecommendationsToIssues(
    recs: Array<ArchitectureRecommendation>,
    knownFiles: ReadonlySet<string>,
  ): Array<AuditIssue> {
    return recs.map((rec) => {
      // Only accept file references the AI could actually have seen, to avoid posting bogus paths
      let filePath: string | undefined;
      if (rec.filePath !== undefined && knownFiles.has(rec.filePath)) {
        filePath = rec.filePath;
      }
      let line: number | undefined;
      if (filePath !== undefined && typeof rec.line === 'number' && rec.line > 0) {
        line = Math.floor(rec.line);
      }

      return {
        severity: (rec.severity || 'medium') as Severity,
        message: rec.message || 'Architectural Recommendation',
        ...(rec.details ? { details: rec.details } : {}),
        recommendation: rec.recommendation || rec.details || rec.message || 'Review architecture',
        ...(filePath === undefined ? {} : { filePath }),
        ...(line === undefined ? {} : { line }),
      };
    });
  }

  private formatDetailedAnalysis(analysis?: DetailedAnalysis): string {
    if (!analysis) return '';
    let section = '\n\n## Detailed Technical Analysis\n\n';
    if (analysis.techStack) {
      const s = analysis.techStack;
      if (s.frontend?.length) section += `**Frontend:** ${s.frontend.join(', ')}\n`;
      if (s.backend?.length) section += `**Backend:** ${s.backend.join(', ')}\n`;
      if (s.buildTools?.length) section += `**Build Tools:** ${s.buildTools.join(', ')}\n`;
    }
    if (analysis.designPatterns?.length) {
      section += '\n### Design Patterns\n';
      for (const p of analysis.designPatterns) section += `- **${p.pattern}**: ${p.assessment}\n`;
    }
    if (analysis.keyObservations?.length) {
      section += '\n### Key Observations\n';
      for (const o of analysis.keyObservations) section += `- ${o}\n`;
    }
    return section;
  }

  private formatAuditDetails(
    style: string,
    files: Array<string>,
    codeCount: number,
    totalCount: number,
    analysis: string,
    chunkCount: number,
  ): string {
    // Fix sonarjs/no-nested-template-literals
    const fileList = files.map((f) => `- ${f}`).join('\n');
    const chunkNote =
      chunkCount > 1 ? ` Analyzed across ${chunkCount.toString()} diff chunks.` : '';
    return `Style: ${style}\n\nAnalyzed ${files.length} of ${codeCount} code files. Excluded ${totalCount - codeCount} media files.${chunkNote}\n${analysis}\n\nFiles:\n${fileList}`;
  }

  private mergeResults(
    chunkResults: ReadonlyArray<ArchitectureAnalysisResult>,
    knownFiles: ReadonlySet<string>,
    filesToAnalyze: Array<string>,
    codeFilesCount: number,
    totalFilesCount: number,
  ): AspectResult {
    const issues = chunkResults.flatMap((result) =>
      this.mapRecommendationsToIssues(result.recommendations ?? [], knownFiles),
    );

    const scores = chunkResults.map((result) => result.score ?? 50);
    const averageScore =
      scores.length > 0
        ? Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length)
        : 50;

    // The overall architectural style/tech-stack analysis is a holistic,
    // project-wide judgment that doesn't make sense to average across chunks
    // that each only saw part of the diff — use the first chunk's, since it's
    // always derived from the full file tree + configs regardless of chunk.
    const primaryResult = chunkResults[0];
    const summary =
      chunkResults.find((result) => result.summary !== undefined)?.summary ??
      'AI Analysis Complete';
    const detailedSection = this.formatDetailedAnalysis(primaryResult?.detailedAnalysis);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: averageScore,
      summary,
      details: this.formatAuditDetails(
        primaryResult?.architecturalStyle ?? 'Unknown',
        filesToAnalyze,
        codeFilesCount,
        totalFilesCount,
        detailedSection,
        chunkResults.length,
      ),
      issues,
    };
  }
}
