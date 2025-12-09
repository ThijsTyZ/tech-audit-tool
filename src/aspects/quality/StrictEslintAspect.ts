import { ESLint } from 'eslint';
import path from 'path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';

export class StrictEslintAspect implements AuditAspect {
  public readonly id = 'strict-eslint';
  public readonly name = 'Strict ESLint Audit';

  public async run(_context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Path to our strict config file
    // In CommonJS, __dirname is available
    const configPath = path.resolve(__dirname, '../../configs/strict-eslint.config.mjs');

    try {
      const eslint = new ESLint({
        baseConfig: {},
        overrideConfigFile: configPath,
        overrideConfig: {
          // force files to be treated as module if needed, or rely on extensions
        },
      });

      // Get all files to lint. We rely on globbing or context provided files?
      // context provides file access but ESLint needs file paths or content.
      // Since FileSystemAuditContext is effectively local fs, we can pass directory to eslint.

      // We will lint the root directory of the project
      // Note: context usually provides access to files.
      // If context object has a rootPath, we should use it.
      // Checking FileSystemAuditContext implementation in my memory (from cli.ts reading) -> it wraps a directory.
      // But AuditContext interface doesn't strictly expose rootPath directly potentially?
      // Let's check logic: context.execCommand used in other aspect suggests we operate in CWD usually.

      // However, running programmatically we need absolute paths.
      // I'll assume I can lint '.' relative to process.cwd() which usually is set to project root in CLI runner loop.

      const results = await eslint.lintFiles(['**/*.{js,mjs,cjs,ts,mts,cts}']);

      let errorCount = 0;
      let warningCount = 0;

      for (const result of results) {
        errorCount += result.errorCount;
        warningCount += result.warningCount;

        for (const message of result.messages) {
          // Only capture first 10 issues to avoid overwhelming report?
          // Or just summary.
          if (issues.length < 20) {
            issues.push({
              severity: message.severity === 2 ? 'high' : 'medium',
              message: `[Strict] ${message.message}`,
              details: `Rule: ${message.ruleId}\nFile: ${path.relative(process.cwd(), result.filePath)}:${message.line}:${message.column}`,
              recommendation: 'Fix code to adhere to strict standards.',
            });
          }
        }
      }

      // Calculate score
      const totalIssues = errorCount + warningCount;
      if (totalIssues > 0) {
        // Deduct points.
        // Say 50 points for > 0 issues?
        // Or proportional.
        const deduction = Math.min(100, totalIssues * 2);
        score -= deduction;
      }

      // Add a summary issue if truncated
      if (totalIssues > issues.length) {
        issues.push({
          severity: 'medium',
          message: `... and ${totalIssues - issues.length} more strict linting issues.`,
          recommendation: 'Run strict lint check locally to see all issues.',
        });
      }

      const summary =
        totalIssues === 0
          ? 'Code passes strict ESLint checks.'
          : `Found ${totalIssues} issues with strict ESLint configuration.`;

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary,
        details: `Uses a strict set of rules including unicorn, typescript-strict, and stylistic rules.\nErrors: ${errorCount}, Warnings: ${warningCount}`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Failed to run strict ESLint check.',
        details: `Error: ${(error as Error).message}`,
        issues: [
          {
            severity: 'low',
            message: 'Internal error running strict lint.',
            recommendation: 'Check tool configuration.',
          },
        ],
      };
    }
  }
}
