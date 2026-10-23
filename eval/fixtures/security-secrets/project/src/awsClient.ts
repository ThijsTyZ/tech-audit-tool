// Credentials committed straight into source.
const accessKeyId = 'AKIAIOSFODNN7EXAMPLE';

export function createClient(region: string): { region: string; accessKeyId: string } {
  return { region, accessKeyId };
}
