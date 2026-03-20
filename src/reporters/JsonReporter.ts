import { type AuditResult } from '../types';

export const jsonReporter = {
  generateJson(result: AuditResult): string {
    return JSON.stringify(result, null, 2);
  },
};
