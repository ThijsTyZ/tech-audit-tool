import fs from 'fs';
import path from 'path';

import {
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';
import { syntaxBasedRules } from '../eslint/SyntaxBasedRules';
import { typeAwareRules } from '../eslint/TypeAwareRules';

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

export class StrictEslintAspect implements AuditAspect {
  public readonly id = 'strict-eslint';
  public readonly name = 'Strict ESLint Audit';

  private readonly dockerImageName = 'eslint-audit:latest';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    try {
      // Use syntax-based rules AND type-aware rules for testing
      const rules = { ...syntaxBasedRules, ...typeAwareRules };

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

      // Monorepo sub-project isolation
      const workspaceIgnorePatterns = (context.workspacePaths || []).map((p) => `${p}/**`);

      // Merge patterns
      const allIgnorePatterns = [
        ...new Set([...defaultIgnorePatterns, ...gitignorePatterns, ...workspaceIgnorePatterns]),
      ];

      // Ensure Docker image is built
      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      // Run ESLint in Docker container with environment variables
      const environmentVariables = {
        ESLINT_RULES: JSON.stringify(rules),
        ESLINT_IGNORE_PATTERNS: JSON.stringify(allIgnorePatterns),
      };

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
          // Docker path is usually /project/path/to/file or sometimes just relative path/to/file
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
            message: `[Strict] ${message.message}`,
            details: `Rule: ${message.ruleId}\nFile: ${relativePath}:${message.line}:${message.column}${sourceLineInfo}`,
            recommendation: 'Fix code to adhere to strict standards.',
          });
        }
      }

      // Calculate score deduction
      const totalIssues = errorCount + warningCount;
      if (totalIssues > 0) {
        const deduction = Math.min(100, totalIssues * 2);
        score = Math.max(0, score - deduction);
      }

      return {
        aspectId: this.id,
        aspectName: this.name,
        score: Math.max(0, score),
        summary:
          totalIssues === 0 ? 'Passed strict audit.' : `Found ${totalIssues} strict lint issues.`,
        details: `Ran strict ESLint check using Docker with tool's recommended rules.\\nErrors: ${errorCount}, Warnings: ${warningCount}`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Failed to run strict ESLint check.',
        details: `Error: ${(error as Error).message}\\nStack: ${(error as Error).stack}`,
        issues: [],
      };
    }
  }
}
