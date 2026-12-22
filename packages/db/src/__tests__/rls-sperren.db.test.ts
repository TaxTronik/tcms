// =============================================================================
// Migration 20261221050000 (Policy tcms_tenant je Tabelle neu) neben laufenden
// Transaktionen (DB_TESTS=1, dazu DATABASE_SUPERUSER_URL für eine eigene
// Datenbank): Beim Rollout läuft der bisherige Dienst weiter. Eine Transaktion,
// die eine schon gesperrte Tabelle noch braucht, darf weder sich noch die
// Migration verklemmen (40P01: tcms-migrate bräche ab, das Update auch).
//
// Die Migration liest ihre Tabellen aus dem Katalog; drei Tabellen mit der
// früheren Policy genügen.
// =============================================================================

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const SUPER_URL = process.env['DATABASE_SUPERUSER_URL'];
const AKTIV = process.env['DB_TESTS'] === '1' && SUPER_URL !== undefined;
const MIGRATION = new URL(
  '../../prisma/migrations/20261221050000_rls_tenant_je_abfrage/migration.sql',
  import.meta.url,
);
const NAME = `tcms_sperren_${randomBytes(5).toString('hex')}`;

async function verbinde(datenbank?: string): Promise<pg.Client> {
  const url = new URL(SUPER_URL!);
  if (datenbank) url.pathname = `/${datenbank}`;
  const c = new pg.Client({ connectionString: url.toString() });
  await c.connect();
  return c;
}

describe.skipIf(!AKTIV)('Umstellung der Tenant-Policies neben dem laufenden Dienst', () => {
  beforeAll(async () => {
    const verwaltung = await verbinde();
    await verwaltung.query(`CREATE DATABASE "${NAME}"`);
    await verwaltung.end();
    const c = await verbinde(NAME);
    await c.query(`
      CREATE FUNCTION tcms_aktueller_tenant() RETURNS uuid LANGUAGE sql STABLE
        AS $$ SELECT NULL::uuid $$;
      CREATE TABLE "AuditEvent" (tenant_id uuid);
      CREATE TABLE "Ereignis" (tenant_id uuid);
      CREATE TABLE "TcmsProgramm" (tenant_id uuid);
      CREATE POLICY tcms_tenant ON "AuditEvent" USING (tenant_id = tcms_aktueller_tenant());
      CREATE POLICY tcms_tenant ON "Ereignis" USING (tenant_id = tcms_aktueller_tenant());
      CREATE POLICY tcms_tenant ON "TcmsProgramm" USING (tenant_id = tcms_aktueller_tenant());`);
    await c.end();
  });

  afterAll(async () => {
    const verwaltung = await verbinde();
    await verwaltung.query(`DROP DATABASE IF EXISTS "${NAME}" WITH (FORCE)`);
    await verwaltung.end();
  });

  it('verklemmt sich nicht mit einer Transaktion, die weitere Tabellen braucht', async () => {
    const [dienst, laeufer, beobachter] = await Promise.all([
      verbinde(NAME),
      verbinde(NAME),
      verbinde(NAME),
    ]);
    try {
      const { rows } = await laeufer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      const wartet = async () => {
        const r = await beobachter.query<{ wartet: boolean }>(
          `SELECT wait_event_type IS NOT DISTINCT FROM 'Lock' AS wartet
             FROM pg_stat_activity WHERE pid = $1`,
          [rows[0]!.pid],
        );
        return r.rows[0]!.wartet;
      };

      await dienst.query('BEGIN');
      await dienst.query('SELECT count(*) FROM "Ereignis"');
      const migration = laeufer
        .query(`BEGIN; ${readFileSync(MIGRATION, 'utf8')}; COMMIT`)
        .then(() => 'angewandt', String);
      while (!(await wartet())) await new Promise((r) => setTimeout(r, 10));
      // Die Migration wartet auf "Ereignis" und hält "AuditEvent" (Reihenfolge der Namen).
      const lesen = await dienst
        .query('SELECT count(*) FROM "AuditEvent"')
        .then(() => 'ok', String);
      await dienst.query('ROLLBACK');

      expect({ migration: await migration, lesen }).toEqual({
        migration: 'angewandt',
        lesen: 'ok',
      });
      const policies = await beobachter.query<{ ausdruck: string }>(
        `SELECT DISTINCT pg_get_expr(polqual, polrelid) || ' / ' ||
                pg_get_expr(polwithcheck, polrelid) AS ausdruck FROM pg_policy`,
      );
      const neu = '(tenant_id = ( SELECT tcms_aktueller_tenant() AS tcms_aktueller_tenant))';
      expect(policies.rows).toEqual([{ ausdruck: `${neu} / ${neu}` }]);
    } finally {
      await Promise.all([dienst.end(), laeufer.end(), beobachter.end()]);
    }
  });
});
