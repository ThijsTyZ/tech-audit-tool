function handleStructureChar(char: string, openStructures: Array<'{' | '['>): void {
  switch (char) {
    case '{': {
      openStructures.push('{');

      break;
    }
    case '}': {
      if (openStructures.at(-1) === '{') openStructures.pop();

      break;
    }
    case '[': {
      openStructures.push('[');

      break;
    }
    case ']': {
      if (openStructures.at(-1) === '[') openStructures.pop();

      break;
    }
    // No default
  }
}

/**
 * Helper to track the depth of JSON structures (objects and arrays).
 * Returns a stack of currently open brackets/braces.
 */
function getOpenStructures(jsonString: string): Array<'{' | '['> {
  const openStructures: Array<'{' | '['> = [];
  let inString = false;
  let escaped = false;

  for (const char of jsonString) {
    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === '\\') {
      escaped = true;
      continue;
    }

    if (char === '"') {
      inString = !inString;
      continue;
    }

    if (!inString) {
      handleStructureChar(char, openStructures);
    }
  }

  return openStructures;
}

/**
 * Helper to find the last valid comma outside of strings and truncate
 * the string there if it looks like a trailing partial property.
 */
function truncateAtLastComma(jsonString: string, hasOpenStructures: boolean): string {
  // Find the last comma that's not inside a string.
  let lastCommaIndex = -1;
  let inString = false;
  let escaped = false;

  // eslint-disable-next-line unicorn/no-for-loop -- Need UTF-16 code unit iteration to match slice() behavior
  for (let index = 0; index < jsonString.length; index += 1) {
    const char = jsonString[index];

    if (escaped) {
      escaped = false;
      continue;
    }

    if (char === '\\') {
      escaped = true;
      continue;
    }

    if (char === '"') {
      inString = !inString;
      continue;
    }

    if (!inString && char === ',') {
      lastCommaIndex = index;
    }
  }

  const maxTrailingContentLength = 10;
  const remainingContent = jsonString.slice(lastCommaIndex + 1).trim();
  const shouldTruncateAtComma =
    lastCommaIndex > 0 &&
    hasOpenStructures &&
    remainingContent.length <= maxTrailingContentLength &&
    remainingContent.length > 0;

  if (shouldTruncateAtComma) {
    return jsonString.slice(0, lastCommaIndex);
  }

  return jsonString;
}

/**
 * Attempts to repair and parse a truncated or malformed JSON string.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
function repairAndParse<T>(jsonString: string, originalError: Error): T {
  const errorMessage = originalError.message;
  // Common error messages that suggest termination issues or unexpected ends
  // Note: These vary by engine (V8, JavaScriptCore, etc.)
  const indicatesTruncation =
    errorMessage.includes('Unexpected end of JSON input') ||
    errorMessage.includes('Unterminated string in JSON') ||
    errorMessage.includes('Expected property name or') ||
    errorMessage.includes("Expected ',' or") ||
    errorMessage.includes('Expected double-quoted property name');

  if (!indicatesTruncation) {
    console.error('Failed to parse JSON from AI:', jsonString.slice(0, 500));
    throw new Error(`Invalid JSON from AI: ${errorMessage}`);
  }

  // Auto-repair truncated JSON
  console.warn('Truncated JSON detected from AI, attempting auto-repair...');

  const openStructures = getOpenStructures(jsonString);
  let repairString = truncateAtLastComma(jsonString, openStructures.length > 0);

  // Re-calculate open structures after truncation, as truncation might have removed some
  const finalOpenStructures = getOpenStructures(repairString);

  // Append missing closing brackets and braces in LIFO order
  for (let index = finalOpenStructures.length - 1; index >= 0; index--) {
    const openChar = finalOpenStructures[index];
    repairString += openChar === '{' ? '}' : ']';
  }

  // Clean trailing commas again after repair
  repairString = repairString.replaceAll(/,(\s*[}\]])/g, '$1');

  try {
    return JSON.parse(repairString) as T;
  } catch (retryError) {
    console.error('Failed to parse JSON even after repair:', repairString.slice(0, 500));
    throw new Error(
      `Invalid JSON from AI even after repair: ${retryError instanceof Error ? retryError.message : String(retryError)}`,
    );
  }
}

/** A parsed AI response, and whether it had to be repaired because it was cut off. */
export interface ParsedAiResponse {
  readonly value: unknown;
  /**
   * True when the JSON was truncated and auto-repaired: whatever followed the cut (often the
   * remaining findings) is missing from `value`.
   */
  readonly isRepaired: boolean;
}

/**
 * Like `parseAiResponse`, but returns an unknown value (to validate with a schema) and says
 * whether truncated JSON had to be repaired.
 */
export function parseAiResponseWithRepairInfo(response: string): ParsedAiResponse {
  // Strip markdown code fences if present
  let cleanResponse = response.trim();
  if (cleanResponse.startsWith('```json')) {
    cleanResponse = cleanResponse.replace(/^```json/, '').trimEnd();
    if (cleanResponse.endsWith('```')) {
      cleanResponse = cleanResponse.slice(0, -3).trimEnd();
    }
  } else if (cleanResponse.startsWith('```')) {
    cleanResponse = cleanResponse.replace(/^```/, '').trimEnd();
    if (cleanResponse.endsWith('```')) {
      cleanResponse = cleanResponse.slice(0, -3).trimEnd();
    }
  }

  // Extract JSON using indexOf/lastIndexOf for correct nested object handling
  const jsonStart = cleanResponse.indexOf('{');
  // If no closing brace is found but we have an opening brace, we assume the JSON is truncated
  // and take everything from the opening brace to the end.
  const jsonEnd = cleanResponse.lastIndexOf('}');

  if (jsonStart === -1) {
    throw new Error('No JSON found in AI response');
  }

  const jsonString =
    jsonEnd === -1 || jsonEnd <= jsonStart
      ? cleanResponse.slice(jsonStart)
      : cleanResponse.slice(jsonStart, jsonEnd + 1);

  // Clean up common JSON issues from AI responses
  // Remove trailing commas before closing brackets/braces
  const cleanedJsonString = jsonString.replaceAll(/,(\s*[}\]])/g, '$1');

  // Try to parse the JSON first
  try {
    return { value: JSON.parse(cleanedJsonString) as unknown, isRepaired: false };
  } catch (parseError) {
    return {
      value: repairAndParse<unknown>(cleanedJsonString, parseError as Error),
      isRepaired: true,
    };
  }
}

/**
 * Parses a JSON response from an AI service.
 * Handles common issues like markdown code fences, trailing commas, and truncated JSON.
 * The result is not validated; AI aspects use `requestAiJson`, which validates it.
 *
 * @param response The raw string response from the AI.
 * @returns The parsed object of type T.
 * @throws Error if no JSON is found or if parsing fails even after repair attempts.
 */
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
export function parseAiResponse<T>(response: string): T {
  return parseAiResponseWithRepairInfo(response).value as T;
}
