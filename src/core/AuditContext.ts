import { exec, execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { type AiService } from '../services/AiService';
import { type AuditConfig, type AuditContext } from '../types';

export class FileSystemAuditContext implements AuditContext {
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

  public async getChangedFiles(): Promise<ReadonlyArray<string>> {
    if (!this.isPrMode || !this.prBase) {
      return [];
    }

    try {
      const output = await this.execGitCommand(['diff', '--name-only', this.prBase, this.prHead]);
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

    try {
      const gitArguments = ['diff', this.prBase, this.prHead];
      if (filePath) {
        gitArguments.push('--', filePath);
      }
      return await this.execGitCommand(gitArguments);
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

  public async execCommandWithArgs(
    command: string,
    commandArguments: ReadonlyArray<string>,
  ): Promise<string> {
    const execFileAsync = promisify(execFile);

    try {
      const { stdout } = await execFileAsync(command, commandArguments, { cwd: this.projectRoot });
      return stdout;
    } catch (error: unknown) {
      const caughtError = error as { stdout?: string; message?: string };
      return caughtError.stdout ?? caughtError.message ?? '';
    }
  }

  private async execGitCommand(gitArguments: Array<string>): Promise<string> {
    const execFileAsync = promisify(execFile);

    try {
      const { stdout } = await execFileAsync('git', gitArguments, { cwd: this.projectRoot });
      return stdout;
    } catch (error: unknown) {
      const caughtError = error as { stdout?: string; message?: string };
      return caughtError.stdout ?? caughtError.message ?? '';
    }
  }
}
