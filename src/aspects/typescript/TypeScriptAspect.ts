import JSON5 from 'json5';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';

interface CompilerOptions {
  [key: string]: unknown;
  strict?: boolean;
}

interface TsConfig {
  compilerOptions?: CompilerOptions;
}

export class TypeScriptAspect implements AuditAspect {
  public readonly id = 'typescript';
  public readonly name = 'TypeScript Configuration';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;
    let summary = 'TypeScript configuration looks good.';

    const tsconfigPath = 'tsconfig.json';
    const exists = await context.fileExists(tsconfigPath);

    if (!exists) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'TypeScript is not configured.',
        details: 'No tsconfig.json found in the project root.',
        issues: [
          {
            severity: 'critical',
            message: 'Missing tsconfig.json',
            recommendation: 'Run `tsc --init` to create a TypeScript configuration.',
          },
        ],
      };
    }

    try {
      const content = await context.readFile(tsconfigPath);
      const config: TsConfig = JSON5.parse(content);
      const compilerOptions: CompilerOptions = config.compilerOptions || {};

      // Helper to check if a flag is enabled (considering 'strict' default)
      const isEnabled = (option: string, strictDefault = true): boolean => {
        if (compilerOptions[option] !== undefined) {
          return compilerOptions[option] === true;
        }
        // If strict is true, most strict flags are true by default
        if (compilerOptions.strict === true && strictDefault) {
          return true;
        }
        return false;
      };

      // Core Strict Flags (included in "strict": true)
      const strictFlags = [
        {
          name: 'noImplicitAny',
          score: 15,
          severity: 'high' as const,
          rationale:
            'Prevents the compiler from defaulting to "any" when type inference fails, ensuring you explicitly type everything for better type safety.',
        },
        {
          name: 'strictNullChecks',
          score: 15,
          severity: 'high' as const,
          rationale:
            'Ensures that "null" and "undefined" are distinct types, preventing common runtime errors like "cannot read property of undefined".',
        },
        {
          name: 'strictFunctionTypes',
          score: 5,
          severity: 'medium' as const,
          rationale:
            'Enforces stricter checking for function parameter types, preventing unsafe function assignments.',
        },
        {
          name: 'strictBindCallApply',
          score: 5,
          severity: 'medium' as const,
          rationale:
            'Ensures that "bind", "call", and "apply" methods are invoked with the correct argument types.',
        },
        {
          name: 'strictPropertyInitialization',
          score: 5,
          severity: 'medium' as const,
          rationale:
            'Ensures that class properties are initialized in the constructor, preventing access to uninitialized variables.',
        },
        {
          name: 'noImplicitThis',
          score: 5,
          severity: 'medium' as const,
          rationale:
            'Prevents "this" from implicitly being "any", which can lead to context-related errors.',
        },
        {
          name: 'useUnknownInCatchVariables',
          score: 5,
          severity: 'low' as const,
          rationale:
            'Types catch clause variables as "unknown" instead of "any", forcing you to check the type before using the error.',
        },
        {
          name: 'alwaysStrict',
          score: 5,
          severity: 'low' as const,
          rationale:
            'Parses files in ECMAScript strict mode, enabling stricter parsing and error handling.',
        },
      ];

      let missingStrictCount = 0;

      // Check strict mode first
      if (compilerOptions.strict !== true) {
        issues.push({
          severity: 'medium',
          message: 'Strict mode is not explicitly enabled',
          details:
            '"strict": true is recommended as a baseline. It enables a wide range of type checking behavior that results in stronger guarantees of program correctness.',
          recommendation: 'Enable "strict": true in compilerOptions.',
        });
        // We don't deduct huge points here if individual flags are enabled,
        // but we'll deduct for missing individual flags below.
      }

      for (const flag of strictFlags) {
        if (!isEnabled(flag.name)) {
          score -= flag.score;
          missingStrictCount++;
          issues.push({
            severity: flag.severity,
            message: `${flag.name} is disabled`,
            details: flag.rationale,
            recommendation: `Enable "${flag.name}": true for better type safety.`,
          });
        }
      }

      // Extra Quality Flags (NOT included in "strict": true)
      const extraFlags = [
        {
          name: 'noUncheckedIndexedAccess',
          score: 5,
          severity: 'medium' as const,
          rationale:
            'Adds "undefined" to the type of any indexed access (e.g., array[0]), forcing you to handle potential missing values.',
        },
        {
          name: 'noImplicitReturns',
          score: 5,
          severity: 'low' as const,
          rationale:
            'Ensures all code paths in a function return a value, preventing accidental "undefined" returns.',
        },
        {
          name: 'noFallthroughCasesInSwitch',
          score: 5,
          severity: 'low' as const,
          rationale: 'Prevents accidental fallthroughs in switch statements, which are often bugs.',
        },
        {
          name: 'forceConsistentCasingInFileNames',
          score: 5,
          severity: 'medium' as const,
          rationale:
            'Ensures consistent casing in imports, preventing issues on case-sensitive file systems (like CI/CD environments).',
        }, // Important for cross-OS
        {
          name: 'skipLibCheck',
          score: 0,
          severity: 'info' as const,
          rationale:
            'Skips type checking of declaration files, which can speed up compilation but might hide issues in dependencies.',
        }, // Usually good for perf, but not strictness
      ];

      for (const flag of extraFlags) {
        // These default to false usually, so we just check if they are explicitly true
        // Exception: forceConsistentCasingInFileNames defaults to true in `tsc --init` but false in engine?
        // Actually forceConsistentCasingInFileNames is not part of strict, but highly recommended.

        if (compilerOptions[flag.name] !== true) {
          // Don't penalize too heavily for these "extra" ones, but deduct a bit
          if (flag.score > 0) {
            score -= flag.score;
            issues.push({
              severity: flag.severity,
              message: `${flag.name} is not enabled`,
              details: flag.rationale,
              recommendation: `Consider enabling "${flag.name}": true.`,
            });
          }
        }
      }

      if (score < 0) score = 0;

      if (missingStrictCount > 0) {
        summary = `TypeScript configuration is loose (${missingStrictCount.toString()} strict checks disabled).`;
      } else if (score < 100) {
        summary = 'TypeScript configuration is good, but could be stricter.';
      } else {
        summary = 'TypeScript configuration is excellent.';
      }

      // Check for actual compilation errors
      try {
        // We use --noEmit to just check for errors without generating files
        // We assume tsc is available in the environment or project
        const output = await context.execCommand('npx tsc --noEmit');

        // If output contains "error TS", it likely has issues
        if (output.includes('error TS')) {
          const errorCount = (output.match(/error TS/g) || []).length;
          score -= Math.min(30, errorCount * 5); // Deduct up to 30 points for errors
          if (score < 0) score = 0;

          issues.push({
            severity: 'high',
            message: 'TypeScript compilation errors found',
            details: `Found ${errorCount.toString()} compilation errors.\n\nOutput snippet:\n${output.slice(0, 500)}...`,
            recommendation: 'Fix the TypeScript errors in the project.',
          });
          summary += ` However, there are ${errorCount.toString()} compilation errors.`;
        }
      } catch (_error) {
        // If execution fails completely (e.g. npx not found), we might want to log it or ignore
        // For now, we'll just ignore execution failures that aren't compilation errors
      }
    } catch (error) {
      score = 0;
      issues.push({
        severity: 'critical',
        message: 'Failed to parse tsconfig.json',
        details: String(error),
      });
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details: 'Checked tsconfig.json for strictness and quality flags.',
      issues,
    };
  }
}
