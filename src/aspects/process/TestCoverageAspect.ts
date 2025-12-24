import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';

export class TestCoverageAspect implements AuditAspect {
  public readonly id = 'test-coverage' as AspectId;
  public readonly name = 'Test Coverage';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 0;
    let summary = 'No test coverage report found.';
    let details = '';

    // 1. Check for coverage-summary.json (Istanbul/Jest)
    const summaryPath = 'coverage/coverage-summary.json';
    if (await context.fileExists(summaryPath)) {
      try {
        const content = await context.readFile(summaryPath);
        const coverage = JSON.parse(content) as CoverageReport;

        // Calculate total coverage

        interface CoverageMetric {
          total: number;
          covered: number;
        }
        interface CoverageData {
          lines: CoverageMetric;
          statements: CoverageMetric;
          functions: CoverageMetric;
          branches: CoverageMetric;
        }

        interface CoverageReport {
          [key: string]: CoverageData | undefined;
          total?: CoverageData;
        }

        // Handle both flat and nested structures (total vs per file)
        const total: CoverageData =
          coverage.total ||
          Object.values(coverage).reduce(
            (accumulator: CoverageData, file: unknown) => {
              const f = file as CoverageData;
              accumulator.lines.total += f.lines.total;
              accumulator.lines.covered += f.lines.covered;
              accumulator.statements.total += f.statements.total;
              accumulator.statements.covered += f.statements.covered;
              accumulator.functions.total += f.functions.total;
              accumulator.functions.covered += f.functions.covered;
              accumulator.branches.total += f.branches.total;
              accumulator.branches.covered += f.branches.covered;
              return accumulator;
            },
            {
              lines: { total: 0, covered: 0 },
              statements: { total: 0, covered: 0 },
              functions: { total: 0, covered: 0 },
              branches: { total: 0, covered: 0 },
            },
          );

        const linePct = total.lines.total > 0 ? (total.lines.covered / total.lines.total) * 100 : 0;
        const statementPct =
          total.statements.total > 0
            ? (total.statements.covered / total.statements.total) * 100
            : 0;
        const functionPct =
          total.functions.total > 0 ? (total.functions.covered / total.functions.total) * 100 : 0;
        const branchPct =
          total.branches.total > 0 ? (total.branches.covered / total.branches.total) * 100 : 0;

        // Use line coverage for scoring
        score = Math.round(linePct);

        summary = `Test coverage is ${score.toString()}%.`;
        details =
          `**Coverage Summary:**\n` +
          `- Lines: ${linePct.toFixed(2)}% (${total.lines.covered.toString()}/${total.lines.total.toString()})\n` +
          `- Statements: ${statementPct.toFixed(2)}% (${total.statements.covered.toString()}/${total.statements.total.toString()})\n` +
          `- Functions: ${functionPct.toFixed(2)}% (${total.functions.covered.toString()}/${total.functions.total.toString()})\n` +
          `- Branches: ${branchPct.toFixed(2)}% (${total.branches.covered.toString()}/${total.branches.total.toString()})`;

        if (score < 80) {
          issues.push({
            severity: score < 50 ? 'high' : 'medium',
            message: `Test coverage is low (${score.toString()}%)`,
            recommendation: 'Write more tests to increase coverage to at least 80%.',
          });
        }

        return {
          aspectId: this.id,
          aspectName: this.name,
          score,
          summary,
          details,
          issues,
        };
      } catch (_error) {
        details += `Found ${summaryPath} but failed to parse it.\n`;
      }
    }

    // 2. Check for lcov.info
    const lcovPath = 'coverage/lcov.info';
    if (await context.fileExists(lcovPath)) {
      try {
        const content = await context.readFile(lcovPath);
        // Simple regex to sum up LF (Lines Found) and LH (Lines Hit)
        const lfMatches = content.match(/^LF:(\d+)/gm);
        const lhMatches = content.match(/^LH:(\d+)/gm);

        if (lfMatches && lhMatches) {
          const totalLines = lfMatches.reduce((sum, m) => {
            const parts = m.split(':');
            return sum + (parts[1] ? parseInt(parts[1], 10) : 0);
          }, 0);
          const coveredLines = lhMatches.reduce((sum, m) => {
            const parts = m.split(':');
            return sum + (parts[1] ? parseInt(parts[1], 10) : 0);
          }, 0);

          const linePct = totalLines > 0 ? (coveredLines / totalLines) * 100 : 0;
          score = Math.round(linePct);

          summary = `Test coverage is ${score.toString()}% (from lcov).`;
          details = `**Coverage Summary (lcov):**\n- Lines: ${linePct.toFixed(2)}% (${coveredLines.toString()}/${totalLines.toString()})`;

          if (score < 80) {
            issues.push({
              severity: score < 50 ? 'high' : 'medium',
              message: `Test coverage is low (${score.toString()}%)`,
              recommendation: 'Write more tests to increase coverage to at least 80%.',
            });
          }

          return {
            aspectId: this.id,
            aspectName: this.name,
            score,
            summary,
            details,
            issues,
          };
        }
      } catch (_error) {
        details += `Found ${lcovPath} but failed to parse it.\n`;
      }
    }

    // 3. Check package.json for test script
    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as { scripts?: Record<string, string> };
      const testScript = packageJson.scripts?.['test'];

      if (testScript) {
        if (testScript.includes('coverage')) {
          issues.push({
            severity: 'medium',
            message: 'Test script found but no coverage report detected',
            recommendation:
              'Run tests with coverage (e.g., `npm test -- --coverage`) before running the audit.',
          });
          details +=
            'Found `test` script in package.json but no coverage artifacts in `coverage/` directory.';
        } else {
          issues.push({
            severity: 'medium',
            message: 'Test script found but coverage not configured',
            recommendation:
              'Update your test script to include coverage collection (e.g., `vitest run --coverage`).',
          });
          details += `Found \`test\` script ("${testScript}") but it does not appear to run coverage.`;
        }
      } else {
        issues.push({
          severity: 'high',
          message: 'No test script found',
          recommendation:
            'Add a testing framework (like Jest or Vitest) and configure a `test` script.',
        });
        details += 'No `test` script found in package.json.';
      }
    } catch (_error) {
      // Ignore
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues,
    };
  }
}
