import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { toolVersion } from './version';

describe('toolVersion', () => {
  it('matches the version in package.json, so release-please bumps stay in sync', () => {
    const packageJson = JSON.parse(
      readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'),
    ) as { readonly version: string };

    expect(toolVersion).toBe(packageJson.version);
  });

  it('matches the release-please manifest', () => {
    const manifest = JSON.parse(
      readFileSync(path.join(__dirname, '..', '.release-please-manifest.json'), 'utf8'),
    ) as Readonly<Record<string, string>>;

    expect(manifest['.']).toBe(toolVersion);
  });
});
