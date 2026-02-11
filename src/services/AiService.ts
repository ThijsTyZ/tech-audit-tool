export interface AiService {
  generate: (prompt: string, systemPrompt?: string) => Promise<string>;
}
