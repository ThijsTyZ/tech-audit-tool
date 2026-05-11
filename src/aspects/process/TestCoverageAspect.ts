import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';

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

function calculatePercentage(metric: CoverageMetric): number {
  return metric.total > 0 ? (metric.covered / metric.total) * 100 : 0;
}

function formatMetric(label: string, pct: number, metric: CoverageMetric): string {
  return `- ${label}: ${pct.toFixed(2)}% (${metric.covered.toString()}/${metric.total.toString()})`;
}

function aggregateCoverageData(coverage: CoverageReport): CoverageData {
  if (coverage.total) return coverage.total;

  return Object.values(coverage).reduce(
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
}

function buildCoverageSummaryResult(total: CoverageData): {
  score: number;
  summary: string;
  details: string;
} {
  const linePct = calculatePercentage(total.lines);
  const statementPct = calculatePercentage(total.statements);
  const functionPct = calculatePercentage(total.functions);
  const branchPct = calculatePercentage(total.branches);

  const score = Math.round(linePct);

  return {
    score,
    summary: `Test coverage is ${score.toString()}%.`,
    details: `**Coverage Summary:**
${formatMetric('Lines', linePct, total.lines)}
${formatMetric('Statements', statementPct, total.statements)}
${formatMetric('Functions', functionPct, total.functions)}
${formatMetric('Branches', branchPct, total.branches)}`,
  };
}

function createLowCoverageIssue(score: number): AuditIssue {
  return {
    severity: score < 50 ? 'high' : 'medium',
    message: `Test coverage is low (${score.toString()}%)`,
    recommendation: 'Write more tests to increase coverage to at least 80%.',
  };
}

function parseLcovMetric(matches: ReadonlyArray<string>): number {
  return matches.reduce((sum, m) => {
    const parts = m.split(':');
    return sum + (parts[1] ? Number.parseInt(parts[1], 10) : 0);
  }, 0);
}

export class TestCoverageAspect implements AuditAspect {
  public readonly id = 'test-coverage' as AspectId;
  public readonly name = 'Test Coverage';

  public async run(context: AuditContext): Promise<AspectResult> {
    const coverageSummaryResult = await this.tryParseCoverageSummary(context);
    if (coverageSummaryResult) return coverageSummaryResult;

    const lcovResult = await this.tryParseLcov(context);
    if (lcovResult) return lcovResult;

    return this.buildFallbackResult(context);
  }

  private async tryParseCoverageSummary(context: AuditContext): Promise<AspectResult | undefined> {
    const summaryPath = 'coverage/coverage-summary.json';
    if (!(await context.fileExists(summaryPath))) return undefined;

    try {
      const content = await context.readFile(summaryPath);
      const coverage = JSON.parse(content) as CoverageReport;
      const total = aggregateCoverageData(coverage);
      const { score, summary, details } = buildCoverageSummaryResult(total);

      const issues: Array<AuditIssue> = [];
      if (score < 80) {
        issues.push(createLowCoverageIssue(score));
      }

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary,
        details,
        issues,
      };
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error
          ? error.message
          : 'Unknown error while parsing coverage-summary.json';

      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Found coverage/coverage-summary.json but failed to parse it.',
        details:
          'The file `coverage/coverage-summary.json` exists but could not be parsed as JSON.\n\n' +
          `Parsing error: ${errorMessage}`,
        issues: [],
      };
    }
  }

  private async tryParseLcov(context: AuditContext): Promise<AspectResult | undefined> {
    const lcovPath = 'coverage/lcov.info';
    if (!(await context.fileExists(lcovPath))) return undefined;

    try {
      const content = await context.readFile(lcovPath);
      const lfMatches = content.match(/^LF:(\d+)/gm);
      const lhMatches = content.match(/^LH:(\d+)/gm);

      if (!lfMatches || !lhMatches) {
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 0,
          summary: 'Found coverage/lcov.info but could not extract coverage data.',
          details:
            'The file `coverage/lcov.info` exists but does not contain the expected `LF` (lines found) ' +
            'and `LH` (lines hit) records. Ensure your test runner is generating a valid lcov report.',
          issues: [],
        };
      }

      const totalLines = parseLcovMetric(lfMatches);
      const coveredLines = parseLcovMetric(lhMatches);
      const linePct = totalLines > 0 ? (coveredLines / totalLines) * 100 : 0;
      const score = Math.round(linePct);

      const issues: Array<AuditIssue> = [];
      if (score < 80) {
        issues.push(createLowCoverageIssue(score));
      }

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary: `Test coverage is ${score.toString()}% (from lcov).`,
        details: `**Coverage Summary (lcov):**\n- Lines: ${linePct.toFixed(2)}% (${coveredLines.toString()}/${totalLines.toString()})`,
        issues,
      };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Found coverage/lcov.info but failed to read or parse it.',
        details:
          'The file `coverage/lcov.info` exists but could not be read or parsed.\n\n' +
          `Parsing error: ${errorMessage}`,
        issues: [],
      };
    }
  }

  private classifyTestFiles(files: ReadonlyArray<string>): {
    unit: number;
    integration: number;
    endToEnd: number;
    total: number;
  } {
    let unit = 0;
    let integration = 0;
    let endToEnd = 0;

    for (const file of files) {
      const lower = file.toLowerCase();
      if (
        lower.includes('.e2e.') ||
        lower.includes('cypress/') ||
        lower.includes('playwright/') ||
        lower.includes('e2e/')
      ) {
        endToEnd++;
      } else if (lower.includes('.integration.') || lower.includes('integration/')) {
        integration++;
      } else if (
        lower.includes('.test.') ||
        lower.includes('.spec.') ||
        lower.includes('__tests__/')
      ) {
        unit++;
      }
    }

    return { unit, integration, endToEnd, total: unit + integration + endToEnd };
  }

  private async buildFallbackResult(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let details = '';

    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as { scripts?: Record<string, string> };
      const testScript = packageJson.scripts?.['test'];

      const result = this.analyzeTestScript(testScript);
      issues.push(result.issue);
      details = result.details;
    } catch {
      // Ignore
    }

    // Add test type classification
    const testTypes = this.classifyTestFiles(context.files);
    if (testTypes.total > 0) {
      details += `\n\n**Test Type Distribution:**\n- Unit tests: ${testTypes.unit.toString()}\n- Integration tests: ${testTypes.integration.toString()}\n- E2E tests: ${testTypes.endToEnd.toString()}`;

      if (testTypes.unit > 0 && testTypes.integration === 0 && testTypes.endToEnd === 0) {
        issues.push({
          severity: 'low',
          message: 'Only unit tests detected — no integration or E2E tests',
          recommendation:
            'Add integration tests (API/database) and E2E tests (Cypress, Playwright) for more comprehensive coverage.',
        });
      }
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: 0,
      summary: 'No test coverage report found.',
      details,
      issues,
    };
  }

  private analyzeTestScript(testScript: string | undefined): {
    issue: AuditIssue;
    details: string;
  } {
    if (!testScript) {
      return {
        issue: {
          severity: 'high',
          message: 'No test script found',
          recommendation:
            'Add a testing framework (like Jest or Vitest) and configure a `test` script.',
        },
        details: 'No `test` script found in package.json.',
      };
    }

    if (testScript.includes('coverage')) {
      return {
        issue: {
          severity: 'medium',
          message: 'Test script found but no coverage report detected',
          recommendation:
            'Run tests with coverage (e.g., `npm test -- --coverage`) before running the audit.',
        },
        details:
          'Found `test` script in package.json but no coverage artifacts in `coverage/` directory.',
      };
    }

    return {
      issue: {
        severity: 'medium',
        message: 'Test script found but coverage not configured',
        recommendation:
          'Update your test script to include coverage collection (e.g., `vitest run --coverage`).',
      },
      details: `Found \`test\` script ("${testScript}") but it does not appear to run coverage.`,
    };
  }
}
