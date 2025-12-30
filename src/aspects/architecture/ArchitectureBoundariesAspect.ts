import fs from 'node:fs';
import path from 'node:path';

import { architectureBoundariesRules } from './ArchitectureBoundariesRules';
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

export class ArchitectureBoundariesAspect implements AuditAspect {
  public readonly id = 'architecture-boundaries' as AspectId;
  public readonly name = 'Layered Architecture Boundaries';

  private readonly dockerImageName = 'eslint-audit:v1.4.24';

  public async run(context: AuditContext): Promise<AspectResult> {
    try {
      console.log(`[Boundaries] Starting analysis for ${context.projectRoot}...`);

      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      const mountRoot = context.monorepoRoot || context.projectRoot;
      const subProjectPath = path.relative(mountRoot, context.projectRoot);

      const ignorePatterns = await this.getIgnorePatterns(context);
      const settings = {
        'boundaries/elements': this.getElements(),
      };

      const environmentVariables = {
        ESLINT_RULES: JSON.stringify(architectureBoundariesRules),
        ESLINT_SETTINGS: JSON.stringify(settings),
        ESLINT_IGNORE_PATTERNS: JSON.stringify(ignorePatterns),
        ESLINT_SUBPROJECT_PATH: subProjectPath || '.',
      };

      const output = runDockerContainer(this.dockerImageName, mountRoot, environmentVariables);

      const results = JSON.parse(output) as Array<EslintResult>;

      const issues: Array<AuditIssue> = results.flatMap((fileResult) =>
        fileResult.messages
          .filter((message) => message.ruleId?.startsWith('boundaries/'))
          .map((message) => ({
            severity: message.severity === 2 ? 'high' : 'medium',
            message: `[Architecture] ${message.message}`,
            details: `Rule: ${message.ruleId}\nFile: ${fileResult.filePath.replace('/project/', '')}:${message.line}:${message.column}`,
            recommendation: this.getRecommendation(message.message),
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
            ? 'No architectural boundary violations found.'
            : `Found ${issues.length.toString()} architectural boundary violation(s).`,
        details:
          'Analyzed interactions between project layers (components, services, api, utils) using eslint-plugin-boundaries.',
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Architecture boundaries analysis failed.',
        details: error instanceof Error ? error.message : String(error),
        issues: [],
      };
    }
  }

  private getElements(): Array<{ type: string; pattern: string }> {
    return [
      { type: 'components', pattern: 'src/components/**' },
      { type: 'pages', pattern: 'src/pages/**' },
      { type: 'app', pattern: 'src/app/**' },
      { type: 'services', pattern: 'src/services/**' },
      { type: 'api', pattern: 'src/api/**' },
      { type: 'utils', pattern: 'src/utils/**' },
      { type: 'helpers', pattern: 'src/helpers/**' },
      { type: 'hooks', pattern: 'src/hooks/**' },
      { type: 'store', pattern: 'src/store/**' },
      { type: 'redux', pattern: 'src/redux/**' },
      { type: 'types', pattern: 'src/types/**' },
      { type: 'constants', pattern: 'src/constants/**' },
      { type: 'features', pattern: 'src/features/**' },
    ];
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
          .map((line: string) => line.trim())
          .filter((line: string) => line && !line.startsWith('#') && !line.startsWith('!'));
      }
    } catch {
      // .gitignore doesn't exist or can't be read, that's okay
    }

    return [...new Set([...defaultIgnoreGlobs, ...gitignorePatterns])];
  }

  private getRecommendation(message: string): string {
    if (message.includes('not allowed to import')) {
      return 'Refactor the code to move the shared logic to a lower-level layer (like utils or types) or use a more appropriate layer for this functionality.';
    }
    return 'Ensure strict separation of concerns between your architectural layers. Higher-level layers (pages, components) should not be imported by lower-level layers (api, utils).';
  }
}
