import { createHash } from 'node:crypto';

export function checksum(payload: string): string {
  return createHash('md5').update(payload).digest('hex');
}
