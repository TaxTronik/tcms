import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      // `server-only` wirft außerhalb des React-Server-Kontexts; in Tests leer.
      'server-only': fileURLToPath(new URL('./src/test/server-only.ts', import.meta.url)),
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
    // DB-Tests, siehe packages/service/vitest.config.ts.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Demotag wie im Seed der CI: Der feste Demobestand passt zu diesem „Heute", nicht zum
    // Datum des Laufs (seine Termine und Fristen liefen sonst irgendwann ab).
    env: { TCMS_DEMO_TODAY: process.env['TCMS_DEMO_TODAY'] ?? '2026-10-16' },
  },
});
