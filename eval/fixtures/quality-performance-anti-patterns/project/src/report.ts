import { readFileSync } from 'node:fs';

import { type Settings, userRepository } from './store';

export function cloneSettings(settings: Settings): Settings {
  return JSON.parse(JSON.stringify(settings)) as Settings;
}

export function countMatches(words: ReadonlyArray<string>, inputs: ReadonlyArray<string>): number {
  let count = 0;
  for (const word of words) {
    const pattern = new RegExp(word, 'i');
    count += inputs.filter((input) => pattern.test(input)).length;
  }
  return count;
}

export function joinLines(lines: ReadonlyArray<string>): string {
  let output = '';
  for (const line of lines) {
    output += `${line}\n`;
  }
  return output;
}

export function loadTemplate(templatePath: string): string {
  return readFileSync(templatePath, 'utf8');
}

export async function listUsers(): Promise<ReadonlyArray<unknown>> {
  return userRepository.findAll();
}
