import madge from 'madge';
import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';

export class CircularDependencyAspect implements AuditAspect {
  public readonly id = 'circular-dependency' as AspectId;
  public readonly name = 'Circular Dependency Check';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let summary = '';
    let score = 100;

    let circularDependencies: Array<Array<string>> = [];

    try {
      // Run madge on the project root
      // We look for TS/JS files. Madge handles extensions automatically usually,
      // but providing the fileExtensions option can be safer?
      // Default madge behavior on a directory is recursive scan.
      const madgeResult = await madge(context.projectRoot, {
        fileExtensions: ['ts', 'tsx', 'js', 'jsx'],
        excludeRegExp: [
          /node_modules/,
          /dist/,
          /build/,
          /coverage/,
          /\.test\.(ts|js|tsx|jsx)$/,
          /\.spec\.(ts|js|tsx|jsx)$/,
        ],
        tsConfig: path.join(context.projectRoot, 'tsconfig.json'),
      });

      circularDependencies = madgeResult.circular();
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Error running circular dependency check.',
        details: error instanceof Error ? error.message : String(error),
        issues: [
          {
            severity: 'critical',
            message: 'Failed to execute circular dependency check.',
            details: String(error),
          },
        ],
      };
    }

    if (circularDependencies.length > 0) {
      summary = `Found ${circularDependencies.length} circular dependencies.`;
      score = Math.max(0, 100 - circularDependencies.length * 10); // Deduct 10 points per cycle

      for (const cycle of circularDependencies) {
        const cyclePath = cycle.join(' -> ');
        issues.push({
          severity: 'high',
          message: `Circular dependency detected: ${cyclePath}`,
          filePath: cycle[0] || 'unknown', // Blame the first file in the cycle
          recommendation:
            'Refactor code to break the circular dependency. Common solutions include moving shared logic to a separate file ("code splitting") or using dependency injection.',
          details: `Cycle: ${cycle.join('\n -> ')}`,
        });
      }
    } else {
      summary = 'No circular dependencies found.';
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      issues,
      details:
        circularDependencies.length > 0
          ? `Found ${circularDependencies.length} cycles.\nSee issues for details.`
          : 'Dependencies are acyclic.',
    };
  }
}
