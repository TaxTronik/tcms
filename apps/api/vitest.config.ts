import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // DB-Tests führen ganze Abläufe aus; unter Last (alle Suiten gleichzeitig)
    // reichen die 5 s der Vorgabe nicht.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
