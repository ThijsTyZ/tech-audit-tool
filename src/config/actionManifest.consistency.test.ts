import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface ManifestEntry {
  readonly description?: string;
}

interface ActionManifest {
  readonly inputs?: Record<string, ManifestEntry>;
  readonly outputs?: Record<string, ManifestEntry>;
}

// eslint-disable-next-line no-template-curly-in-string -- GitHub Actions expression, not a JS template
const expressionStart = '${{';

function namesWithExpressions(
  kind: string,
  entries: Record<string, ManifestEntry> | undefined,
): ReadonlyArray<string> {
  return Object.entries(entries ?? {})
    .filter(([, entry]) => (entry.description ?? '').includes(expressionStart))
    .map(([name]) => `${kind} ${name}`);
}

/**
 * Guards action.yml against mistakes the GitHub runner only reports when the action loads,
 * which fails every workflow that uses it.
 */
describe('action.yml', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', '..', 'action.yml'), 'utf8');
  const manifest = parse(source) as ActionManifest;

  it('has no expressions in input or output descriptions', () => {
    expect([
      ...namesWithExpressions('input', manifest.inputs),
      ...namesWithExpressions('output', manifest.outputs),
    ]).toEqual([]);
  });

  it('does not check out the tool a second time, so the pinned ref is what runs', () => {
    expect(source).not.toContain('actions/checkout');
    expect(source).toContain('github.action_path');
  });
});
