import fs from 'fs/promises';
import path from 'path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';

interface JscpdJsonLocation {
  line: number;
  column: number;
}

interface JscpdJsonFileBlock {
  name: string;
  startLoc: JscpdJsonLocation;
  endLoc: JscpdJsonLocation;
}

interface JscpdJsonClone {
  firstFile: JscpdJsonFileBlock;
  secondFile: JscpdJsonFileBlock;
  format: string;
  fragment: string;
  lines: number;
}

interface JscpdJsonOutput {
  duplicates?: Array<JscpdJsonClone>;
  statistics: {
    duplications: number;
    total: {
      lines: number;
      sources: number;
      size: number;
    };
  };
}

export class DuplicationAspect implements AuditAspect {
  public readonly id = 'duplication' as AspectId;
  public readonly name = 'Code Duplication Check';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let summary = '';
    let score = 100;

    try {
      // Execute jscpd via CLI to avoid programmatic API issues with ignores
      // We scan 'src' directory explicitly and ignore node_modules
      // Using --reporters json to get parseable output
      // Execute jscpd via CLI to avoid programmatic API issues with ignores
      // We scan 'src' directory explicitly and ignore node_modules
      // Using --reporters json to get parseable output
      const outputDirectory = path.join(context.projectRoot, '.jscpd-output');
      const reportFile = path.join(outputDirectory, 'jscpd-report.json');

      const command = `npx jscpd src --ignore "**/node_modules/**,**/dist/**,**/coverage/**,**/*.test.ts,**/*.spec.ts" --min-lines 20 --reporters json --output "${outputDirectory}" --silent --format "typescript,javascript"`;

      try {
        await context.execCommand(command);
      } catch (_error: unknown) {
        // jscpd exits with non-zero if duplicates are found. We ignore error here and check file.
        // eslint-disable-next-line sonarjs/no-ignored-exceptions
      }

      let output: JscpdJsonOutput;
      try {
        // eslint-disable-next-line unicorn/prefer-json-parse-buffer
        const fileContent = await fs.readFile(reportFile, 'utf-8');
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        output = JSON.parse(fileContent);

        // Cleanup
        await fs.rm(outputDirectory, { recursive: true, force: true });
      } catch (error) {
        // Attempt cleanup even on error
        try {
          await fs.rm(outputDirectory, { recursive: true, force: true });
        } catch {
          // Ignore cleanup errors
        }
        throw new Error(
          `Failed to read/parse jscpd report from ${reportFile}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }

      const detectedClones = output.duplicates ?? [];

      if (detectedClones.length > 0) {
        summary = `Found ${detectedClones.length} duplicated blocks.`;
        score = Math.max(0, 100 - detectedClones.length * 2); // Deduct 2 points per duplication

        for (const clone of detectedClones) {
          // Check if file is inside node_modules (double check)
          if (clone.firstFile.name.includes('node_modules')) continue;

          const duplicationLines = clone.lines;
          issues.push({
            severity: 'medium',
            message: `Found ${duplicationLines} lines of duplicated code.`,
            filePath: clone.firstFile.name,
            details: `Clone found in:\n1. ${clone.firstFile.name}:${clone.firstFile.startLoc.line}-${clone.firstFile.endLoc.line}\n2. ${clone.secondFile.name}:${clone.secondFile.startLoc.line}-${clone.secondFile.endLoc.line}`,
            recommendation:
              'Refactor the duplicated code into a shared function or component to reduce maintenance burden and improve consistency.',
          });
        }

        // Recalculate summary based on filtered issues if necessary
        if (issues.length !== detectedClones.length) {
          summary = `Found ${issues.length} relevant duplicated blocks.`;
          score = Math.max(0, 100 - issues.length * 2);
        }

        // If filtered issues is 0 but detectedClones > 0 (all were node_modules), update summary
        if (issues.length === 0 && detectedClones.length > 0) {
          summary = 'No significant code duplication found (filtered).';
          score = 100;
        }
      } else {
        summary = 'No significant code duplication found.';
      }

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary,
        issues,
        details:
          issues.length > 0
            ? `Found ${issues.length} code clones.`
            : 'No code duplication detected.',
      };
    } catch (error) {
      // If usage info is printed (args error), it usually goes to stderr or stdout
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Error running duplication check.',
        details: error instanceof Error ? error.message : String(error),
        issues: [
          {
            severity: 'critical',
            message: 'Failed to execute duplication check.',
            details: String(error),
          },
        ],
      };
    }
  }
}
