import { defineConfig } from 'vitest/config';

// Performance tests (`*.perf.ts`): slow, so not part of `npm run test` or CI.
// eslint-disable-next-line import/no-default-export
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.perf.ts'],
    testTimeout: 1_800_000,
    hookTimeout: 600_000,
  },
});
