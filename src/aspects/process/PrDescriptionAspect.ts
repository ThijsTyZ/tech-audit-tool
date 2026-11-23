import { z } from 'zod';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';
import { scoreSchema, severitySchema } from '../../utils/aiStructuredResponse';
import { runChunkedAiAnalysis } from '../../utils/chunkedAiAnalysis';
import { chunkDiffText, filterDiffToSourceFiles } from '../../utils/diffContext';
import { withUntrustedDataPolicy, wrapUntrustedData } from '../../utils/promptContext';

const prDescriptionResponseSchema = z.object({
  score: scoreSchema.optional(),
  summary: z.string().optional(),
  issues: z
    .array(
      z.object({
        severity: severitySchema.optional(),
        message: z.string().optional(),
        details: z.string().optional(),
        recommendation: z.string().optional(),
      }),
    )
    .optional(),
});

type PrDescriptionResult = z.infer<typeof prDescriptionResponseSchema>;

const maxChunkLength = 8000;
/** Sequential AI calls — cap the count so a very large branch cannot time the aspect out. */
const maxDiffChunks = 10;
const systemPrompt = withUntrustedDataPolicy(
  'You are a critical code reviewer. Output only valid JSON, no trailing commas. Keep explanations brief.',
);

export class PrDescriptionAspect implements AuditAspect {
  public readonly id = 'pr-description' as AspectId;
  public readonly name = 'PR Title & Description (AI)';
  public readonly aiMode = 'required' as const;

  public async run(context: AuditContext): Promise<AspectResult> {
    if (!context.aiService) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'AI Service not available.',
        details: 'Skipping PR title & description analysis because no AI service is configured.',
        issues: [],
      };
    }

    if (!context.isPullRequestMode) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'Not applicable outside pull request review mode.',
        details: 'This aspect only runs when reviewing a pull request.',
        issues: [],
      };
    }

    const title = context.pullRequestTitle ?? '';
    const description = context.pullRequestDescription ?? '';

    // An AI call or response that fails is not caught here: the runner retries the aspect
    // once and then lists it under failedAspects, instead of scoring the code 0 for it.
    const { changedFiles, diffChunks } = await this.collectDiffChunks(context);
    const prompts = diffChunks.map((chunk, index) =>
      this.buildPrompt(title, description, changedFiles, chunk, index, diffChunks.length),
    );

    const { results: chunkResults, coverage } = await runChunkedAiAnalysis(context.aiService, {
      systemPrompt,
      prompts,
      schema: prDescriptionResponseSchema,
      schemaName: 'pr_description_analysis',
    });

    if (chunkResults.length === 0) {
      throw new Error('AI analysis produced no usable results for any diff chunk.');
    }

    return { ...this.mergeResults(chunkResults), aiCoverage: coverage };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async collectDiffChunks(context: AuditContext): Promise<{
    readonly changedFiles: ReadonlyArray<string>;
    readonly diffChunks: ReadonlyArray<string>;
  }> {
    let changedFiles: ReadonlyArray<string> = [];
    try {
      changedFiles = await context.getChangedFiles();
    } catch {
      // ignore — fall back to diff only
    }

    let diff = '';
    try {
      diff = await context.getDiff();
    } catch {
      // ignore — diff may be unavailable
    }

    // The full changed-files list (above) carries the PR's breadth; the diff
    // only needs the source-code changes so a large branch's docs/tooling
    // churn does not explode the chunk count and time out the AI call.
    const diffChunks = chunkDiffText(filterDiffToSourceFiles(diff), maxChunkLength, maxDiffChunks);
    return { changedFiles, diffChunks: diffChunks.length > 0 ? diffChunks : [''] };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private buildPrompt(
    title: string,
    description: string,
    changedFiles: ReadonlyArray<string>,
    diffChunk: string,
    chunkIndex: number,
    totalChunks: number,
  ): string {
    const fileList =
      changedFiles.length > 0 ? changedFiles.join('\n') : '(no changed files detected)';
    const chunkNote =
      totalChunks > 1
        ? `\nNote: this PR's diff is large and has been split into ${totalChunks.toString()} parts; you are reviewing part ${(chunkIndex + 1).toString()} of ${totalChunks.toString()}. Judge the title and description against the changes you can see here.\n`
        : '';

    return `You are a Super Senior Technical Director reviewing a pull request.
Evaluate ONLY the quality of the PR title and description below, judged against the actual code changes.

PR title:
${wrapUntrustedData('PR title', title.length > 0 ? title : '(empty)')}
PR description:
${wrapUntrustedData('PR description', description.length > 0 ? description : '(empty)')}
${chunkNote}
Changed files:
${wrapUntrustedData('changed files', fileList)}

Actual changes in this PR:
${wrapUntrustedData('pull request diff', diffChunk)}

Your criteria:
1. **Descriptiveness**: Is the title clear and specific? Is the description present and informative? Flag empty, too short, or generic titles/descriptions (e.g. "Update", "fix", "WIP", "changes").
2. **Accuracy**: Do the title and description match what the diff actually changes? Flag discrepancies (e.g. the title says "fix typo" but the diff adds a new feature, or the description omits significant changes).
3. **Completeness**: Does the description explain the intent and notable changes well enough for a reviewer?

Output a JSON object with this exact format:
{
  "score": <number 0-100, strict grading where 100 is an excellent, accurate, descriptive title and description>,
  "summary": "<brief summary of the PR title & description quality>",
  "issues": [
    {
      "severity": "critical|high|medium|low",
      "message": "<short description of the problem>",
      "details": "<why is it a problem? be specific>",
      "recommendation": "<how to improve the title or description>"
    }
  ]
}

Only report genuine problems. If the title and description are descriptive and consistent with the changes, return a high score and an empty issues array.
Keep explanations concise to avoid response truncation.`;
  }

  private mergeResults(chunkResults: ReadonlyArray<PrDescriptionResult>): AspectResult {
    const issues: Array<AuditIssue> = chunkResults.flatMap((result) =>
      (result.issues ?? []).map(
        (issue): AuditIssue => ({
          severity: issue.severity ?? 'medium',
          message: issue.message ?? 'PR description issue',
          ...(issue.details === undefined ? {} : { details: issue.details }),
          recommendation:
            issue.recommendation ?? 'Improve the PR title and description to reflect the changes.',
        }),
      ),
    );

    const scores = chunkResults.map((result) => result.score ?? 50);
    const averageScore = Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length);

    const summary =
      chunkResults.find((result) => result.summary !== undefined)?.summary ??
      'PR Title & Description Analysis Complete';

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: averageScore,
      summary,
      details:
        chunkResults.length > 1
          ? `Evaluated whether the PR title and description are descriptive and consistent with the changes, across ${chunkResults.length.toString()} diff chunks.`
          : 'Evaluated whether the PR title and description are descriptive and consistent with the changes.',
      issues,
    };
  }
}
