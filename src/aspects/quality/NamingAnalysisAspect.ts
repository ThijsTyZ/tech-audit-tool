import { z } from 'zod';

import {
  buildNamingAnalysisPrompt,
  namingAnalysisSystemPrompt,
} from '../../prompts/namingAnalysisPrompt';
import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';
import { lineNumberSchema, scoreSchema, severitySchema } from '../../utils/aiStructuredResponse';
import { runChunkedAiAnalysis } from '../../utils/chunkedAiAnalysis';
import { chunkDiffText, splitDiffByFile } from '../../utils/diffContext';
import { fileFilters } from '../../utils/fileFilters';
import { buildPullRequestPromptContext } from '../../utils/promptContext';

const namingResponseSchema = z.object({
  score: scoreSchema.optional(),
  summary: z.string().optional(),
  issues: z
    .array(
      z.object({
        name: z.string(),
        severity: severitySchema.optional(),
        reason: z.string(),
        improvement: z.string(),
        filePath: z.string().optional(),
        line: lineNumberSchema.optional(),
      }),
    )
    .optional(),
});

type NamingAnalysisResult = z.infer<typeof namingResponseSchema>;

const maxChunkLength = 8000;
const maxFilesOutsidePrMode = 10;
const maxFileContentLength = 4000;

function isSourceCodeFile(file: string): boolean {
  return (
    (file.endsWith('.ts') ||
      file.endsWith('.tsx') ||
      file.endsWith('.js') ||
      file.endsWith('.jsx')) &&
    fileFilters.isSourceFile(file)
  );
}

export class NamingAnalysisAspect implements AuditAspect {
  public readonly id = 'naming-analysis' as AspectId;
  public readonly name = 'Naming Conventions (AI)';
  public readonly aiMode = 'required' as const;

  public async run(context: AuditContext): Promise<AspectResult> {
    if (!context.aiService) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'AI Service not available.',
        details: 'Skipping naming analysis because no AI service is configured.',
        issues: [],
      };
    }

    const { codeChunks, fileCount, files } = await this.collectCodeChunks(context);

    if (codeChunks.length === 0) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: context.isPullRequestMode
          ? 'No naming changes found to analyze in this PR.'
          : 'No source code found to analyze.',
        details: context.isPullRequestMode
          ? 'Could not find any .ts/.js files with diffs to analyze.'
          : 'Could not find any .ts/.js files to analyze.',
        issues: [],
      };
    }

    const knownFiles = new Set(files);
    const prPromptContext = buildPullRequestPromptContext(context);
    const prompts = codeChunks.map((codeChunk, index) =>
      buildNamingAnalysisPrompt(prPromptContext, codeChunk, index, codeChunks.length),
    );

    // An AI call or response that fails is not caught here: the runner retries the aspect
    // once and then lists it under failedAspects, instead of scoring the code 0 for it.
    const { results: chunkResults, coverage } = await runChunkedAiAnalysis(context.aiService, {
      systemPrompt: namingAnalysisSystemPrompt,
      prompts,
      schema: namingResponseSchema,
      schemaName: 'naming_analysis',
    });

    return { ...this.mergeResults(chunkResults, knownFiles, fileCount), aiCoverage: coverage };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async collectCodeChunks(context: AuditContext): Promise<{
    readonly codeChunks: ReadonlyArray<string>;
    readonly fileCount: number;
    readonly files: ReadonlyArray<string>;
  }> {
    if (context.isPullRequestMode) {
      const changedFiles = await context.getChangedFiles();
      const sourceFiles = changedFiles.filter((file) => isSourceCodeFile(file));
      if (sourceFiles.length === 0) {
        return { codeChunks: [], fileCount: 0, files: [] };
      }

      let diff = '';
      try {
        diff = await context.getDiff();
      } catch {
        // ignore — diff may be unavailable
      }

      const sourceFileSet = new Set(sourceFiles);
      const relevantDiff = splitDiffByFile(diff)
        .filter((file) => sourceFileSet.has(file.filePath))
        .map((file) => file.diffText)
        .join('\n');

      const codeChunks = chunkDiffText(relevantDiff, maxChunkLength);
      return { codeChunks, fileCount: sourceFiles.length, files: sourceFiles };
    }

    const sourceFiles = context.files.filter((file) => isSourceCodeFile(file));
    const sortedFiles = sourceFiles
      .toSorted((a: string, b: string) => b.length - a.length)
      .slice(0, maxFilesOutsidePrMode);

    let codeSample = '';
    for (const file of sortedFiles) {
      try {
        const content = await context.readFile(file);
        const truncated =
          content.length > maxFileContentLength
            ? `${content.slice(0, maxFileContentLength)}...`
            : content;
        codeSample += `\n--- File: ${file} ---\n${truncated}\n`;
      } catch {
        // ignore
      }
    }

    return {
      codeChunks: codeSample.trim() === '' ? [] : [codeSample],
      fileCount: sortedFiles.length,
      files: sortedFiles,
    };
  }

  private mergeResults(
    chunkResults: ReadonlyArray<NamingAnalysisResult>,
    knownFiles: ReadonlySet<string>,
    fileCount: number,
  ): AspectResult {
    const issues: Array<AuditIssue> = chunkResults.flatMap((result) =>
      (result.issues ?? []).map((issue): AuditIssue => {
        // Only accept file references the AI actually saw, to avoid posting bogus paths
        let filePath: string | undefined;
        if (issue.filePath !== undefined && knownFiles.has(issue.filePath)) {
          filePath = issue.filePath;
        }
        let line: number | undefined;
        if (filePath !== undefined && issue.line !== undefined) {
          line = issue.line;
        }

        return {
          severity: issue.severity ?? 'medium',
          message: `Poor Naming: ${issue.name}`,
          details: `Reason: ${issue.reason}`,
          recommendation: `Rename to: ${issue.improvement}`,
          ...(filePath === undefined ? {} : { filePath }),
          ...(line === undefined ? {} : { line }),
        };
      }),
    );

    const scores = chunkResults.map((result) => result.score ?? 50);
    const averageScore =
      scores.length > 0
        ? Math.round(scores.reduce((sum, score) => sum + score, 0) / scores.length)
        : 50;

    const summary =
      chunkResults.find((result) => result.summary !== undefined)?.summary ??
      'Naming Analysis Complete';

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: averageScore,
      summary,
      details:
        chunkResults.length > 1
          ? `Analyzed ${fileCount.toString()} files for naming conventions, across ${chunkResults.length.toString()} diff chunks.`
          : `Analyzed ${fileCount.toString()} files for naming conventions.`,
      issues,
    };
  }
}
