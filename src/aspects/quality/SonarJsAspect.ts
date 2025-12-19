import fs from 'fs';
import path from 'path';

import {
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';
import { sonarJsRules } from '../eslint/SonarJsRules';

interface EslintMessage {
  ruleId: string | null;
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
  public readonly id = 'sonarjs';
  public readonly name = 'SonarJS Analysis';

  private readonly dockerImageName = 'eslint-audit:latest';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    try {
      // Use ONLY sonarjs rules
      const rules = sonarJsRules;

      // Read .gitignore patterns
      let gitignorePatterns: Array<string> = [];
      try {
        const gitignorePath = path.join(context.projectRoot, '.gitignore');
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
      ];

      // Merge patterns
      const allIgnorePatterns = [...new Set([...defaultIgnorePatterns, ...gitignorePatterns])];

      // Ensure Docker image is built
      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      // Run ESLint in Docker container with environment variables
      const environmentVariables = {
        ESLINT_RULES: JSON.stringify(rules),
        ESLINT_IGNORE_PATTERNS: JSON.stringify(allIgnorePatterns),
      };

      console.log(
        `[SonarJS] Starting analysis for ${context.projectRoot}... (This may take a while)`,
      );

      const output = runDockerContainer(
        this.dockerImageName,
        context.projectRoot,
        environmentVariables,
      );

      // Parse results
      const results = JSON.parse(output) as Array<EslintResult>;

      // Process results
      let errorCount = 0;
      let warningCount = 0;

      for (const result of results) {
        errorCount += result.errorCount;
        warningCount += result.warningCount;

        for (const message of result.messages) {
          // Map Docker path to host path
          let hostFilePath = result.filePath;
          if (hostFilePath.startsWith('/project/')) {
            hostFilePath = path.join(context.projectRoot, hostFilePath.replace('/project/', ''));
          } else if (hostFilePath.startsWith('/project')) {
            hostFilePath = path.join(context.projectRoot, hostFilePath.replace('/project', ''));
          } else if (!path.isAbsolute(hostFilePath)) {
            hostFilePath = path.join(context.projectRoot, hostFilePath);
          }

          const relativePath = path.relative(context.projectRoot, hostFilePath);

          // Try to read the source line
          let sourceLine = '';
          try {
            const fileContent = fs.readFileSync(hostFilePath, 'utf-8');
            const lines = fileContent.split('\n');
            if (message.line > 0 && message.line <= lines.length) {
              sourceLine = lines[message.line - 1]?.trim() || '';
            }
          } catch {
            // If we can't read the file, that's okay
          }

          const sourceLineInfo = sourceLine ? `\nCode: \`${sourceLine}\`` : '';

          issues.push({
            severity: message.severity === 2 ? 'medium' : 'low',
            message: `[SonarJS] ${message.message}`,
            details: `Rule: ${message.ruleId}\nFile: ${relativePath}:${message.line}:${message.column}${sourceLineInfo}`,
            recommendation: 'Refactor code to resolve SonarJS finding.',
          });
        }
      }

      // Calculate score deduction
      const totalIssues = errorCount + warningCount;
      if (totalIssues > 0) {
        const deduction = Math.min(100, totalIssues * 3); // Sonar rules are often more impactful
        score = Math.max(0, score - deduction);
      }

      return {
        aspectId: this.id,
        aspectName: this.name,
        score: Math.max(0, score),
        summary:
          totalIssues === 0
            ? 'No SonarJS issues found.'
            : `Found ${totalIssues.toString()} SonarJS issues.`,
        details: `Ran SonarJS bug and quality analysis using Docker.\nErrors: ${errorCount.toString()}, Warnings: ${warningCount.toString()}`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Failed to run SonarJS analysis.',
        details: `Error: ${(error as Error).message}\nStack: ${(error as Error).stack}`,
        issues: [],
      };
    }
  }
}
