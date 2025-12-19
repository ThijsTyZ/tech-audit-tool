import { type AiService } from '../services/AiService';

export { type AiService };

export type Severity = 'info' | 'low' | 'medium' | 'high' | 'critical';

export interface AuditIssue {
  severity: Severity;
  message: string;
  filePath?: string;
  line?: number;
  snippet?: string;
  details?: string;
  recommendation?: string;
}

export interface AspectResult {
  aspectId: string;
  aspectName: string;
  score: number; // 0-100
  summary: string;
  details: string;
  issues: Array<AuditIssue>;
}

export interface AuditResult {
  projectName: string;
  timestamp: string;
  aspects: Array<AspectResult>;
  overallScore: number;
}

export interface AuditContext {
  projectRoot: string;
  monorepoRoot?: string | undefined; // Root directory of the monorepo (if applicable)
  files: Array<string>; // List of all files in the project (respecting gitignore)
  workspacePaths?: Array<string> | undefined; // Relative paths to sub-projects in a monorepo
  aiService?: AiService | undefined;
  // Helper methods can be added here
  readFile: (path: string) => Promise<string>;
  fileExists: (path: string) => Promise<boolean>;
  execCommand: (command: string) => Promise<string>;
}

export interface AuditAspect {
  id: string;
  name: string;
  run: (context: AuditContext) => Promise<AspectResult>;
}
