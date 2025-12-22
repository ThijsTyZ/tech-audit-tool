import fs from 'fs';
import path from 'path';

import {
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';
import { pluginRules } from '../eslint/PluginRules';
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

  private readonly dockerImageName = 'eslint-audit:v1.4.17';

  public async run(context: AuditContext): Promise<AspectResult> {
    let score = 100;

    try {
      // Use syntax-based rules, type-aware rules, AND plugin-based rules
      const rules = { ...syntaxBasedRules, ...typeAwareRules, ...pluginRules };

      const allIgnorePatterns = await this.getIgnorePatterns(context);

      // Ensure Docker image is built
      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      const mountRoot = context.monorepoRoot || context.projectRoot;
      const subProjectPath = path.relative(mountRoot, context.projectRoot);

      // Run ESLint in Docker container with environment variables
      const environmentVariables = {
        ESLINT_RULES: JSON.stringify(rules),
        ESLINT_IGNORE_PATTERNS: JSON.stringify(allIgnorePatterns),
        ESLINT_SUBPROJECT_PATH: subProjectPath || '.',
      };

      const output = runDockerContainer(this.dockerImageName, mountRoot, environmentVariables);

      // Parse results
      const results = JSON.parse(output) as Array<EslintResult>;

      // Process results
      const { issues, errorCount, warningCount } = this.processResults(context, results, mountRoot);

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
    mountRoot: string,
  ): { issues: Array<AuditIssue>; errorCount: number; warningCount: number } {
    const issues: Array<AuditIssue> = [];
    let errorCount = 0;
    let warningCount = 0;

    for (const result of results) {
      errorCount += result.errorCount;
      warningCount += result.warningCount;

      for (const message of result.messages) {
        issues.push(this.mapMessageToIssue(context, result.filePath, message, mountRoot));
      }
    }

    return { issues, errorCount, warningCount };
  }

  private mapMessageToIssue(
    context: AuditContext,
    filePath: string,
    message: EslintMessage,
    mountRoot: string,
  ): AuditIssue {
    // Map Docker path to host path
    let hostFilePath = filePath;

    if (hostFilePath.startsWith('/project/')) {
      hostFilePath = path.join(mountRoot, hostFilePath.replace('/project/', ''));
    } else if (hostFilePath.startsWith('/project')) {
      hostFilePath = path.join(mountRoot, hostFilePath.replace('/project', ''));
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

    return {
      severity: message.severity === 2 ? 'medium' : 'low',
      message: `[Strict] ${message.message}`,
      details: `Rule: ${message.ruleId}\nFile: ${relativePath}:${message.line}:${message.column}${sourceLineInfo}`,
      recommendation: 'Fix code to adhere to strict standards.',
    };
  }
}
