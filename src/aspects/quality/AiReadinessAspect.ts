import {
  assessContentQuality,
  assessContentQualityWithAi,
  formatQualitySummary,
  type AiContentQualityResult,
  type ContentQualityResult,
} from './aiContentAnalysis';
import { assessProjectStructure } from './aiProjectStructure';
import { aiToolRegistry, type AiToolDefinition } from './aiToolRegistry';
import {
  type AiAnalysisCoverage,
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';
import { combineCoverage } from '../../utils/aiStructuredResponse';

interface DetectedTool {
  readonly definition: AiToolDefinition;
  readonly foundFiles: ReadonlyArray<string>;
  readonly content: string;
  readonly quality: ContentQualityResult;
  readonly aiQuality?: AiContentQualityResult;
}

// --- Scoring weights ---
const scoringWeights = {
  toolCoverage: 45,
  contentQuality: 25,
  safety: 5,
  documentation: 10,
  projectStructure: 15,
} as const;

const baseToolPoints = 35;
const bonusToolPoints = 10;

async function tryReadFile(context: AuditContext, path: string): Promise<string> {
  try {
    return await context.readFile(path);
  } catch {
    return '';
  }
}

function findDirectoryMatch(
  context: AuditContext,
  directoryPath: string,
): { readonly isFound: boolean; readonly firstFile: string | undefined } {
  const firstFile = context.files.find((file) => file.startsWith(directoryPath));
  return { isFound: firstFile !== undefined, firstFile };
}

async function detectToolFiles(
  definition: AiToolDefinition,
  context: AuditContext,
): Promise<{ readonly foundFiles: ReadonlyArray<string>; readonly content: string }> {
  const foundFiles: Array<string> = [];
  let content = '';

  for (const filePattern of definition.files) {
    if (filePattern.isDirectory) {
      const match = findDirectoryMatch(context, filePattern.path);
      if (!match.isFound) continue;
      foundFiles.push(filePattern.path);
      if (match.firstFile && content.length === 0) {
        content = await tryReadFile(context, match.firstFile);
      }
    } else {
      const exists = await context.fileExists(filePattern.path);
      if (!exists) continue;
      foundFiles.push(filePattern.path);
      if (content.length === 0) {
        content = await tryReadFile(context, filePattern.path);
      }
    }
  }

  return { foundFiles, content };
}

async function detectTool(
  definition: AiToolDefinition,
  context: AuditContext,
): Promise<DetectedTool | undefined> {
  const { foundFiles, content } = await detectToolFiles(definition, context);

  if (foundFiles.length === 0) {
    return undefined;
  }

  const quality = assessContentQuality(content, definition.contentQualityRules);
  return { definition, foundFiles, content, quality };
}

function calculateToolCoverageScore(detectedInstructions: ReadonlyArray<DetectedTool>): number {
  if (detectedInstructions.length === 0) return 0;

  let score = baseToolPoints;

  const bonusTools = detectedInstructions.length - 1;
  const maxBonusTools = 4;
  score += Math.min(bonusTools / maxBonusTools, 1) * bonusToolPoints;

  return Math.min(score, scoringWeights.toolCoverage);
}

const deterministicWeight = 0.7;
const aiWeight = 0.3;

function getBlendedToolScore(tool: DetectedTool): number {
  if (tool.aiQuality === undefined) {
    return tool.quality.score;
  }

  return deterministicWeight * tool.quality.score + aiWeight * tool.aiQuality.overallScore;
}

function calculateContentQualityScore(detectedTools: ReadonlyArray<DetectedTool>): number {
  if (detectedTools.length === 0) return 0;

  const totalWeight = detectedTools.reduce((sum, tool) => sum + tool.definition.weight, 0);
  if (totalWeight === 0) return 0;

  const weightedScore = detectedTools.reduce(
    (sum, tool) => sum + getBlendedToolScore(tool) * tool.definition.weight,
    0,
  );

  return (weightedScore / totalWeight) * scoringWeights.contentQuality;
}

function calculateSafetyScore(detectedSafety: ReadonlyArray<DetectedTool>): number {
  if (detectedSafety.length === 0) return 0;

  const avgQuality =
    detectedSafety.reduce((sum, tool) => sum + tool.quality.score, 0) / detectedSafety.length;

  return avgQuality * scoringWeights.safety;
}

function calculateDocumentationScore(detectedDocumentation: ReadonlyArray<DetectedTool>): number {
  if (detectedDocumentation.length === 0) return 0;

  const avgQuality =
    detectedDocumentation.reduce((sum, tool) => sum + tool.quality.score, 0) /
    detectedDocumentation.length;

  return avgQuality * scoringWeights.documentation;
}

interface StructureCheck {
  readonly name: string;
  readonly isPassed: boolean;
  readonly detail: string;
}

function formatDetectedTools(detectedTools: ReadonlyArray<DetectedTool>): Array<string> {
  if (detectedTools.length === 0) {
    return ['No AI coding assistant configurations found.'];
  }

  return detectedTools.map((tool) => {
    const filesDisplay = tool.foundFiles.join(', ');
    const qualitySummary = formatQualitySummary(tool.content, tool.quality);
    const aiSuffix =
      tool.aiQuality === undefined ? '' : ` | AI feedback: ${tool.aiQuality.feedback}`;
    return `- ✅ ${tool.definition.name}: ${filesDisplay} (${qualitySummary}${aiSuffix})`;
  });
}

function formatScoringBreakdown(scores: {
  readonly toolCoverage: number;
  readonly contentQuality: number;
  readonly safety: number;
  readonly documentation: number;
  readonly projectStructure: number;
  readonly total: number;
}): Array<string> {
  return [
    '## Scoring Breakdown',
    `- Tool Coverage: ${Math.round(scores.toolCoverage)}/${scoringWeights.toolCoverage}`,
    `- Content Quality: ${Math.round(scores.contentQuality)}/${scoringWeights.contentQuality}`,
    `- Safety: ${Math.round(scores.safety)}/${scoringWeights.safety}`,
    `- Documentation: ${Math.round(scores.documentation)}/${scoringWeights.documentation}`,
    `- Project Structure: ${Math.round(scores.projectStructure)}/${scoringWeights.projectStructure}`,
    `- Total: ${Math.round(scores.total)}/100`,
  ];
}

function formatSafetySection(
  detectedSafety: ReadonlyArray<DetectedTool>,
  missingSafety: ReadonlyArray<AiToolDefinition>,
): Array<string> {
  const lines: Array<string> = ['## AI Safety'];
  const detected = detectedSafety.map(
    (tool) => `- ✅ ${tool.definition.name}: ${tool.foundFiles.join(', ')}`,
  );
  const missing = missingSafety.map((tool) => `- ❌ ${tool.name}: not found`);
  return [...lines, ...detected, ...missing];
}

function formatDocumentationSection(
  detectedDocumentation: ReadonlyArray<DetectedTool>,
): Array<string> {
  if (detectedDocumentation.length === 0) {
    return ['## AI Documentation', '- ❌ No AI documentation found'];
  }

  return [
    '## AI Documentation',
    ...detectedDocumentation.map((tool) => {
      const qualitySummary = formatQualitySummary(tool.content, tool.quality);
      return `- ✅ ${tool.definition.name}: ${tool.foundFiles.join(', ')} (${qualitySummary})`;
    }),
  ];
}

function formatStructureSection(structureDetails: ReadonlyArray<StructureCheck>): Array<string> {
  return [
    '## Project AI-Friendliness',
    ...structureDetails.map((check) => {
      const icon = check.isPassed ? '✅' : '❌';
      return `- ${icon} ${check.name}: ${check.detail}`;
    }),
  ];
}

function formatDetails(
  detectedInstructions: ReadonlyArray<DetectedTool>,
  detectedSafety: ReadonlyArray<DetectedTool>,
  missingSafety: ReadonlyArray<AiToolDefinition>,
  detectedDocumentation: ReadonlyArray<DetectedTool>,
  structureDetails: ReadonlyArray<StructureCheck>,
  scores: {
    readonly toolCoverage: number;
    readonly contentQuality: number;
    readonly safety: number;
    readonly documentation: number;
    readonly projectStructure: number;
    readonly total: number;
  },
): string {
  const sections: ReadonlyArray<ReadonlyArray<string>> = [
    ['## AI Tools Detected', ...formatDetectedTools(detectedInstructions)],
    formatSafetySection(detectedSafety, missingSafety),
    formatDocumentationSection(detectedDocumentation),
    formatStructureSection(structureDetails),
    formatScoringBreakdown(scores),
  ];

  return sections.map((section) => section.join('\n')).join('\n\n');
}

function buildIssues(
  detectedInstructions: ReadonlyArray<DetectedTool>,
  detectedSafety: ReadonlyArray<DetectedTool>,
  detectedDocumentation: ReadonlyArray<DetectedTool>,
  stubTools: ReadonlyArray<DetectedTool>,
  structureScore: number,
): Array<AuditIssue> {
  const issues: Array<AuditIssue> = [];

  if (detectedInstructions.length === 0) {
    issues.push({
      severity: 'high',
      message: 'No AI coding assistant configurations found',
      recommendation:
        'Add at least one AI tool configuration (e.g., CLAUDE.md, .cursorrules, .github/copilot-instructions.md) to guide AI assistants working on this project.',
    });
  }

  for (const tool of stubTools) {
    const firstFile = tool.foundFiles[0];
    issues.push({
      severity: 'medium',
      message: `${tool.definition.name} configuration appears to be a stub`,
      ...(firstFile === undefined ? {} : { filePath: firstFile }),
      recommendation: `Expand the ${tool.definition.name} configuration with meaningful instructions, conventions, and project-specific guidance.`,
    });
  }

  if (detectedSafety.length === 0) {
    issues.push({
      severity: 'low',
      message: 'No AI safety configuration found',
      recommendation:
        'Add a .aiexclude file to prevent AI tools from accessing sensitive files (credentials, env files, etc.).',
    });
  }

  if (detectedDocumentation.length === 0) {
    issues.push({
      severity: 'low',
      message: 'No AI-specific documentation found',
      recommendation:
        'Add an AI.md or docs/ai.md documenting how AI tools should be used in this project.',
    });
  }

  if (structureScore < 0.5) {
    issues.push({
      severity: 'info',
      message: 'Project structure could be more AI-friendly',
      recommendation:
        'Ensure README.md is comprehensive, add CONTRIBUTING.md, use a src/ directory, and include a package.json description to help AI tools understand the project.',
    });
  }

  return issues;
}

const maxAiChecks = 3;

interface AiQualityEnrichment {
  readonly tools: Array<DetectedTool>;
  /** Undefined when no AI call was made. */
  readonly coverage: AiAnalysisCoverage | undefined;
}

async function enrichWithAiQuality(
  tools: ReadonlyArray<DetectedTool>,
  context: AuditContext,
): Promise<AiQualityEnrichment> {
  if (context.aiService === undefined) {
    return { tools: [...tools], coverage: undefined };
  }

  const aiService = context.aiService;
  const eligibleTools = tools.filter((tool) => tool.quality.qualityLabel !== 'stub');
  const toolsToCheck = eligibleTools.slice(0, maxAiChecks);

  const aiResults = await Promise.all(
    toolsToCheck.map((tool) =>
      assessContentQualityWithAi(aiService, tool.definition.name, tool.content),
    ),
  );

  const aiMap = new Map<string, AiContentQualityResult>();
  for (const [index, assessment] of aiResults.entries()) {
    const tool = toolsToCheck[index];
    if (assessment.result !== undefined && tool !== undefined) {
      aiMap.set(tool.definition.id, assessment.result);
    }
  }

  const coverages = aiResults
    .map((assessment) => assessment.coverage)
    .filter((coverage) => coverage !== undefined);
  return {
    tools: tools.map((tool) => {
      const aiResult = aiMap.get(tool.definition.id);
      return aiResult === undefined ? tool : { ...tool, aiQuality: aiResult };
    }),
    coverage: coverages.length === 0 ? undefined : combineCoverage(coverages),
  };
}

function getSummary(total: number): string {
  if (total >= 80) return 'Project is well-configured for AI-assisted development.';
  if (total >= 50) return 'Project has some AI configuration but could be improved.';
  if (total >= 20) return 'Project is missing most AI configuration.';
  return 'Project has no AI coding assistant configuration.';
}

export class AiReadinessAspect implements AuditAspect {
  public readonly id = 'ai-readiness' as AspectId;
  public readonly name = 'AI Readiness';
  public readonly aiMode = 'optional' as const;

  public async run(context: AuditContext): Promise<AspectResult> {
    // 1. Detect all tools from registry
    const detectionResults = await Promise.all(
      aiToolRegistry.map((definition) => detectTool(definition, context)),
    );

    let allDetected = detectionResults.filter(
      (result): result is DetectedTool => result !== undefined,
    );

    // 2. Optional AI-powered content quality assessment
    const aiEnrichment = await enrichWithAiQuality(allDetected, context);
    allDetected = aiEnrichment.tools;

    // 3. Split by category
    const detectedInstructions = allDetected.filter(
      (tool) => tool.definition.category === 'instructions',
    );
    const detectedSafety = allDetected.filter((tool) => tool.definition.category === 'safety');
    const detectedDocumentation = allDetected.filter(
      (tool) => tool.definition.category === 'documentation',
    );

    const missingSafety = aiToolRegistry.filter(
      (definition) =>
        definition.category === 'safety' &&
        !detectedSafety.some((detected) => detected.definition.id === definition.id),
    );

    // 4. Identify stubs
    const stubTools = allDetected.filter((tool) => tool.quality.qualityLabel === 'stub');

    // 5. Calculate per-category scores
    const toolCoverageScore = calculateToolCoverageScore(detectedInstructions);
    const contentQualityScore = calculateContentQualityScore(allDetected);
    const safetyScore = calculateSafetyScore(detectedSafety);
    const documentationScore = calculateDocumentationScore(detectedDocumentation);

    // 6. Assess project structure
    const structureResult = await assessProjectStructure(context);
    const projectStructureScore = structureResult.score * scoringWeights.projectStructure;

    // 7. Calculate total
    const total = Math.round(
      Math.min(
        100,
        toolCoverageScore +
          contentQualityScore +
          safetyScore +
          documentationScore +
          projectStructureScore,
      ),
    );

    // 8. Build output
    const scores = {
      toolCoverage: toolCoverageScore,
      contentQuality: contentQualityScore,
      safety: safetyScore,
      documentation: documentationScore,
      projectStructure: projectStructureScore,
      total,
    };

    const details = formatDetails(
      detectedInstructions,
      detectedSafety,
      missingSafety,
      detectedDocumentation,
      structureResult.checks,
      scores,
    );

    const issues = buildIssues(
      detectedInstructions,
      detectedSafety,
      detectedDocumentation,
      stubTools,
      structureResult.score,
    );

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: total,
      summary: getSummary(total),
      details,
      issues,
      ...(aiEnrichment.coverage === undefined ? {} : { aiCoverage: aiEnrichment.coverage }),
    };
  }
}
