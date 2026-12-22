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
    // DB-Tests führen ganze Abläufe aus; unter Last (alle Suiten gleichzeitig)
    // reichen die 5 s der Vorgabe nicht.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
