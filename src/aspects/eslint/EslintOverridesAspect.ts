import ignore from 'ignore';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';

/** ` (rule-a, rule-b)` for the rules a disable comment names, without its `-- reason`. */
function describeDisabledRules(ruleText: string): string {
  const justificationIndex = ruleText.indexOf('--');
  const ruleList = (
    justificationIndex === -1 ? ruleText : ruleText.slice(0, justificationIndex)
  ).trim();
  return ruleList === '' ? '' : ` (${ruleList})`;
}

export class EslintOverridesAspect implements AuditAspect {
  public readonly id = 'eslint-overrides' as AspectId;
  public readonly name = 'ESLint Overrides';

  private readonly overridePatterns = [
    {
      pattern: /\/\*\s*eslint-disable\s*\*\//g,
      type: 'eslint-disable (all)',
      severity: 'critical' as const,
      penalty: 10,
    },
    {
      // eslint-disable-next-line sonarjs/super-linear-regex -- only starts at "/* eslint-disable" and stops at the next "*"
      pattern: /\/\*\s*eslint-disable\s+([^*]*)\*\//g,
      type: 'eslint-disable',
      severity: 'high' as const,
      penalty: 5,
    },
    {
      pattern: /\/\/\s*eslint-disable-line\b([^\n]*)/g,
      type: 'eslint-disable-line',
      severity: 'high' as const,
      penalty: 5,
    },
    {
      pattern: /\/\/\s*eslint-disable-next-line\b([^\n]*)/g,
      type: 'eslint-disable-next-line',
      severity: 'medium' as const,
      penalty: 2,
    },
  ];

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Load .gitignore if it exists
    const ig = ignore();
    try {
      const gitignorePath = path.join(context.projectRoot, '.gitignore');
      const gitignoreContent = await fs.readFile(gitignorePath, 'utf8');
      ig.add(gitignoreContent);
    } catch {
      // Ignore if .gitignore doesn't exist or can't be read
    }

    const sourceExtensions = ['.ts', '.js', '.tsx', '.jsx', '.vue', '.svelte'];
    const sourceFiles = context.files.filter(
      (file) =>
        !ig.ignores(file) &&
        sourceExtensions.some((extension) => file.endsWith(extension)) &&
        !file.endsWith('.d.ts') &&
        !file.includes('.test.') &&
        !file.includes('.spec.') &&
        !file.includes('.mock.') &&
        !file.includes('.stories.') &&
        !file.includes('node_modules') &&
        !file.includes('dist'),
    );

    let filesToScan = sourceFiles;
    if (context.isPullRequestMode) {
      const changedFiles = await context.getChangedFiles();
      if (changedFiles.length === 0) {
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 100,
          summary: 'No changed files in this PR.',
          details: 'Skipped.',
          issues: [],
        };
      }
      filesToScan = sourceFiles.filter((file) => {
        const absolutePath = path.resolve(context.projectRoot, file);
        return changedFiles.includes(absolutePath);
      });
      if (filesToScan.length === 0) {
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 100,
          summary: 'No relevant source files changed in this PR.',
          details: 'No source files with ESLint overrides were modified.',
          issues: [],
        };
      }
    }

    const counts: Record<string, number> = {};

    for (const file of filesToScan) {
      try {
        const content = await context.readFile(file);
        const fileFindings = this.processFileForOverrides(content, file);
        for (const finding of fileFindings) {
          counts[finding.type] = (counts[finding.type] || 0) + 1;
          score -= finding.penalty;
          issues.push(finding.issue);
        }
      } catch {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    let summary = 'No ESLint overrides found.';
    if (issues.length > 0) {
      const parts: Array<string> = [];
      for (const [type, count] of Object.entries(counts)) {
        parts.push(`${count.toString()} ${type}`);
      }
      summary = `Found ${issues.length.toString()} ESLint override(s): ${parts.join(', ')}`;
    }

    const details = `Scanned ${filesToScan.length.toString()} source files for ESLint disable comments.`;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues,
    };
  }

  private processFileForOverrides(
    content: string,
    file: string,
  ): ReadonlyArray<{
    readonly type: string;
    readonly penalty: number;
    readonly issue: AuditIssue;
  }> {
    const findings: Array<{
      readonly type: string;
      readonly penalty: number;
      readonly issue: AuditIssue;
    }> = [];
    const lines = content.split('\n');

    for (const [index, line] of lines.entries()) {
      if (!line) continue;

      for (const { pattern, type, severity, penalty } of this.overridePatterns) {
        pattern.lastIndex = 0;
        const match = pattern.exec(line);
        if (match) {
          const specificRule = describeDisabledRules(match[1] ?? '');
          const isDisableAll = type.includes('(all)');

          // Check if the disable comment includes a justification (-- reason syntax)
          const hasJustification = /--\s+\S/.test(line);
          const shouldDowngrade = hasJustification && !isDisableAll;

          let recommendation =
            'Avoid disabling ESLint rules. Fix the underlying issue or configure the rule in .eslintrc.';
          if (isDisableAll) {
            recommendation =
              'Do not disable all ESLint rules for a file. Disable specific rules if necessary.';
          } else if (shouldDowngrade) {
            recommendation = 'Justified ESLint override — verify the justification is still valid.';
          }

          findings.push({
            type,
            penalty: shouldDowngrade ? 1 : penalty,
            issue: {
              severity: shouldDowngrade ? 'low' : severity,
              message: `ESLint override detected: ${type}${specificRule}`,
              filePath: file,
              line: index + 1,
              snippet: line.trim().slice(0, 100),
              recommendation,
            },
          });
          break;
        }
      }
    }

    return findings;
  }
}
