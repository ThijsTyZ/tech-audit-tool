import fs from 'fs/promises';
import ignore from 'ignore';
import path from 'path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';
import { fileFilters } from '../../utils/fileFilters';

export class PrimitiveObsessionAspect implements AuditAspect {
  public readonly id = 'primitive-obsession';
  public readonly name = 'Primitive Obsession Analysis';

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
    const sourceFiles = context.files.filter((file) => {
      const relativePath = path.relative(context.projectRoot, file);
      return (
        !ig.ignores(relativePath) &&
        sourceExtensions.some((extension) => file.endsWith(extension)) &&
        fileFilters.isSourceFile(file)
      );
    });

    const counts = {
      ids: 0,
      emails: 0,
      urls: 0,
      uuids: 0,
      passwords: 0,
    };

    for (const file of sourceFiles) {
      try {
        const content = await context.readFile(file);
        const lines = content.split('\n');

        for (let index = 0; index < lines.length; index++) {
          const line = lines[index];
          if (!line) continue;

          const trimmed = line.trim();
          if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'))
            continue;

          // Check for Ids
          if (/\b(\w*Id|id)\s*:\s*(string|number)\b/.test(line) && !this.isInsideString(line)) {
            counts.ids++;
            score -= 3;
            issues.push({
              severity: 'medium',
              message: 'Potential Primitive Obsession: ID typed as string or number',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation:
                'Use a Branded Type, Nominal Type, or specific Interface instead of primitive string/number for IDs to prevent mixing different IDs.',
            });
          }

          // Check for Emails
          if (/\b(\w*Email|email)\s*:\s*string\b/.test(line) && !this.isInsideString(line)) {
            counts.emails++;
            score -= 3;
            issues.push({
              severity: 'medium',
              message: 'Potential Primitive Obsession: Email typed as string',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation:
                'Use a specific Email type or alias to clarify intent and allow potential validation guarantees.',
            });
          }

          // Check for URLs
          if (/\b(\w*Url|url)\s*:\s*string\b/.test(line) && !this.isInsideString(line)) {
            counts.urls++;
            score -= 3;
            issues.push({
              severity: 'medium',
              message: 'Potential Primitive Obsession: URL typed as string',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation:
                'Use a URL type (like the URL class or a branded type) instead of a raw string.',
            });
          }

          // Check for UUIDs
          if (/\b(\w*Uuid|uuid)\s*:\s*string\b/.test(line) && !this.isInsideString(line)) {
            counts.uuids++;
            score -= 3;
            issues.push({
              severity: 'medium',
              message: 'Potential Primitive Obsession: UUID typed as string',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation: 'Use a specific UUID type to ensure only valid UUIDs are assigned.',
            });
          }

          // Check for Passwords
          if (/\b(\w*Password|password)\s*:\s*string\b/.test(line) && !this.isInsideString(line)) {
            counts.passwords++;
            score -= 3;
            issues.push({
              severity: 'medium',
              message: 'Potential Primitive Obsession: Password typed as string',
              filePath: file,
              line: index + 1,
              snippet: trimmed.substring(0, 100),
              recommendation:
                'Consider handling passwords with specialized types or classes that handle hashing or masking automatically.',
            });
          }
        }
      } catch (_error) {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    let summary = 'No primitive obsession patterns found.';
    const totalIssues = issues.length;
    if (totalIssues > 0) {
      const parts: Array<string> = [];
      if (counts.ids > 0) parts.push(`${counts.ids} ID(s)`);
      if (counts.emails > 0) parts.push(`${counts.emails} Email(s)`);
      if (counts.urls > 0) parts.push(`${counts.urls} URL(s)`);
      if (counts.uuids > 0) parts.push(`${counts.uuids} UUID(s)`);
      if (counts.passwords > 0) parts.push(`${counts.passwords} Password(s)`);
      summary = `Found ${totalIssues} potential primitive obsession issue(s): ${parts.join(', ')}`;
    }

    const details = `Scanned ${sourceFiles.length} files for primitive types used as domain concepts (IDs, Emails, URLs, etc).`;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues,
    };
  }

  private isInsideString(line: string): boolean {
    return line.includes("'") || line.includes('"') || line.includes('`');
  }
}
