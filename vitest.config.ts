import { defineConfig } from 'vitest/config';

// eslint-disable-next-line import/no-default-export
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.{test,spec}.ts'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'lcov'],
      reportsDirectory: './coverage',
      // Coverage floor: `npm run test` (and therefore CI) fails when coverage drops below it.
      // Set just below the measured values; raise it as coverage improves.
      thresholds: {
        statements: 81,
        branches: 72,
        functions: 85,
        lines: 82,
      },
    },
  },
});
