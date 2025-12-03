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
  issues: AuditIssue[];
}

export interface AuditResult {
  projectName: string;
  timestamp: string;
  aspects: AspectResult[];
  overallScore: number;
}

import { AIService } from '../services/AIService';

export interface AuditContext {
  projectRoot: string;
  files: string[]; // List of all files in the project (respecting gitignore)
  aiService?: AIService | undefined;
  // Helper methods can be added here
  readFile(path: string): Promise<string>;
  fileExists(path: string): Promise<boolean>;
  execCommand(command: string): Promise<string>;
}

export interface AuditAspect {
  id: string;
  name: string;
  run(context: AuditContext): Promise<AspectResult>;
}
