import fs from 'node:fs';
import path from 'node:path';

import { reactEslintRules } from './ReactEslintRules';
import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
  type RuleId,
} from '../../types';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';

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

export class ReactEslintAspect implements AuditAspect {
  public readonly id = 'react-eslint' as AspectId;
  public readonly name = 'React ESLint Analysis';

  private readonly dockerImageName = 'eslint-audit:v1.4.17';

  public async run(context: AuditContext): Promise<AspectResult> {
    try {
      const isReactProject = await this.detectReact(context);
      if (!isReactProject) {
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 100,
          summary: 'React not found in this project. Skipping analysis.',
          details: 'Neither react dependency nor React-specific files were found.',
          issues: [],
        };
      }

      // Ensure Docker image is built
      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      const mountRoot = context.monorepoRoot || context.projectRoot;
      const subProjectPath = path.relative(mountRoot, context.projectRoot);

      const ignorePatterns = await this.getIgnorePatterns(context);

      // Run ESLint in Docker container with environment variables
      const environmentVariables = {
        ESLINT_RULES: JSON.stringify(reactEslintRules),
        ESLINT_IGNORE_PATTERNS: JSON.stringify(ignorePatterns),
        ESLINT_SUBPROJECT_PATH: subProjectPath || '.',
      };

      const output = runDockerContainer(this.dockerImageName, mountRoot, environmentVariables);

      const results = JSON.parse(output) as Array<EslintResult>;
      let { issues, errorCount, warningCount } = this.processResults(context, results);

      // In PR mode, filter issues to only changed files
      if (context.isPrMode) {
        const changedFiles = await context.getChangedFiles();
        issues = issues.filter((issue) => {
          if (!issue.filePath) return false;
          const absolutePath = path.resolve(context.projectRoot, issue.filePath);
          return changedFiles.includes(absolutePath);
        });
        errorCount = issues.filter((issue) => issue.severity !== 'low').length;
        warningCount = issues.filter((issue) => issue.severity === 'low').length;

        if (issues.length === 0) {
          return {
            aspectId: this.id,
            aspectName: this.name,
            score: 100,
            summary: 'No React ESLint issues in changed files.',
            details: 'No issues found in files modified in this PR.',
            issues: [],
          };
        }
      }

      const totalIssues = errorCount + warningCount;
      const score = Math.max(0, 100 - totalIssues * 2);

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary:
          totalIssues === 0
            ? 'No React ESLint issues found.'
            : `Found ${totalIssues.toString()} React ESLint issue(s).`,
        details: `Ran React-specific ESLint analysis using Docker.\nErrors: ${errorCount.toString()}, Warnings: ${warningCount.toString()}`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'React ESLint Analysis failed.',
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
      '**/.next/**',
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
        // Only include react-related issues to avoid noise from general rules
        if (
          message.ruleId &&
          (message.ruleId.startsWith('react/') ||
            message.ruleId.startsWith('react-hooks/') ||
            message.ruleId.startsWith('jsx-a11y/'))
        ) {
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
      message: `[React] ${message.message}`,
      filePath: relativePath,
      line: message.line,
      details: `Rule: ${message.ruleId}\nFile: ${relativePath}:${locationInfo}`,
      recommendation: 'Fix the reported React ESLint issue.',
    };
  }

  private async detectReact(context: AuditContext): Promise<boolean> {
    const hasReactFiles = context.files.some(
      (file) => file.endsWith('.tsx') || file.endsWith('.jsx'),
    );
    if (hasReactFiles) return true;

    try {
      if (await context.fileExists('package.json')) {
        const content = await context.readFile('package.json');
        const packageData = JSON.parse(content) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const hasReactDep = Boolean(
          packageData.dependencies?.['react'] || packageData.devDependencies?.['react'],
        );
        if (hasReactDep) return true;
      }
    } catch {
      // Ignore
    }

    return false;
  }
}
