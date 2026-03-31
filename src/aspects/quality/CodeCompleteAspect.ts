import fastGlob from 'fast-glob';
import fs from 'node:fs';
import path from 'node:path';

import { codeCompleteRules } from './CodeCompleteRules';
import {
  type AuditAspect,
  type AspectResult,
  type AuditContext,
  type AuditIssue,
  type AspectId,
  type RuleId,
} from '../../types';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';
import { defaultIgnoreGlobs } from '../../utils/fileFilters';

export interface EslintResult {
  filePath: string;
  messages: Array<{
    ruleId: RuleId | null;
    severity: number;
    message: string;
    line: number;
    column: number;
  }>;
}

export class CodeCompleteAspect implements AuditAspect {
  public readonly id = 'code-complete' as AspectId;
  public readonly name = 'Code Complete Analysis';

  private readonly dockerImageName = 'eslint-audit:v1.4.24';

  public async run(context: AuditContext): Promise<AspectResult> {
    try {
      console.log(`[CodeComplete] Starting analysis for ${context.projectRoot}...`);

      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      const mountRoot = context.monorepoRoot || context.projectRoot;
      const subProjectPath = path.relative(mountRoot, context.projectRoot);

      const rulesJson = JSON.stringify(codeCompleteRules);
      const ignorePatterns = await this.getIgnorePatterns(context);

      const environmentVariables = {
        ESLINT_RULES: rulesJson,
        ESLINT_IGNORE_PATTERNS: JSON.stringify(ignorePatterns),
        ESLINT_SUBPROJECT_PATH: subProjectPath || '.',
      };

      const output = runDockerContainer(this.dockerImageName, mountRoot, environmentVariables);

      const results = JSON.parse(output) as Array<EslintResult>;

      const issues: Array<AuditIssue> = results.flatMap((fileResult) =>
        fileResult.messages
          .filter((message) => message.ruleId?.startsWith('code-complete/'))
          .map((message) => ({
            severity: message.severity === 2 ? 'high' : 'medium',
            message: `[Code Complete] ${message.message}`,
            details: `Rule: ${message.ruleId}\nFile: ${fileResult.filePath.replace('/project/', '')}:${message.line}:${message.column}`,
            recommendation: this.getRecommendation(message.ruleId),
            filePath: fileResult.filePath.replace('/project/', ''),
            line: message.line,
          })),
      );

      // Count lintable files for density calculation
      const lintPatterns = ['**/*.{js,ts,jsx,tsx,vue,mjs,cjs}'];
      const lintableFiles = await fastGlob(lintPatterns, {
        cwd: context.projectRoot,
        ignore: ignorePatterns,
        onlyFiles: true,
      });
      const fileCount = Math.max(1, lintableFiles.length);

      // Calculate score using weighted density
      let weightedTotal = 0;
      for (const issue of issues) {
        weightedTotal += issue.severity === 'high' ? 5 : 2;
      }
      const weightedIssuesPerFile = weightedTotal / fileCount;

      // Multiplier of 1.5 — these are design principle issues, not bugs
      const deduction = Math.min(100, weightedIssuesPerFile * 1.5);
      const score = Math.round(Math.max(0, 100 - deduction) * 10) / 10;

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary:
          issues.length === 0
            ? 'No architectural issues found.'
            : `Found ${issues.length.toString()} Code Complete issue(s).`,
        details: `Ran architectural and design principle analysis using eslint-plugin-code-complete.\nWeighted Score Calculation:\n- Total Weighted Points: ${weightedTotal.toString()}\n- Files: ${fileCount.toString()}\n- Deducted: ${deduction.toFixed(1)} points`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Code Complete analysis failed.',
        details: error instanceof Error ? error.message : String(error),
        issues: [],
      };
    }
  }

  private async getIgnorePatterns(context: AuditContext): Promise<Array<string>> {
    const { projectRoot } = context;
    let gitignorePatterns: Array<string> = [];
    try {
      const gitignorePath = path.join(projectRoot, '.gitignore');
      if (fs.existsSync(gitignorePath)) {
        const gitignoreContent = await fs.promises.readFile(gitignorePath, 'utf8');
        gitignorePatterns = gitignoreContent
          .split('\n')
          .map((line: string) => line.trim())
          .filter((line: string) => line && !line.startsWith('#') && !line.startsWith('!'));
      }
    } catch {
      // .gitignore doesn't exist or can't be read, that's okay
    }

    return [...new Set([...defaultIgnoreGlobs, ...gitignorePatterns])];
  }

  private getRecommendation(ruleId: RuleId | null): string {
    switch (ruleId) {
      case 'code-complete/no-boolean-params': {
        return 'Avoid using boolean parameters. Use a configuration object or an enum for better readability.';
      }
      case 'code-complete/enforce-meaningful-names': {
        return 'Use more descriptive names. Avoid generic terms like "data", "info", or "value".';
      }
      case 'code-complete/no-magic-numbers-except-zero-one': {
        return 'Assign this numerical value to a descriptive constant.';
      }
      case 'code-complete/no-late-argument-usage': {
        return 'Use function arguments early in the function body to clarify the functions purpose.';
      }
      case 'code-complete/no-late-variable-usage': {
        return 'Keep variable usage close to its declaration to reduce cognitive load.';
      }
      case 'code-complete/low-function-cohesion': {
        return 'Refactor this function. It appears to be performing multiple unrelated tasks.';
      }
      case 'code-complete/low-class-cohesion': {
        return 'Consider splitting this class. It seems to have multiple unrelated responsibilities.';
      }
      default: {
        return 'Follow clean code and "Code Complete" principles to improve maintainability.';
      }
    }
  }
}
