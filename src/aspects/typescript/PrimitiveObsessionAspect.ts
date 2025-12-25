import fs from 'fs/promises';
import ignore from 'ignore';
import path from 'path';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';
import { fileFilters } from '../../utils/fileFilters';

interface ObsessionPatterns {
  ids: number;
  emails: number;
  urls: number;
  uuids: number;
  passwords: number;
}

export class PrimitiveObsessionAspect implements AuditAspect {
  public readonly id = 'primitive-obsession' as AspectId;
  public readonly name = 'Primitive Obsession Analysis';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await this.loadGitIgnore(context.projectRoot);
    const sourceFiles = this.getSourceFiles(context, ig);

    const counts: ObsessionPatterns = {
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
          if (line === undefined || this.shouldSkipLine(line)) continue;

          const points = this.checkLine(line, file, index + 1, counts, issues);
          score -= points;
        }
      } catch (_error) {
        // eslint-disable-next-line sonarjs/no-ignored-exceptions
        // Ignore read errors for individual files to allow audit to continue
      }
    }

    score = Math.max(0, score);
    const summary = this.generateSummary(issues.length, counts);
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

  private async loadGitIgnore(projectRoot: string): Promise<ReturnType<typeof ignore>> {
    const ig = ignore();
    try {
      const gitignorePath = path.join(projectRoot, '.gitignore');
      const gitignoreContent = await fs.readFile(gitignorePath, 'utf-8');
      ig.add(gitignoreContent);
    } catch (_error) {
      // eslint-disable-next-line sonarjs/no-ignored-exceptions
      // Ignore if .gitignore doesn't exist or can't be read
    }
    return ig;
  }

  private getSourceFiles(context: AuditContext, ig: ReturnType<typeof ignore>): Array<string> {
    console.log(`[PrimitiveObsession] Initial files: ${context.files.length}`);
    if (context.files.length > 0) {
      console.log(`[PrimitiveObsession] First file sample: ${context.files[0]}`);
    }

    const sourceExtensions = ['.ts', '.tsx', '.vue', '.svelte'];
    const result = context.files.filter((file) => {
      const relativePath = path.isAbsolute(file) ? path.relative(context.projectRoot, file) : file;

      return (
        !relativePath.startsWith('..') &&
        !path.isAbsolute(relativePath) &&
        !ig.ignores(relativePath) &&
        sourceExtensions.some((extension) => file.endsWith(extension)) &&
        fileFilters.isSourceFile(file)
      );
    });
    console.log(`[PrimitiveObsession] Filtered files: ${result.length}`);
    return result;
  }

  private shouldSkipLine(line: string): boolean {
    if (!line) return true;
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      return true;
    }
    return false;
  }

  private checkLine(
    line: string,
    file: string,
    lineNumber: number,
    counts: ObsessionPatterns,
    issues: Array<AuditIssue>,
  ): number {
    const trimmed = line.trim();
    if (this.isInsideString(line)) return 0;

    let pointsDeducted = 0;

    // Check for IDs
    if (/\b(\w*Id|id)\s*:\s*(string|number)\b/.test(line)) {
      counts.ids++;
      pointsDeducted += 3;
      issues.push(
        this.createIssue(
          'ID typed as string or number',
          file,
          lineNumber,
          trimmed,
          'Use a Branded Type, Nominal Type, or specific Interface instead of primitive string/number for IDs to prevent mixing different IDs.',
        ),
      );
    }

    // Check for Emails
    if (/\b(\w*Email|email)\s*:\s*string\b/.test(line)) {
      counts.emails++;
      pointsDeducted += 3;
      issues.push(
        this.createIssue(
          'Email typed as string',
          file,
          lineNumber,
          trimmed,
          'Use a specific Email type or alias to clarify intent and allow potential validation guarantees.',
        ),
      );
    }

    // Check for URLs
    if (/\b(\w*Url|url)\s*:\s*string\b/.test(line)) {
      counts.urls++;
      pointsDeducted += 3;
      issues.push(
        this.createIssue(
          'URL typed as string',
          file,
          lineNumber,
          trimmed,
          'Use a URL type (like the URL class or a branded type) instead of a raw string.',
        ),
      );
    }

    // Check for UUIDs
    if (/\b(\w*Uuid|uuid)\s*:\s*string\b/.test(line)) {
      counts.uuids++;
      pointsDeducted += 3;
      issues.push(
        this.createIssue(
          'UUID typed as string',
          file,
          lineNumber,
          trimmed,
          'Use a specific UUID type to ensure only valid UUIDs are assigned.',
        ),
      );
    }

    // Check for Passwords
    if (/\b(\w*Password|password)\s*:\s*string\b/.test(line)) {
      counts.passwords++;
      pointsDeducted += 3;
      issues.push(
        this.createIssue(
          'Password typed as string',
          file,
          lineNumber,
          trimmed,
          'Consider handling passwords with specialized types or classes that handle hashing or masking automatically.',
        ),
      );
    }

    return pointsDeducted;
  }

  private isInsideString(line: string): boolean {
    return line.includes("'") || line.includes('"') || line.includes('`');
  }

  private createIssue(
    messageSuffix: string,
    file: string,
    line: number,
    snippet: string,
    recommendation: string,
  ): AuditIssue {
    return {
      severity: 'medium',
      message: `Potential Primitive Obsession: ${messageSuffix}`,
      filePath: file,
      line,
      snippet: snippet.substring(0, 100),
      recommendation,
    };
  }

  private generateSummary(totalIssues: number, counts: ObsessionPatterns): string {
    if (totalIssues === 0) return 'No primitive obsession patterns found.';

    const parts: Array<string> = [];
    if (counts.ids > 0) parts.push(`${counts.ids} ID(s)`);
    if (counts.emails > 0) parts.push(`${counts.emails} Email(s)`);
    if (counts.urls > 0) parts.push(`${counts.urls} URL(s)`);
    if (counts.uuids > 0) parts.push(`${counts.uuids} UUID(s)`);
    if (counts.passwords > 0) parts.push(`${counts.passwords} Password(s)`);

    return `Found ${totalIssues} potential primitive obsession issue(s): ${parts.join(', ')}`;
  }
}
