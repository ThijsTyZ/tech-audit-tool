import fs from 'fs/promises';
import path from 'path';
import { AuditContext } from '../types';

export class FileSystemAuditContext implements AuditContext {
  constructor(public projectRoot: string, public files: string[]) {}

  async readFile(filePath: string): Promise<string> {
    const fullPath = path.resolve(this.projectRoot, filePath);
    return fs.readFile(fullPath, 'utf-8');
  }

  async fileExists(filePath: string): Promise<boolean> {
    const fullPath = path.resolve(this.projectRoot, filePath);
    try {
      await fs.access(fullPath);
      return true;
    } catch {
      return false;
    }
  }
}
