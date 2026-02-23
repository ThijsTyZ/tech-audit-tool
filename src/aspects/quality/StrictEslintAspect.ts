import fg from 'fast-glob';
import fs from 'node:fs';
import path from 'node:path';

import {
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type AspectId,
  type RuleId,
} from '../../types';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';
import { defaultIgnoreGlobs } from '../../utils/fileFilters';
import { pluginRules } from '../eslint/PluginRules';
import { syntaxBasedRules } from '../eslint/SyntaxBasedRules';
import { typeAwareRules } from '../eslint/TypeAwareRules';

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

export class StrictEslintAspect implements AuditAspect {
  public readonly id = 'strict-eslint' as AspectId;
  public readonly name = 'Strict ESLint Audit';

  private readonly dockerImageName = 'eslint-audit:v1.4.17';

  private static async getIgnorePatterns(context: AuditContext): Promise<Array<string>> {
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

    // Monorepo sub-project isolation
    const workspaceIgnorePatterns = (context.workspacePaths ?? []).map(
      (pathString: string) => `${pathString}/**`,
    );

    return [...new Set([...defaultIgnoreGlobs, ...gitignorePatterns, ...workspaceIgnorePatterns])];
  }

  private static processResults(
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
        issues.push(
          StrictEslintAspect.mapMessageToIssue(context, result.filePath, message, mountRoot),
        );
      }
    }

    return { issues, errorCount, warningCount };
  }

  private static mapMessageToIssue(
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
      const fileContent = fs.readFileSync(hostFilePath, 'utf8');
      const lines = fileContent.split('\n');
      if (message.line > 0 && message.line <= lines.length) {
        sourceLine = lines[message.line - 1]?.trim() ?? '';
      }
    } catch {
      // If we can't read the file, that's okay
    }

    const sourceLineInfo = sourceLine ? `\nCode: \`${sourceLine}\`` : '';

    return {
      severity: message.severity === 2 ? 'medium' : 'low',
      message: `[Strict] ${message.message}`,
      filePath: relativePath,
      line: message.line,
      details: `Rule: ${message.ruleId ?? 'unknown'}\nFile: ${relativePath}:${message.line}:${message.column}${sourceLineInfo}`,
      recommendation: 'Fix code to adhere to strict standards.',
    };
  }

  public async run(context: AuditContext): Promise<AspectResult> {
    let score = 100;

    try {
      // Use syntax-based rules, type-aware rules, AND plugin-based rules
      const rules = { ...syntaxBasedRules, ...typeAwareRules, ...pluginRules };

      const allIgnorePatterns = await StrictEslintAspect.getIgnorePatterns(context);

      // Ensure Docker image is built
      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      const mountRoot = context.monorepoRoot ?? context.projectRoot;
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
      let { issues, errorCount, warningCount } = StrictEslintAspect.processResults(
        context,
        results,
        mountRoot,
      );

      // In PR mode, filter down to only the files that changed
      if (context.isPrMode) {
        const changedFiles = await context.getChangedFiles();

        // We need to keep only issues where the resolved absolute path is in changedFiles
        const filteredIssues = issues.filter((issue) => {
          if (!issue.filePath) {
            return false;
          }
          const absoluteIssuePath = path.resolve(context.projectRoot, issue.filePath);
          return changedFiles.includes(absoluteIssuePath);
        });

        // Recalculate error and warning counts for the filtered issues
        errorCount = filteredIssues.filter(
          (issue) =>
            issue.severity === 'medium' ||
            issue.severity === 'high' ||
            issue.severity === 'critical',
        ).length;
        warningCount = filteredIssues.filter((issue) => issue.severity === 'low').length;
        issues = filteredIssues;

        if (issues.length === 0) {
          return {
            aspectId: this.id,
            aspectName: this.name,
            score: 100,
            summary: 'Passed strict audit on changed files.',
            details: 'No strict linting issues found in the files modified in this PR.',
            issues: [],
          };
        }
      }

      // Calculate score based on defect density (issues per file)
      // This prevents large projects from being unfairly penalized.

      // 1. Count total lintable files
      let fileCount = 1;
      if (context.isPrMode) {
        const changedFiles = await context.getChangedFiles();
        fileCount = Math.max(
          1,
          changedFiles.filter((f) => /\.(js|ts|jsx|tsx|vue|mjs|cjs)$/.test(f)).length,
        );
      } else {
        const lintPatterns = ['**/*.{js,ts,jsx,tsx,vue,mjs,cjs}'];
        const lintableFiles = await fg(lintPatterns, {
          cwd: context.projectRoot,
          ignore: allIgnorePatterns,
          onlyFiles: true,
        });
        fileCount = Math.max(1, lintableFiles.length);
      }

      const totalIssues = errorCount + warningCount;

      // Calculate weighted issues
      // Critical: 10, High: 5, Medium: 3, Low: 1
      let weightedTotal = 0;
      for (const issue of issues) {
        switch (issue.severity) {
          case 'critical': {
            weightedTotal += 10;
            break;
          }
          case 'high': {
            weightedTotal += 5;
            break;
          }
          case 'medium': {
            weightedTotal += 3;
            break;
          }
          default: {
            weightedTotal += 1;
            break;
          }
        }
      }

      const weightedIssuesPerFile = weightedTotal / fileCount;

      // 2. Apply deduction based on weighted density
      // Multiplier of 2 ensures score drops rapidly if bad issues are frequent
      const deduction = Math.min(100, weightedIssuesPerFile * 2);
      score = Math.round(Math.max(0, 100 - deduction) * 10) / 10;

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary:
          totalIssues === 0
            ? 'Passed strict audit.'
            : `Found ${totalIssues} strict lint issues across ${fileCount} files (Weighted Density: ${weightedIssuesPerFile.toFixed(1)}).`,
        details: `Ran strict ESLint check using Docker with tool's recommended rules.\nErrors: ${errorCount}, Warnings: ${warningCount}\nWeighted Score Calculation:\n- Total Weighted Points: ${weightedTotal}\n- Files: ${fileCount}\n- Deducted: ${deduction.toFixed(1)} points`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Failed to run strict ESLint check.',
        details: String.raw`Error: ${(error as Error).message}\nStack: ${(error as Error).stack}`,
        issues: [],
      };
    }
  }
}
