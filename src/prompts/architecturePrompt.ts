import { type AuditContext } from '../types';
import {
  buildPullRequestPromptContext,
  withUntrustedDataPolicy,
  wrapUntrustedData,
} from '../utils/promptContext';

/** System prompt of the architecture-analysis aspect. */
export const architectureSystemPrompt = withUntrustedDataPolicy(
  'You are an automated code analysis tool. You must output ONLY RAW JSON. Do not use Markdown formatting. Do not explain your output.',
);

/**
 * Prompt for the project structure and config evidence, with one chunk of the PR diff in PR
 * mode.
 */
export function buildArchitecturePrompt(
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
      : `\nPULL REQUEST DIFF:\n${wrapUntrustedData('pull request diff', diffChunk)}\n\nJudge the architectural impact of the diff above in the context of the overall project structure below.\n`;

  return `${buildPullRequestPromptContext(context)}${chunkNote}Analyze this project structure and evidence.
IMPORTANT: Output ONLY valid JSON. No markdown, no conversational text, no preambles.
FILES:
${wrapUntrustedData('files', fileTree)}
CONFIGS:
${wrapUntrustedData('configs', configContent)}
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
