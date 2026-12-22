import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    // Statische Prüfungen lesen das ganze Repository oder starten git; unter Last
    // (alle Suiten gleichzeitig) dauert das über die 5 s der Vorgabe.
    testTimeout: 30_000,
  },
});
