import chalk from 'chalk';
import fs from 'node:fs';
import path from 'node:path';

import { sonarJsRules } from './SonarJsRules';
import {
  type AspectResult,
  type AuditAspect,
  type AuditContext,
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

export class SonarJsAspect implements AuditAspect {
  public readonly id = 'sonarjs' as AspectId;
  public readonly name = 'SonarJS Analysis';

  private readonly dockerImageName = 'eslint-audit:v1.4.18';

  public async run(context: AuditContext): Promise<AspectResult> {
    try {
      // Use ONLY sonarjs rules
      const rules = sonarJsRules;

      const ignorePatterns = await this.getIgnorePatterns(context);

      // Ensure Docker image is built
      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      const mountRoot = context.monorepoRoot || context.projectRoot;
      const subProjectPath = path.relative(mountRoot, context.projectRoot);

      console.debug(`[SonarJsAspect] mountRoot: ${mountRoot}`);
      console.debug(`[SonarJsAspect] projectRoot: ${context.projectRoot}`);
      console.debug(`[SonarJsAspect] subProjectPath: ${subProjectPath || '.'}`);

      // Run ESLint in Docker container with environment variables
      const environmentVariables = {
        ESLINT_RULES: JSON.stringify(rules),
        ESLINT_IGNORE_PATTERNS: JSON.stringify(ignorePatterns),
        ESLINT_SUBPROJECT_PATH: subProjectPath || '.',
      };

      console.log(
        `[SonarJS] Starting analysis for ${context.projectRoot}... (This may take a while)`,
      );

      const output = runDockerContainer(this.dockerImageName, mountRoot, environmentVariables);

      // Parse and process results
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
            summary: 'No SonarJS issues in changed files.',
            details: 'No issues found in files modified in this PR.',
            issues: [],
          };
        }
      }

      // Calculate score deduction
      const totalIssues = errorCount + warningCount;
      const deduction = Math.min(100, totalIssues * 3); // Sonar rules are often more impactful
      const score = Math.max(0, 100 - deduction);

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary:
          totalIssues === 0
            ? 'No SonarJS issues found.'
            : `Found ${totalIssues.toString()} SonarJS issues.`,
        details: `Ran SonarJS bug and quality analysis using Docker.\nErrors: ${errorCount.toString()}, Warnings: ${warningCount.toString()}`,
        issues,
      };
    } catch (error) {
      const errorMessage = (error as Error).message;
      console.error(chalk.red(`[SonarJS] Analysis failed: ${errorMessage}`));
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: `Error: SonarJS analysis failed.`,
        details: `Error: ${errorMessage}\nStack: ${(error as Error).stack}`,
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
      // .gitignore doesn't exist or can't be read, that's okay
    }

    // Default ignore patterns
    const defaultIgnorePatterns = [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/.next/**',
      '**/out/**',
      '**/.cache/**',
      '**/.turbo/**',
      '**/.vercel/**',
      '**/public/build/**',
      '**/.storybook/**',
      '**/.vscode/**',
      '**/.idea/**',
      '**/.github/**',
      '**/.husky/**',
      '**/.git/**',
      '**/__mocks__/**',
      '**/__tests__/**',
      '**/__snapshots__/**',
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.test.js',
      '**/*.test.jsx',
      '**/*.spec.ts',
      '**/*.spec.tsx',
      '**/*.spec.js',
      '**/*.spec.jsx',
      '**/*.min.js',
      '**/*.bundle.js',
      '**/archived/**',
      '**/reports/**',
      '**/notebook/**',
      '**/import/**',
    ];

    // Monorepo sub-project isolation
    const workspaceIgnorePatterns = (context.workspacePaths || []).map((p) => `${p}/**`);

    return [
      ...new Set([...defaultIgnorePatterns, ...gitignorePatterns, ...workspaceIgnorePatterns]),
    ];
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
        // Skip issues that are not from sonarjs
        if (message.ruleId && !message.ruleId.startsWith('sonarjs/')) {
          continue;
        }

        // Skip meta-parsing errors from typescript-eslint project service
        // These are configuration warnings, not actual code issues
        if (
          !message.ruleId &&
          (message.message.includes(
            'included by allowDefaultProject but also was found in the project service',
          ) ||
            message.message.includes('matched the default project'))
        ) {
          continue;
        }

        // Filter out "Parsing error" messages
        if (message.message.startsWith('Parsing error:')) {
          console.warn(`[SonarJS Ignored] ${message.message} in ${result.filePath}`);
          continue;
        }

        if (message.severity === 2) {
          errorCount++;
        } else {
          warningCount++;
        }

        issues.push(this.mapMessageToIssue(context, result.filePath, message));
      }
    }

    return { issues, errorCount, warningCount };
  }

  private mapMessageToIssue(
    context: AuditContext,
    filePath: string,
    message: EslintMessage,
  ): AuditIssue {
    // Map Docker path to host path
    let hostFilePath = filePath;
    const mountRoot = context.monorepoRoot || context.projectRoot;

    if (hostFilePath.startsWith('/project/')) {
      hostFilePath = path.join(mountRoot, hostFilePath.replace('/project/', ''));
    } else if (hostFilePath.startsWith('/project')) {
      hostFilePath = path.join(mountRoot, hostFilePath.replace('/project', ''));
    } else if (hostFilePath.startsWith('/')) {
      // If it's another absolute path in the container, it's probably a temporary file or internal
      // Leave it as is or try to map if it's in /tmp
    } else if (!path.isAbsolute(hostFilePath)) {
      hostFilePath = path.join(context.projectRoot, hostFilePath);
    }

    const relativePath = path.relative(context.projectRoot, hostFilePath);

    // Try to read the source line
    let sourceLine = '';
    try {
      const fileContent = fs.readFileSync(hostFilePath, 'utf8');
      const lines = fileContent.split('\n');
      if (message.line > 0 && message.line <= lines.length) {
        sourceLine = lines[message.line - 1]?.trim() || '';
      }
    } catch {
      // If we can't read the file, that's okay
    }

    const sourceLineInfo = sourceLine ? `\nCode: \`${sourceLine}\`` : '';

    const line = message.line || 0;
    const column = message.column || 0;
    const locationInfo = line > 0 ? `${line}:${column}` : 'unknown location';

    return {
      severity: message.severity === 2 ? 'medium' : 'low',
      message: `[SonarJS] ${message.message}`,
      filePath: relativePath,
      line: message.line,
      details: `Rule: ${message.ruleId}\nFile: ${relativePath}:${locationInfo}${sourceLineInfo}`,
      recommendation: 'Refactor code to resolve SonarJS finding.',
    };
  }
}
