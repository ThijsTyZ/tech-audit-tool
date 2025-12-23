import fs from 'fs';
import path from 'path';

import { codeCompleteRules } from './CodeCompleteRules';
import {
  type AuditAspect,
  type AspectResult,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';

export interface EslintResult {
  filePath: string;
  messages: Array<{
    ruleId: string;
    severity: number;
    message: string;
    line: number;
    column: number;
  }>;
}

export class CodeCompleteAspect implements AuditAspect {
  public readonly id = 'code-complete';
  public readonly name = 'Code Complete Analysis';

  private readonly dockerImageName = 'eslint-audit:v1.4.21';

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
        fileResult.messages.map((message) => ({
          severity: message.severity === 2 ? 'high' : 'medium',
          message: `[Code Complete] ${message.message}`,
          details: `Rule: ${message.ruleId}\nFile: ${fileResult.filePath.replace('/project/', '')}:${message.line}:${message.column}`,
          recommendation: this.getRecommendation(message.ruleId),
          filePath: fileResult.filePath.replace('/project/', ''),
          line: message.line,
        })),
      );

      // Dummy await to satisfy @typescript-eslint/require-await
      await Promise.resolve();

      const score = Math.max(0, 100 - issues.length * 5);

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary:
          issues.length === 0
            ? 'No architectural issues found.'
            : `Found ${issues.length.toString()} Code Complete issue(s).`,
        details:
          'Ran architectural and design principle analysis using eslint-plugin-code-complete.',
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
        const gitignoreContent = await fs.promises.readFile(gitignorePath, 'utf-8');
        gitignorePatterns = gitignoreContent
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith('#') && !line.startsWith('!'));
      }
    } catch {
      // .gitignore doesn't exist or can't be read, that's okay
    }

    // Default ignore patterns to exclude non-source code and artifacts
    const defaultIgnorePatterns = [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/docs/**',
      '**/.storybook/**',
      '**/public/**',
      '**/__mocks__/**',
      '**/__tests__/**',
      '**/__snapshots__/**',
      '**/*.test.{ts,tsx,js,jsx}',
      '**/*.test-d.ts',
      '**/*.spec.{ts,tsx,js,jsx}',
      '**/*.min.js',
      '**/*.bundle.js',
      '**/eslint.config.js',
      '**/babel.config.{js,cjs}',
      '**/commitlint.config.{js,cjs}',
      '**/jest.config.{ts,js}',
      '**/knip.ts',
      '**/mocks.config.cjs',
      '**/.next/**',
      '**/out/**',
    ];

    return [...new Set([...defaultIgnorePatterns, ...gitignorePatterns])];
  }

  private getRecommendation(ruleId: string): string {
    switch (ruleId) {
      case 'code-complete/no-boolean-params':
        return 'Avoid using boolean parameters. Use a configuration object or an enum for better readability.';
      case 'code-complete/enforce-meaningful-names':
        return 'Use more descriptive names. Avoid generic terms like "data", "info", or "value".';
      case 'code-complete/no-magic-numbers-except-zero-one':
        return 'Assign this numerical value to a descriptive constant.';
      case 'code-complete/no-late-argument-usage':
        return 'Use function arguments early in the function body to clarify the functions purpose.';
      case 'code-complete/no-late-variable-usage':
        return 'Keep variable usage close to its declaration to reduce cognitive load.';
      case 'code-complete/low-function-cohesion':
        return 'Refactor this function. It appears to be performing multiple unrelated tasks.';
      case 'code-complete/low-class-cohesion':
        return 'Consider splitting this class. It seems to have multiple unrelated responsibilities.';
      default:
        return 'Follow clean code and "Code Complete" principles to improve maintainability.';
    }
  }
}
