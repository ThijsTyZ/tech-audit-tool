import fs from 'fs/promises';
import ignore from 'ignore';
import path from 'path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';

export class TypeScriptTypesAspect implements AuditAspect {
  public readonly id = 'typescript-types';
  public readonly name = 'TypeScript Types';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Load .gitignore if it exists
    const ig = ignore();
    try {
      const gitignorePath = path.join(context.projectRoot, '.gitignore');
      const gitignoreContent = await fs.readFile(gitignorePath, 'utf-8');
      ig.add(gitignoreContent);
    } catch (_error) {
      // Ignore if .gitignore doesn't exist or can't be read
    }

    const sourceExtensions = ['.ts', '.tsx', '.vue', '.svelte'];
    const sourceFiles = context.files.filter(
      (file) =>
        !ig.ignores(file) &&
        sourceExtensions.some((extension) => file.endsWith(extension)) &&
        !file.endsWith('.d.ts') &&
        !file.includes('.test.') &&
        !file.includes('.spec.') &&
        !file.includes('.mock.') &&
        !file.includes('.stories.'),
    );

    const counts = {
      anyType: 0,
      objectType: 0,
      functionType: 0,
    };

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const lines = content.split('\n');

        for (let index = 0; index < lines.length; index++) {
          const line = lines[index];
          if (!line) continue;

          const trimmed = line.trim();
          if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

          // Check for ": any"
          // We look for a colon followed by "any", ensuring "any" is a whole word
          // We also try to avoid matching inside strings or comments (though comments are partly handled above)
          if (
            /:\s*any\b/.test(line) &&
            !line.includes("'") &&
            !line.includes('"') &&
            !line.includes('`')
          ) {
            counts.anyType++;
            score -= 5;
            issues.push({
              severity: 'high',
              message: 'Usage of "any" type detected',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation:
                'Avoid using "any". It disables type checking. Use "unknown" or a specific type instead.',
            });
            continue;
          }

          // Check for ": object"
          // Lowercase "object" is the non-primitive object type
          if (
            /:\s*object\b/.test(line) &&
            !line.includes("'") &&
            !line.includes('"') &&
            !line.includes('`')
          ) {
            counts.objectType++;
            score -= 2;
            issues.push({
              severity: 'medium',
              message: 'Usage of "object" type detected',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation:
                'The "object" type is too generic. Use "Record<string, unknown>" or define an interface/type for better type safety.',
            });
            continue;
          }

          // Check for ": Function"
          // Uppercase "Function" is the global Function type
          if (
            /:\s*Function\b/.test(line) &&
            !line.includes("'") &&
            !line.includes('"') &&
            !line.includes('`')
          ) {
            counts.functionType++;
            score -= 2;
            issues.push({
              severity: 'medium',
              message: 'Usage of "Function" type detected',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation:
                'The "Function" type is unsafe as it accepts any arguments and returns any. Use a specific function signature like "() => void".',
            });
          }
        }
      } catch (_error) {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    let summary = 'No unsafe type usage found.';
    const totalIssues = issues.length;
    if (totalIssues > 0) {
      const parts: Array<string> = [];
      if (counts.anyType > 0) parts.push(`${counts.anyType.toString()} "any" types`);
      if (counts.objectType > 0) parts.push(`${counts.objectType.toString()} "object" types`);
      if (counts.functionType > 0) parts.push(`${counts.functionType.toString()} "Function" types`);
      summary = `Found ${totalIssues.toString()} unsafe type usage(s): ${parts.join(', ')}`;
    }

    const details = `Scanned ${sourceFiles.length.toString()} files for generic types (any, object, Function).`;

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
