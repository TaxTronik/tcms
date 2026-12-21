// =============================================================================
// Prisma-Schema und Migrationen beschreiben dieselbe Datenbank. Migrationen
// entstehen von Hand; ohne diesen Abgleich schlägt Prisma bei der nächsten
// Schemaänderung vor, Spalten zu löschen, die nur in einer Migration stehen.
// Derselbe Abgleich wie `pnpm db:diff`. Nur mit DB_TESTS=1.
// =============================================================================

import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const AKTIV = process.env['DB_TESTS'] === '1';
const DB_PAKET = fileURLToPath(new URL('../..', import.meta.url));

describe.skipIf(!AKTIV)('Prisma-Schema und migrierte Datenbank', () => {
  it('stimmen überein', { timeout: 60_000 }, () => {
    const prisma = dirname(createRequire(import.meta.url).resolve('prisma/package.json'));
    const r = spawnSync(
      process.execPath,
      [
        join(prisma, 'build', 'index.js'),
        ...['migrate', 'diff', '--script', '--exit-code', '--from-config-datasource'],
        ...['--to-schema', 'prisma/schema.prisma'],
      ],
      {
        cwd: DB_PAKET,
        encoding: 'utf8',
        env: { ...process.env, CHECKPOINT_DISABLE: '1' }, // keine Versionsabfrage im Netz
      },
    );
    // Exit 2: Unterschiede; stdout nennt dann das SQL, das Prisma vorschlüge.
    expect(r.stdout + r.stderr).toContain('This is an empty migration');
    expect(r.status).toBe(0);
  });
});
