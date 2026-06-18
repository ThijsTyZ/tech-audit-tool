export type AiEffort = 'low' | 'medium' | 'high';

export const aiEffortLevels: ReadonlyArray<AiEffort> = ['low', 'medium', 'high'];

export interface AiService {
  generate: (prompt: string, systemPrompt?: string) => Promise<string>;
  setModel: (model: string) => void;
  setEffort: (effort: AiEffort) => void;
  getAvailableModels: () => Promise<ReadonlyArray<string>>;
}
