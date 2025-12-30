import fs from 'node:fs/promises';
import path from 'node:path';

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
  ) {}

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
      return caughtError.stdout || caughtError.message || '';
    }
  }
}
