import { afterEach, describe, expect, it, vi } from 'vitest';

import { applyConcurrencyOption } from './auditProject';

describe('applyConcurrencyOption', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the config when --concurrency is not given', () => {
    const config = { concurrency: 3 };

    expect(applyConcurrencyOption(config, {})).toBe(config);
  });

  it('overrides the config concurrency with --concurrency', () => {
    expect(applyConcurrencyOption({ concurrency: 3, ignore: [] }, { concurrency: '8' })).toEqual({
      concurrency: 8,
      ignore: [],
    });
  });

  it.each(['0', '-2', '2.5', 'many'])('warns about and ignores --concurrency %s', (value) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const config = { concurrency: 3 };

    expect(applyConcurrencyOption(config, { concurrency: value })).toBe(config);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`"${value}"`));
  });
});
