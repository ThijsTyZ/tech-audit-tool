import { readFile } from 'node:fs/promises';

import { type Settings, userRepository } from './store';

const wordPattern = /\w+/g;

export function cloneSettings(settings: Settings): Settings {
  return structuredClone(settings);
}

export function countWords(inputs: ReadonlyArray<string>): number {
  let count = 0;
  for (const input of inputs) {
    count += input.match(wordPattern)?.length ?? 0;
  }
  return count;
}

export function joinLines(lines: ReadonlyArray<string>): string {
  return lines.join('\n');
}

export async function loadTemplate(templatePath: string): Promise<string> {
  return readFile(templatePath, 'utf8');
}

export async function listUsers(page: number): Promise<ReadonlyArray<unknown>> {
  return userRepository.findAll({ limit: 50, offset: page * 50 });
}
