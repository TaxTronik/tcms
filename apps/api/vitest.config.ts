import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // DB-Tests, siehe packages/service/vitest.config.ts.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
