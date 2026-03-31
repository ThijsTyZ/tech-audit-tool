import chalk from 'chalk';
import fastGlob from 'fast-glob';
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
  type Severity,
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

// Security-sensitive rules deserve higher severity
const securityRules = new Set([
  'sonarjs/no-clear-text-protocols',
  'sonarjs/os-command',
  'sonarjs/no-os-command-from-path',
  'sonarjs/sql-injection',
]);

// OS command rules suppressed when the call uses a string literal (no injection risk)
const osCommandRules = new Set(['sonarjs/os-command', 'sonarjs/no-os-command-from-path']);

// Defect-detection rules that indicate likely runtime errors
const defectRules = new Set([
  'sonarjs/no-all-duplicated-branches',
  'sonarjs/no-element-overwrite',
  'sonarjs/no-extra-arguments',
  'sonarjs/no-identical-conditions',
  'sonarjs/no-identical-expressions',
  'sonarjs/no-use-of-empty-return-value',
  'sonarjs/no-collection-size-mischeck',
  'sonarjs/no-gratuitous-expressions',
  'sonarjs/no-unused-collection',
  'sonarjs/no-misleading-array-reverse',
  'sonarjs/updated-loop-counter',
  'sonarjs/no-ignored-exceptions',
]);

function getCognitiveComplexitySeverity(message: string): 'critical' | 'high' | 'medium' | 'low' {
  const match = /Complexity from (\d+)/i.exec(message);
  if (!match) return 'medium';

  const value = Number.parseInt(match[1] ?? '0', 10);
  if (value > 40) return 'critical';
  if (value > 30) return 'high';
  if (value > 20) return 'medium';
  return 'low';
}

function getSonarSeverity(
  ruleId: string | null,
  eslintSeverity: number,
  message: string,
): 'critical' | 'high' | 'medium' | 'low' {
  if (!ruleId) return 'medium';
  if (securityRules.has(ruleId)) return 'high';
  if (defectRules.has(ruleId)) return 'high';

  if (ruleId === 'sonarjs/cognitive-complexity') {
    return getCognitiveComplexitySeverity(message);
  }

  return eslintSeverity === 2 ? 'medium' : 'low';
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
      let { issues } = this.processResults(context, results);

      // In PR mode, filter issues to only changed files
      if (context.isPullRequestMode) {
        const pullRequestResult = await applyPullRequestFilter(
          context,
          issues,
          this.id,
          this.name,
          'SonarJS',
        );
        if (isAspectResult(pullRequestResult)) return pullRequestResult;
        issues = [...pullRequestResult.issues];
      }

      // Count lintable files for density calculation
      const lintPatterns = ['**/*.{js,ts,jsx,tsx,vue,mjs,cjs}'];
      const lintableFiles = await fastGlob(lintPatterns, {
        cwd: context.projectRoot,
        ignore: ignorePatterns,
        onlyFiles: true,
      });
      const fileCount = Math.max(1, lintableFiles.length);

      // Severity weights: security/bug rules (high) and critical complexity score higher
      const severityWeights = { critical: 4, high: 3, medium: 2, low: 1, info: 0 } as const;

      // Count per-severity and compute weighted total in a single pass over issues
      const severityCounts = issues.reduce<Partial<Record<Severity, number>>>((counts, issue) => {
        counts[issue.severity] = (counts[issue.severity] ?? 0) + 1;
        return counts;
      }, {});
      const criticalCount = severityCounts.critical ?? 0;
      const highCount = severityCounts.high ?? 0;
      const mediumCount = severityCounts.medium ?? 0;
      const lowCount = severityCounts.low ?? 0;
      const totalIssues = issues.length;
      const weightedTotal =
        criticalCount * severityWeights.critical +
        highCount * severityWeights.high +
        mediumCount * severityWeights.medium +
        lowCount * severityWeights.low;
      const weightedIssuesPerFile = weightedTotal / fileCount;

      // Multiplier of 2.5 (slightly higher than StrictEslint's 2) since SonarJS rules are
      // more impactful (bug detection, security, cognitive complexity)
      const deduction = Math.min(100, weightedIssuesPerFile * 2.5);
      const score = Math.round(Math.max(0, 100 - deduction) * 10) / 10;

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary:
          totalIssues === 0
            ? 'No SonarJS issues found.'
            : `Found ${totalIssues.toString()} SonarJS issues.`,
        details: `Ran SonarJS bug and quality analysis using Docker.\nCritical: ${criticalCount.toString()}, High: ${highCount.toString()}, Medium: ${mediumCount.toString()}, Low: ${lowCount.toString()}\nWeighted Score Calculation:\n- Total Weighted Points: ${weightedTotal.toString()} (critical×4, high×3, medium×2, low×1)\n- Files: ${fileCount.toString()}\n- Deducted: ${deduction.toFixed(1)} points`,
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
  ): { issues: Array<AuditIssue> } {
    const issues: Array<AuditIssue> = [];
    const seen = new Set<string>();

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

        // Suppress os-command rules for hardcoded string literal commands (no injection risk)
        if (
          osCommandRules.has(message.ruleId as string) &&
          this.isLiteralCommandCall(context, result.filePath, message.line)
        ) {
          continue;
        }

        // Deduplicate issues by ruleId:filePath:line
        const deduplicationKey = `${message.ruleId}:${result.filePath}:${message.line}`;
        if (seen.has(deduplicationKey)) continue;
        seen.add(deduplicationKey);

        issues.push(this.mapMessageToIssue(context, result.filePath, message));
      }
    }

    return { issues };
  }

  private isLiteralCommandCall(
    context: AuditContext,
    dockerFilePath: string,
    line: number,
  ): boolean {
    try {
      const mountRoot = context.monorepoRoot || context.projectRoot;
      let hostFilePath = dockerFilePath;
      if (hostFilePath.startsWith('/project/')) {
        hostFilePath = path.join(mountRoot, hostFilePath.replace('/project/', ''));
      } else if (hostFilePath.startsWith('/project')) {
        hostFilePath = path.join(mountRoot, hostFilePath.replace('/project', ''));
      }

      const fileContent = fs.readFileSync(hostFilePath, 'utf8');
      const sourceLine = fileContent.split('\n')[line - 1] ?? '';

      // Check if the exec/execSync call uses only a string literal argument (no interpolation)
      return /exec(?:Sync)?\s*\(\s*['"][^'"]*['"]\s*[,)]/.test(sourceLine);
    } catch {
      return false;
    }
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
      severity: getSonarSeverity(message.ruleId, message.severity, message.message),
      message: `[SonarJS] ${message.message}`,
      filePath: relativePath,
      line: message.line,
      details: `Rule: ${message.ruleId}\nFile: ${relativePath}:${locationInfo}${sourceLineInfo}`,
      recommendation: 'Refactor code to resolve SonarJS finding.',
    };
  }
}
