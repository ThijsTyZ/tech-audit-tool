export interface AiService {
  generate: (prompt: string, systemPrompt?: string) => Promise<string>;
  setModel: (model: string) => void;
  getAvailableModels: () => Promise<ReadonlyArray<string>>;
}
