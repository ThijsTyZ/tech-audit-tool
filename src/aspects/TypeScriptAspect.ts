import JSON5 from 'json5';
import { AuditAspect, AuditContext, AspectResult, AuditIssue } from '../types';

export class TypeScriptAspect implements AuditAspect {
  id = 'typescript';
  name = 'TypeScript Configuration';

  async run(context: AuditContext): Promise<AspectResult> {
    const issues: AuditIssue[] = [];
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
        issues: [{
          severity: 'critical',
          message: 'Missing tsconfig.json',
          recommendation: 'Run `tsc --init` to create a TypeScript configuration.'
        }]
      };
    }

    try {
      const content = await context.readFile(tsconfigPath);
      const config = JSON5.parse(content);
      const compilerOptions = config.compilerOptions || {};
      
      // Helper to check if a flag is enabled (considering 'strict' default)
      const isEnabled = (option: string, strictDefault = true) => {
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
        { name: 'noImplicitAny', score: 15, severity: 'high' as const },
        { name: 'strictNullChecks', score: 15, severity: 'high' as const },
        { name: 'strictFunctionTypes', score: 5, severity: 'medium' as const },
        { name: 'strictBindCallApply', score: 5, severity: 'medium' as const },
        { name: 'strictPropertyInitialization', score: 5, severity: 'medium' as const },
        { name: 'noImplicitThis', score: 5, severity: 'medium' as const },
        { name: 'useUnknownInCatchVariables', score: 5, severity: 'low' as const },
        { name: 'alwaysStrict', score: 5, severity: 'low' as const },
      ];

      let missingStrictCount = 0;

      // Check strict mode first
      if (compilerOptions.strict !== true) {
        issues.push({
          severity: 'medium',
          message: 'Strict mode is not explicitly enabled',
          details: '"strict": true is recommended as a baseline.',
          recommendation: 'Enable "strict": true in compilerOptions.'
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
            recommendation: `Enable "${flag.name}": true for better type safety.`
          });
        }
      }

      // Extra Quality Flags (NOT included in "strict": true)
      const extraFlags = [
        { name: 'noUncheckedIndexedAccess', score: 5, severity: 'medium' as const },
        { name: 'noImplicitReturns', score: 5, severity: 'low' as const },
        { name: 'noFallthroughCasesInSwitch', score: 5, severity: 'low' as const },
        { name: 'forceConsistentCasingInFileNames', score: 5, severity: 'medium' as const }, // Important for cross-OS
        { name: 'skipLibCheck', score: 0, severity: 'info' as const } // Usually good for perf, but not strictness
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
               recommendation: `Consider enabling "${flag.name}": true.`
             });
           }
        }
      }

      if (score < 0) score = 0;

      if (missingStrictCount > 0) {
        summary = `TypeScript configuration is loose (${missingStrictCount} strict checks disabled).`;
      } else if (score < 100) {
        summary = 'TypeScript configuration is good, but could be stricter.';
      } else {
        summary = 'TypeScript configuration is excellent.';
      }

    } catch (e) {
      score = 0;
      issues.push({
        severity: 'critical',
        message: 'Failed to parse tsconfig.json',
        details: String(e)
      });
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details: 'Checked tsconfig.json for strictness and quality flags.',
      issues
    };
  }
}
