import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { createGitignoreFilter, toRelativePosixPath } from '../../utils/fileFilters';

interface CallOccurrence {
  readonly filePath: string;
  readonly line: number;
  readonly rawLine: string;
}

interface DuplicateCallGroup {
  readonly pattern: string;
  readonly occurrences: ReadonlyArray<CallOccurrence>;
}

function normalizeCallSignature(call: string): string {
  return call.replaceAll(/\s+/g, ' ').trim();
}

/**
 * Extracts function calls that are candidates for DRY analysis.
 * Focuses on patterns that are likely to indicate duplicated logic:
 * - glob/file-matching calls with the same patterns
 * - identical exec/command calls
 * - repeated identical multi-argument function calls
 */
function extractCallSignatures(
  content: string,
  filePath: string,
): ReadonlyArray<{ readonly signature: string; readonly occurrence: CallOccurrence }> {
  const results: Array<{ readonly signature: string; readonly occurrence: CallOccurrence }> = [];
  const lines = content.split('\n');

  // Match function calls with glob patterns or string arguments
  const callPatterns = [
    // fastGlob / glob calls with pattern arguments
    /(?:fastGlob|glob|globSync)\s*\(\s*(\[.*?\]|['"`].*?['"`])/,
    // exec/execSync calls with string arguments
    /(?:execSync|exec|execFile|execFileSync|spawnSync)\s*\(\s*(['"`].*?['"`])/,
    // Identical multi-line utility function calls
    /(?:ensureDockerImage|runDockerContainer)\s*\([^)]+\)/,
  ];

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

    for (const pattern of callPatterns) {
      const match = pattern.exec(line);
      if (match) {
        // Normalize the signature for comparison
        const signature = normalizeCallSignature(match[0]);
        results.push({
          signature,
          occurrence: {
            filePath,
            line: index + 1,
            rawLine: trimmed.slice(0, 120),
          },
        });
      }
    }
  }

  return results;
}

export class DryAnalysisAspect implements AuditAspect {
  public readonly id = 'dry-analysis' as AspectId;
  public readonly name = 'DRY Analysis';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const baseFiles = context.isPrMode ? await context.getChangedFiles() : context.files;
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];

    const sourceFiles = baseFiles.filter((file) => {
      const relativePosixPath = toRelativePosixPath(file, context.projectRoot);
      return (
        !ig.ignores(relativePosixPath) &&
        !file.includes('node_modules') &&
        !file.includes('dist') &&
        !file.includes('.test.') &&
        !file.includes('.spec.') &&
        !file.includes('__tests__') &&
        sourceExtensions.some((extension) => file.endsWith(extension))
      );
    });

    // Collect all call signatures across files
    const signatureMap = new Map<string, Array<CallOccurrence>>();

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const calls = extractCallSignatures(content, file);

        for (const { signature, occurrence } of calls) {
          const existing = signatureMap.get(signature);
          if (existing) {
            existing.push(occurrence);
          } else {
            signatureMap.set(signature, [occurrence]);
          }
        }
      } catch {
        // Ignore read errors
      }
    }

    // Find duplicates (same call in 2+ different files)
    const duplicateGroups: Array<DuplicateCallGroup> = [];
    for (const [signature, occurrences] of signatureMap) {
      // Only flag when the same pattern appears in multiple different files
      const uniqueFiles = new Set(occurrences.map((occurrence) => occurrence.filePath));
      if (uniqueFiles.size >= 2) {
        duplicateGroups.push({ pattern: signature, occurrences });
      }
    }

    for (const group of duplicateGroups) {
      const deduction = Math.min(10, group.occurrences.length * 2);
      score -= deduction;

      const locationList = group.occurrences
        .map(
          (occurrence) =>
            `  - ${toRelativePosixPath(occurrence.filePath, context.projectRoot)}:${occurrence.line.toString()}`,
        )
        .join('\n');

      const uniqueRelativeFiles = new Set(
        group.occurrences.map((occurrence) =>
          toRelativePosixPath(occurrence.filePath, context.projectRoot),
        ),
      );

      issues.push({
        severity: group.occurrences.length > 3 ? 'medium' : 'low',
        message: `Duplicated call pattern found in ${group.occurrences.length.toString()} locations across ${uniqueRelativeFiles.size.toString()} files: ${group.pattern.slice(0, 80)}`,
        details: `Identical call found in:\n${locationList}`,
        recommendation:
          'Extract this repeated call into a shared utility function to reduce duplication and ensure consistency when the pattern needs to change.',
      });
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} duplicated call pattern(s) across files.`
          : 'No significant cross-file call duplication found.',
      details: `Analyzed ${sourceFiles.length.toString()} source files for repeated function call patterns.`,
      issues,
    };
  }
}
