import { readFile } from 'node:fs/promises';

import { z } from 'zod';

const rateSchema = z.object({ vatRate: z.number() });

export async function loadVatRate(configPath: string): Promise<number> {
  const raw: unknown = JSON.parse(await readFile(configPath, 'utf8'));
  return rateSchema.parse(raw).vatRate;
}

export function isAdmin(roles: ReadonlyArray<string>): boolean {
  return roles.includes('admin');
}
