const defaultSystemPrompt = 'You are a helpful assistant.';

/**
 * The system prompt with the run's shared context in front, for providers that cache prompt
 * prefixes automatically (OpenAI, Azure OpenAI, xAI, Gemini): the shared part must come first
 * for a later call to reuse it.
 */
export function composeSystemPrompt(
  systemPrompt: string | undefined,
  sharedContext: string | undefined,
): string {
  const base = systemPrompt ?? defaultSystemPrompt;
  return sharedContext === undefined ? base : `${sharedContext}\n\n${base}`;
}
