import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // Wie in packages/db: Die DB-Tests legen Programme über viele Anweisungen an und liefen auf
    // einem belasteten Rechner in die Vorgabe von 5 s.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
