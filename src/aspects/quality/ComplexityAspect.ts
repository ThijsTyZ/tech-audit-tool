import fastGlob from 'fast-glob';
import fs from 'node:fs';
import path from 'node:path';

import { complexityRules } from './ComplexityRules';
import {
  type AuditAspect,
  type AspectResult,
  type AuditContext,
  type AuditIssue,
  type AspectId,
  type RuleId,
  type Severity,
} from '../../types';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';
import { defaultIgnoreGlobs } from '../../utils/fileFilters';

function getComplexitySeverity(message: string): 'critical' | 'high' | 'medium' | 'low' {
  // Extract the complexity number from messages like:
  // "Function has a complexity of 25."
  // "Refactor this function to reduce its Cognitive Complexity from 38 to the 20 allowed."
  const complexityMatch = /(?:complexity of |Complexity from )(\d+)/i.exec(message);
  if (complexityMatch) {
    const value = Number.parseInt(complexityMatch[1] ?? '0', 10);
    if (value > 30) return 'critical';
    if (value > 20) return 'high';
    if (value > 15) return 'medium';
    return 'low';
  }

  // For max-lines, check line count
  const linesMatch = /> (\d+) lines/.exec(message);
  if (linesMatch) {
    const lineCount = Number.parseInt(linesMatch[1] ?? '0', 10);
    if (lineCount >= 600) return 'high';
    if (lineCount >= 300) return 'medium';
    return 'low';
  }

  // For non-complexity rules (max-depth, max-params etc), fall back to a default medium severity
  return 'medium';
}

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
}

export class ComplexityAspect implements AuditAspect {
  public readonly id = 'complexity' as AspectId;
  public readonly name = 'Code Complexity';

  private readonly dockerImageName = 'eslint-audit:v1.4.24';

  public async run(context: AuditContext): Promise<AspectResult> {
    try {
      console.log(`[Complexity] Starting analysis for ${context.projectRoot}...`);

      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      const mountRoot = context.monorepoRoot || context.projectRoot;
      const subProjectPath = path.relative(mountRoot, context.projectRoot);

      const ignorePatterns = await this.getIgnorePatterns(context);

      const environmentVariables = {
        ESLINT_RULES: JSON.stringify(complexityRules),
        ESLINT_IGNORE_PATTERNS: JSON.stringify(ignorePatterns),
        ESLINT_SUBPROJECT_PATH: subProjectPath || '.',
      };

      const output = runDockerContainer(this.dockerImageName, mountRoot, environmentVariables);
      const results = JSON.parse(output) as Array<EslintResult>;

      const allIssues: Array<AuditIssue> = results.flatMap((fileResult) =>
        fileResult.messages
          .filter(
            (message) =>
              message.ruleId &&
              (message.ruleId === 'complexity' ||
                message.ruleId === 'sonarjs/cognitive-complexity' ||
                message.ruleId === 'max-depth' ||
                message.ruleId === 'max-params' ||
                message.ruleId === 'max-nested-callbacks' ||
                message.ruleId === 'max-statements' ||
                message.ruleId === 'max-lines' ||
                message.ruleId === 'max-lines-per-function'),
          )
          .map((message) => ({
            severity: getComplexitySeverity(message.message),
            message: `[Complexity] ${message.message}`,
            details: `Rule: ${message.ruleId}\nFile: ${fileResult.filePath.replace('/project/', '')}:${message.line}:${message.column}`,
            recommendation: this.getRecommendation(
              (message.ruleId ?? '') as RuleId,
              message.message,
            ),
            filePath: fileResult.filePath.replace('/project/', ''),
            line: message.line,
          })),
      );

      // Deduplicate: when multiple complexity rules flag the same function (same file:line),
      // keep only the issue with the highest severity
      const severityOrder: Record<Severity, number> = {
        info: 0,
        low: 1,
        medium: 2,
        high: 3,
        critical: 4,
      };
      const issuesByLocation = new Map<string, AuditIssue>();
      for (const issue of allIssues) {
        const key = `${issue.filePath}:${String(issue.line)}`;
        const existing = issuesByLocation.get(key);
        if (!existing || severityOrder[issue.severity] > severityOrder[existing.severity]) {
          issuesByLocation.set(key, issue);
        }
      }
      const issues: Array<AuditIssue> = [...issuesByLocation.values()];

      // Count lintable files for density calculation
      const lintPatterns = ['**/*.{js,ts,jsx,tsx,vue,mjs,cjs}'];
      const lintableFiles = await fastGlob(lintPatterns, {
        cwd: context.projectRoot,
        ignore: [...ignorePatterns],
        onlyFiles: true,
      });
      const fileCount = Math.max(1, lintableFiles.length);

      // Calculate weighted score based on severity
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
      const deduction = Math.min(100, weightedIssuesPerFile * 2);
      const score = Math.round(Math.max(0, 100 - deduction) * 10) / 10;

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary:
          issues.length === 0
            ? 'No significant complexity issues found.'
            : `Found ${issues.length.toString()} complexity issue(s).`,
        details: `Analyzed code complexity using cyclomatic and cognitive complexity metrics.\nWeighted Score Calculation:\n- Total Weighted Points: ${weightedTotal.toString()}\n- Files: ${fileCount.toString()}\n- Deducted: ${deduction.toFixed(1)} points`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Complexity analysis failed.',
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
        const gitignoreContent = await fs.promises.readFile(gitignorePath, 'utf8');
        gitignorePatterns = gitignoreContent
          .split('\n')
          .map((line: string) => line.trim())
          .filter((line: string) => line && !line.startsWith('#') && !line.startsWith('!'));
      }
    } catch {
      // .gitignore doesn't exist or can't be read
    }

    return [...new Set([...defaultIgnoreGlobs, ...gitignorePatterns])];
  }

  private getRecommendation(ruleId: RuleId, _message: string): string {
    switch (ruleId) {
      case 'complexity':
      case 'sonarjs/cognitive-complexity': {
        return 'Break down this function into smaller, more focused sub-functions. Use extraction to move complex logic into well-named helper methods.';
      }
      case 'max-depth': {
        return 'Reduce nesting by using early returns (guard clauses) or by extracting nested logic into separate functions.';
      }
      case 'max-params': {
        return 'Consider grouping related parameters into a single object or using the "Parameter Object" pattern to simplify the function signature.';
      }
      case 'max-nested-callbacks': {
        return 'Refactor nested callbacks into a flatter structure using Promises or async/await.';
      }
      case 'max-statements':
      case 'max-lines-per-function': {
        return 'This function is doing too much. Apply the Single Responsibility Principle and split it into smaller components.';
      }
      case 'max-lines': {
        return 'This file is getting too large. Consider splitting it into multiple smaller modules based on logical functionality.';
      }
      default: {
        return 'Review and refactor the code to improve maintainability and readability.';
      }
    }
  }
}
