import fs from 'node:fs';
import path from 'node:path';

import { angularEslintRules, angularTemplateEslintRules } from './AngularEslintRules';
import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
  type RuleId,
} from '../../types';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';
import { applyPullRequestFilter, isAspectResult } from '../../utils/pullRequestFilter';

interface EslintMessage {
  ruleId: RuleId | null;
  severity: number;
  message: string;
  line: number;
  column: number;
}

interface EslintResult {
  filePath: string;
  messages: Array<EslintMessage>;
  errorCount: number;
  warningCount: number;
}

export class AngularEslintAspect implements AuditAspect {
  public readonly id = 'angular-eslint' as AspectId;
  public readonly name = 'Angular ESLint Analysis';

  private readonly dockerImageName = 'eslint-audit:v1.5.0';

  public async run(context: AuditContext): Promise<AspectResult> {
    try {
      const isAngularProject = await this.detectAngular(context);
      if (!isAngularProject) {
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 100,
          summary: 'Angular not found in this project. Skipping analysis.',
          details: 'Neither @angular/core dependency nor Angular-specific files were found.',
          issues: [],
        };
      }

      // Ensure Docker image is built
      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      const mountRoot = context.monorepoRoot || context.projectRoot;
      const subProjectPath = path.relative(mountRoot, context.projectRoot);

      const ignorePatterns = await this.getIgnorePatterns(context);

      // Run ESLint in Docker container with environment variables.
      // Component (.ts) rules go through ESLINT_RULES; template (.html) rules
      // through ESLINT_TEMPLATE_RULES since they use a separate parser/plugin.
      const environmentVariables = {
        ESLINT_RULES: JSON.stringify(angularEslintRules),
        ESLINT_TEMPLATE_RULES: JSON.stringify(angularTemplateEslintRules),
        ESLINT_IGNORE_PATTERNS: JSON.stringify(ignorePatterns),
        ESLINT_SUBPROJECT_PATH: subProjectPath || '.',
      };

      const output = runDockerContainer(this.dockerImageName, mountRoot, environmentVariables);

      const results = JSON.parse(output) as Array<EslintResult>;
      let { issues, errorCount, warningCount } = this.processResults(context, results);

      // In PR mode, filter issues to only changed files
      if (context.isPullRequestMode) {
        const pullRequestResult = await applyPullRequestFilter(
          context,
          issues,
          this.id,
          this.name,
          'Angular ESLint',
        );
        if (isAspectResult(pullRequestResult)) return pullRequestResult;
        ({ errorCount, warningCount } = pullRequestResult);
        issues = [...pullRequestResult.issues];
      }

      const totalIssues = errorCount + warningCount;
      const score = Math.max(0, 100 - totalIssues * 2);

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary:
          totalIssues === 0
            ? 'No Angular ESLint issues found.'
            : `Found ${totalIssues.toString()} Angular ESLint issue(s).`,
        details: `Ran Angular-specific ESLint analysis (components + templates) using Docker.\nErrors: ${errorCount.toString()}, Warnings: ${warningCount.toString()}`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Angular ESLint Analysis failed.',
        details: `Error: ${error instanceof Error ? error.message : String(error)}`,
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
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith('#') && !line.startsWith('!'));
      }
    } catch {
      // .gitignore doesn't exist, that's okay
    }

    const defaultIgnorePatterns = [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/.angular/**',
    ];

    return [...new Set([...defaultIgnorePatterns, ...gitignorePatterns])];
  }

  private processResults(
    context: AuditContext,
    results: Array<EslintResult>,
  ): { issues: Array<AuditIssue>; errorCount: number; warningCount: number } {
    const issues: Array<AuditIssue> = [];
    let errorCount = 0;
    let warningCount = 0;

    for (const result of results) {
      for (const message of result.messages) {
        // Only include Angular-related issues to avoid noise from general rules.
        // This matches both '@angular-eslint/' and '@angular-eslint/template/'.
        if (message.ruleId && message.ruleId.startsWith('@angular-eslint/')) {
          if (message.severity === 2) {
            errorCount++;
          } else {
            warningCount++;
          }
          issues.push(this.mapMessageToIssue(context, result.filePath, message));
        }
      }
    }

    return { issues, errorCount, warningCount };
  }

  private mapMessageToIssue(
    context: AuditContext,
    filePath: string,
    message: EslintMessage,
  ): AuditIssue {
    let hostFilePath = filePath;
    const mountRoot = context.monorepoRoot || context.projectRoot;

    if (hostFilePath.startsWith('/project/')) {
      hostFilePath = path.join(mountRoot, hostFilePath.replace('/project/', ''));
    } else if (hostFilePath.startsWith('/project')) {
      hostFilePath = path.join(mountRoot, hostFilePath.replace('/project', ''));
    }

    const relativePath = path.relative(context.projectRoot, hostFilePath);

    const line = message.line || 0;
    const column = message.column || 0;
    const locationInfo = line > 0 ? `${line}:${column}` : 'unknown location';

    return {
      severity: message.severity === 2 ? 'medium' : 'low',
      message: `[Angular] ${message.message}`,
      filePath: relativePath,
      line: message.line,
      details: `Rule: ${message.ruleId}\nFile: ${relativePath}:${locationInfo}`,
      recommendation: 'Fix the reported Angular ESLint issue.',
    };
  }

  private async detectAngular(context: AuditContext): Promise<boolean> {
    const hasAngularFiles = context.files.some(
      (file) => file.endsWith('.component.ts') || file === 'angular.json',
    );
    if (hasAngularFiles) return true;

    try {
      if (await context.fileExists('package.json')) {
        const content = await context.readFile('package.json');
        const packageData = JSON.parse(content) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const hasAngularDep = Boolean(
          packageData.dependencies?.['@angular/core'] ||
          packageData.devDependencies?.['@angular/core'],
        );
        if (hasAngularDep) return true;
      }
    } catch {
      // Ignore
    }

    return false;
  }
}
