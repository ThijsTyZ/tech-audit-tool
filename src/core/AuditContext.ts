import fs from 'node:fs/promises';
import path from 'node:path';

import { type AiService } from '../services/AiService';
import { type AuditConfig, type AuditContext } from '../types';

export class FileSystemAuditContext implements AuditContext {
  private static readonly gitRefPattern = /^[a-zA-Z0-9._\-/~^@{}:]+$/;

  public constructor(
    public projectRoot: string,
    public files: Array<string>,
    public workspacePaths?: Array<string>,
    public aiService?: AiService,
    public monorepoRoot?: string,
    public config: AuditConfig = {},
    public prBase?: string,
    public prHead = 'HEAD',
  ) {}

  public get isPrMode(): boolean {
    return Boolean(this.prBase);
  }

  private static isValidGitRef(gitRef: string): boolean {
    return FileSystemAuditContext.gitRefPattern.test(gitRef);
  }

  private static isValidFilePath(filePath: string): boolean {
    return !/["\n\r\0`$\\]/.test(filePath);
  }

  public async getChangedFiles(): Promise<ReadonlyArray<string>> {
    if (!this.isPrMode || !this.prBase) {
      return [];
    }

    if (
      !FileSystemAuditContext.isValidGitRef(this.prBase) ||
      !FileSystemAuditContext.isValidGitRef(this.prHead)
    ) {
      console.error(`Invalid git ref format: prBase="${this.prBase}", prHead="${this.prHead}"`);
      return [];
    }

    try {
      const output = await this.execCommand(`git diff --name-only ${this.prBase} ${this.prHead}`);
      return (
        output
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0)
          // Make paths absolute relative to monorepo root or project root
          // Note: git diff outputs paths relative to the git root.
          .map((file) => path.resolve(this.monorepoRoot ?? this.projectRoot, file))
          // Filter to only include files that are actually in this project's scope
          .filter((file) => file.startsWith(this.projectRoot) || this.files.includes(file))
      );
    } catch (error) {
      console.error('Failed to get changed files from git:', error);
      return [];
    }
  }

  public async getDiff(filePath?: string): Promise<string> {
    if (!this.isPrMode || !this.prBase) {
      return '';
    }

    if (
      !FileSystemAuditContext.isValidGitRef(this.prBase) ||
      !FileSystemAuditContext.isValidGitRef(this.prHead)
    ) {
      console.error(`Invalid git ref format: prBase="${this.prBase}", prHead="${this.prHead}"`);
      return '';
    }

    try {
      // If filePath is provided, we need to make it relative to the git root if we are running the command from project root
      // Or we can just run `git diff` from the git root. Since execCommand runs from projectRoot by default, let's use the absolute path.
      let command = `git diff ${this.prBase} ${this.prHead}`;
      if (filePath) {
        if (!FileSystemAuditContext.isValidFilePath(filePath)) {
          console.error(`Invalid file path for git diff: "${filePath}"`);
          return '';
        }
        command += ` -- "${filePath}"`;
      }
      return await this.execCommand(command);
    } catch (error) {
      console.error('Failed to get diff from git:', error);
      return '';
    }
  }

  public async readFile(filePath: string): Promise<string> {
    const fullPath = path.resolve(this.projectRoot, filePath);
    return fs.readFile(fullPath, 'utf8');
  }

  public async fileExists(filePath: string): Promise<boolean> {
    const fullPath = path.resolve(this.projectRoot, filePath);
    try {
      await fs.access(fullPath);
      return true;
    } catch {
      return false;
    }
  }

  public async execCommand(command: string): Promise<string> {
    const { exec } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execAsync = promisify(exec);

    try {
      const { stdout } = await execAsync(command, { cwd: this.projectRoot });
      return stdout;
    } catch (error: unknown) {
      // If the command fails (e.g. tsc finds errors), it throws.
      // We still want the output (stdout) if available, or the error message.
      const caughtError = error as { stdout?: string; message?: string };
      return caughtError.stdout ?? caughtError.message ?? '';
    }
  }
}
