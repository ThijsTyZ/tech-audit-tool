import JSON5 from 'json5';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type Severity,
  type AspectId,
} from '../../types';
import { findLineOfJsonKey } from '../../utils/lineFinder';

const tsconfigPath = 'tsconfig.json';

interface Config {
  compilerOptions?: Record<string, unknown>;
}

const strictFlags = [
  {
    name: 'noImplicitAny',
    score: 15,
    severity: 'high' as Severity,
    rationale: 'Prevents defaulting to "any".',
  },
  {
    name: 'strictNullChecks',
    score: 15,
    severity: 'high' as Severity,
    rationale: 'Ensures "null" and "undefined" are distinct.',
  },
  {
    name: 'strictFunctionTypes',
    score: 5,
    severity: 'medium' as Severity,
    rationale: 'Stricter checking for function parameters.',
  },
  {
    name: 'strictBindCallApply',
    score: 5,
    severity: 'medium' as Severity,
    rationale: 'Stricter checking for bind, call, apply.',
  },
  {
    name: 'strictPropertyInitialization',
    score: 5,
    severity: 'medium' as Severity,
    rationale: 'Ensures class properties are initialized.',
  },
  {
    name: 'noImplicitThis',
    score: 5,
    severity: 'medium' as Severity,
    rationale: 'Prevents "this" from implicitly being "any".',
  },
  {
    name: 'useUnknownInCatchVariables',
    score: 5,
    severity: 'low' as Severity,
    rationale: 'Unknown in catch variables.',
  },
  {
    name: 'alwaysStrict',
    score: 5,
    severity: 'low' as Severity,
    rationale: 'Parses in ES strict mode.',
  },
];

const extraFlags = [
  {
    name: 'noUncheckedIndexedAccess',
    score: 5,
    severity: 'medium' as Severity,
    rationale: 'Adds undefined to indexed access.',
  },
  {
    name: 'noImplicitReturns',
    score: 5,
    severity: 'low' as Severity,
    rationale: 'Ensures all code paths return.',
  },
  {
    name: 'noFallthroughCasesInSwitch',
    score: 5,
    severity: 'low' as Severity,
    rationale: 'Prevents switch fallthrough.',
  },
  {
    name: 'forceConsistentCasingInFileNames',
    score: 5,
    severity: 'medium' as Severity,
    rationale: 'Consistent casing in imports.',
  },
];

export class TypeScriptAspect implements AuditAspect {
  public readonly id = 'typescript' as AspectId;
  public readonly name = 'TypeScript Configuration';

  public async run(context: AuditContext): Promise<AspectResult> {
    if (!(await context.fileExists('tsconfig.json'))) {
      return this.missingConfigResult();
    }

    try {
      const content = await context.readFile('tsconfig.json');
      const config: Config = JSON5.parse(content);
      const options = config.compilerOptions || {};
      const issues: Array<AuditIssue> = [];
      let score = 100;

      if (options['strict'] !== true) {
        score -= 10;
        issues.push({
          severity: 'high',
          message: 'Strict mode is not explicitly enabled',
          details: 'TypeScript strict mode is recommended as a baseline.',
          recommendation: 'Set "strict": true in compilerOptions.',
          filePath: tsconfigPath,
          ...this.configLine(content, 'strict'),
        });
      }

      score -= this.checkFlags(options, strictFlags, issues, true, content);
      score -= this.checkFlags(options, extraFlags, issues, false, content);

      const tscScoreDeduction = await this.checkTscErrors(context, issues);
      score -= tscScoreDeduction;

      return {
        aspectId: this.id,
        aspectName: this.name,
        score: Math.max(0, score),
        summary: this.getSummary(score, issues.length),
        details: 'Checked tsconfig.json for strictness and quality flags.',
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Failed to parse tsconfig.json',
        details: String(error),
        issues: [],
      };
    }
  }

  private checkFlags(
    options: Record<string, unknown>,
    flags: typeof strictFlags,
    issues: Array<AuditIssue>,
    isStrict: boolean,
    content: string,
  ): number {
    let deduction = 0;
    for (const flag of flags) {
      const enabled = options[flag.name] ?? (isStrict && options['strict'] === true);
      if (enabled !== true) {
        deduction += flag.score;
        issues.push({
          severity: flag.severity,
          message: `${flag.name} is disabled`,
          details: flag.rationale,
          recommendation: `Enable "${flag.name}": true.`,
          filePath: tsconfigPath,
          ...this.configLine(content, flag.name),
        });
      }
    }
    return deduction;
  }

  /** Points at the flag's own line when present, otherwise at compilerOptions. */
  private configLine(content: string, key: string): { line?: number } {
    const line = findLineOfJsonKey(content, key) ?? findLineOfJsonKey(content, 'compilerOptions');
    return line === undefined ? {} : { line };
  }

  private async checkTscErrors(context: AuditContext, issues: Array<AuditIssue>): Promise<number> {
    // tsc exits with a non-zero code when it finds errors, and prints them to stdout.
    const result = await context.runCommand('npx', ['tsc', '--noEmit']);
    const output = result.stdout;
    if (result.failure === undefined && output.includes('error TS')) {
      const count = (output.match(/error TS/g) || []).length;
      issues.push({
        severity: 'high',
        message: 'TypeScript compilation errors',
        details: `Found ${count} errors.\n${output.slice(0, 300)}...`,
        recommendation: 'Fix the TypeScript errors.',
      });
      return Math.min(30, count * 5);
    }
    if (result.exitCode === 0) return 0;

    // The compiler did not run, or npx could not find it: without diagnostics a non-zero
    // exit says nothing about the code.
    const reason =
      result.failure ??
      (result.stderr.trim() ||
        output.trim() ||
        `Exited with code ${String(result.exitCode)} without compiler diagnostics.`);
    issues.push({
      severity: 'medium',
      message: 'Could not run the TypeScript compiler',
      details: reason.slice(0, 500),
      recommendation:
        'Make sure `npx tsc --noEmit` works in this project, then run the audit again.',
      isExecutionFailure: true,
    });
    return 10;
  }

  private missingConfigResult(): AspectResult {
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: 0,
      summary: 'TypeScript is not configured.',
      details: 'No tsconfig.json found.',
      issues: [
        {
          severity: 'critical',
          message: 'Missing tsconfig.json',
          recommendation: 'Run `tsc --init`.',
        },
      ],
    };
  }

  private getSummary(score: number, issueCount: number): string {
    if (score >= 100) return 'TypeScript configuration is excellent.';
    if (score >= 80) return 'TypeScript configuration is good, but could be stricter.';
    return `TypeScript configuration is loose (${issueCount} issues/recommendations).`;
  }
}
