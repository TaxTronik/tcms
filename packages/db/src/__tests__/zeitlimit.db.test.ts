// =============================================================================
// Zeitlimits in `mitTenant` (DB_TESTS=1, Befund 33): `lock_timeout` und
// `statement_timeout` gelten transaktionslokal; eine wartende oder zu lange
// Anweisung bricht die Datenbank ab (55P03 bzw. 57014), statt die
// Poolverbindung bis zum Ende des Sperrinhabers zu belegen. Erkannt werden die
// Abbrüche nur am Code (`zeitlimitFehlercode`). Ebenso das vergebliche Warten
// auf eine Verbindung und das abgelaufene Transaktionslimit von Prisma (P2028).
// =============================================================================

import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eingabeFehlercode, zeitlimitFehlercode } from '../fehler';
import {
  erzeugeClient,
  mitTenant,
  sperrSchluessel,
  TenantFehler,
  ZeitlimitFehler,
  type Tx,
} from '../tenant';

const AKTIV = process.env['DB_TESTS'] === '1';

const einstellungen = (tx: Tx) =>
  tx.$queryRaw<{ sperre: string; anweisung: string }[]>`
    SELECT pg_catalog.current_setting('lock_timeout') AS sperre,
           pg_catalog.current_setting('statement_timeout') AS anweisung`.then((z) => z[0]);

const fehlerVon = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  );

describe.skipIf(!AKTIV)('mitTenant: Zeitlimits der Datenbank', () => {
  let zweite: PrismaClient;
  beforeAll(() => {
    zweite = erzeugeClient(process.env['DATABASE_URL']);
  });
  afterAll(async () => {
    await zweite?.$disconnect();
  });

  it('setzt lock_timeout und statement_timeout transaktionslokal (Standard und abgeleitet)', async () => {
    expect(await mitTenant(randomUUID(), einstellungen)).toEqual({
      sperre: '5s',
      anweisung: '15s',
    });
    expect(await mitTenant(randomUUID(), einstellungen, { timeoutMs: 60_000 })).toEqual({
      sperre: '5s',
      anweisung: '30s',
    });
    // Obergrenze je Anweisung, auch bei längeren Transaktionen.
    expect(await mitTenant(randomUUID(), einstellungen, { timeoutMs: 600_000 })).toEqual({
      sperre: '5s',
      anweisung: '30s',
    });
    expect(await mitTenant(randomUUID(), einstellungen, { timeoutMs: 4_000 })).toEqual({
      sperre: '2s',
      anweisung: '2s',
    });
    expect(
      await mitTenant(randomUUID(), einstellungen, {
        sperrWartezeitMs: 250,
        anweisungsdauerMs: 1_500,
      }),
    ).toEqual({ sperre: '250ms', anweisung: '1500ms' });
  });

  it('ungültige Zeitlimits werden vor jedem Datenbankzugriff abgewiesen', async () => {
    for (const opts of [
      { timeoutMs: 0 },
      { sperrWartezeitMs: -1 },
      { anweisungsdauerMs: 1.5 },
      { anweisungsdauerMs: Number.NaN },
      { anweisungsdauerMs: 30_001, timeoutMs: 600_000 },
      { maxWaitMs: 0 },
    ]) {
      const e = await fehlerVon(mitTenant(randomUUID(), einstellungen, opts));
      expect(e, JSON.stringify(opts)).toBeInstanceOf(TenantFehler);
    }
  });

  it('eine zu lange Anweisung bricht ab: 57014, erkannt als Zeitlimit', async () => {
    const beginn = Date.now();
    const e = await fehlerVon(
      mitTenant(randomUUID(), (tx) => tx.$queryRaw`SELECT pg_catalog.pg_sleep(5)`, {
        anweisungsdauerMs: 200,
      }),
    );
    expect(Date.now() - beginn).toBeLessThan(4_000);
    expect(zeitlimitFehlercode(e)).toBe('57014');
    expect(eingabeFehlercode(e)).toBeNull();
  });

  it('Warten auf eine Sperre bricht ab: 55P03, die wartende Verbindung wird frei', async () => {
    const tenant = randomUUID();
    const schluessel = sperrSchluessel('zeitlimit-test', tenant);
    let loslassen!: () => void;
    const schranke = new Promise<void>((r) => (loslassen = r));
    let gehalten!: () => void;
    const haelt = new Promise<void>((r) => (gehalten = r));
    const halter = mitTenant(
      tenant,
      async (tx) => {
        await tx.$executeRaw`SELECT pg_catalog.pg_advisory_xact_lock(${schluessel}::bigint)`;
        gehalten();
        await schranke;
      },
      { client: zweite, timeoutMs: 30_000 },
    );
    try {
      await haelt;
      const beginn = Date.now();
      const e = await fehlerVon(
        mitTenant(
          tenant,
          (tx) => tx.$executeRaw`SELECT pg_catalog.pg_advisory_xact_lock(${schluessel}::bigint)`,
          { sperrWartezeitMs: 200 },
        ),
      );
      expect(Date.now() - beginn).toBeLessThan(4_000);
      expect(zeitlimitFehlercode(e)).toBe('55P03');
    } finally {
      loslassen();
      await halter;
    }
    // Gegenprobe: Ist die Sperre frei, gelingt dieselbe Abfrage mit demselben Limit.
    await mitTenant(
      tenant,
      (tx) => tx.$executeRaw`SELECT pg_catalog.pg_advisory_xact_lock(${schluessel}::bigint)`,
      { sperrWartezeitMs: 200 },
    );
  });

  it('keine Verbindung frei: POOL_WARTEZEIT, der Callback läuft nie', async () => {
    const eine = erzeugeClient(process.env['DATABASE_URL'], { max: 1 });
    let loslassen!: () => void;
    const schranke = new Promise<void>((r) => (loslassen = r));
    let gehalten!: () => void;
    const haelt = new Promise<void>((r) => (gehalten = r));
    const halter = mitTenant(
      randomUUID(),
      async () => {
        gehalten();
        await schranke;
      },
      { client: eine },
    );
    try {
      await haelt;
      let gelaufen = false;
      const e = await fehlerVon(
        mitTenant(
          randomUUID(),
          async () => {
            gelaufen = true;
          },
          { client: eine, maxWaitMs: 150 },
        ),
      );
      expect(zeitlimitFehlercode(e)).toBe('POOL_WARTEZEIT');
      expect(gelaufen).toBe(false);
    } finally {
      loslassen();
      await halter;
    }
    // Gegenprobe: Mit freier Verbindung gelingt derselbe Aufruf.
    await mitTenant(randomUUID(), einstellungen, { client: eine, maxWaitMs: 5_000 });
    await eine.$disconnect();
  });

  it('Transaktionslimit abgelaufen: TRANSAKTION_ABGELAUFEN, nichts gespeichert', async () => {
    const tenant = randomUUID();
    const id = randomUUID();
    const anlegen = (tx: Tx) =>
      tx.mandant.create({ data: { id, name: 'Mandant A', rechtsform: 'KapG' } });
    const e = await fehlerVon(
      mitTenant(
        tenant,
        async (tx) => {
          await anlegen(tx);
          await new Promise((r) => setTimeout(r, 400));
        },
        { timeoutMs: 200 },
      ),
    );
    expect(zeitlimitFehlercode(e)).toBe('TRANSAKTION_ABGELAUFEN');
    expect(await mitTenant(tenant, (tx) => tx.mandant.count())).toBe(0);
  });

  describe('das Ende trifft eine Operation aus mehreren Abfragen', () => {
    /** Hält die Zeile eines neuen Mandanten; `fn` bekommt ihre ID und `los`. */
    async function mitGesperrterZeile<T>(
      fn: (tenant: string, id: string, los: () => void) => Promise<T>,
    ): Promise<T> {
      const [tenant, id] = [randomUUID(), randomUUID()];
      await mitTenant(tenant, (tx) =>
        tx.mandant.create({ data: { id, name: 'Mandant A', rechtsform: 'KapG' } }),
      );
      let los!: () => void;
      const schranke = new Promise<void>((r) => (los = r));
      let gehalten!: () => void;
      const haelt = new Promise<void>((r) => (gehalten = r));
      const halter = mitTenant(
        tenant,
        async (tx) => {
          await tx.$queryRaw`SELECT 1 FROM "Mandant" WHERE id = ${id} FOR UPDATE`;
          gehalten();
          await schranke;
        },
        { client: zweite },
      );
      try {
        await haelt;
        return await fn(tenant, id, los);
      } finally {
        los();
        await halter;
        await mitTenant(tenant, (tx) => tx.mandant.deleteMany());
      }
    }
    /** Ändert und lädt dann nach: Die erste Abfrage wartet auf die Zeile, weitere folgen. */
    const aendere = (tx: Tx, tenantId: string, id: string) =>
      tx.mandant.update({
        where: { tenantId_id: { tenantId, id } },
        data: { name: 'Mandant B' },
        include: { kontakte: true, programme: true },
      });
    const lange = { anweisungsdauerMs: 5_000, sperrWartezeitMs: 5_000 };

    it.each<[string, (...a: Parameters<typeof aendere>) => Promise<unknown>]>([
      ['include', aendere],
      ['Promise.all', (tx, ...a) => Promise.all([aendere(tx, ...a), tx.mandant.findMany()])],
    ])('Transaktionslimit während %s: TRANSAKTION_ABGELAUFEN', async (_form, fn) => {
      await mitGesperrterZeile(async (tenant, id, los) => {
        const lauf = fehlerVon(
          mitTenant(tenant, (tx) => fn(tx, tenant, id), { timeoutMs: 200, ...lange }),
        );
        await new Promise((r) => setTimeout(r, 400));
        los();
        const e = await lauf;
        expect(e).toBeInstanceOf(ZeitlimitFehler);
        expect(zeitlimitFehlercode(e)).toBe('TRANSAKTION_ABGELAUFEN');
      });
    });

    it('Abmelden des Clients vor dem Limit ist kein Zeitlimit', async () => {
      const eigener = erzeugeClient(process.env['DATABASE_URL'], { max: 1 });
      await mitGesperrterZeile(async (tenant, id, los) => {
        const lauf = fehlerVon(
          mitTenant(tenant, (tx) => aendere(tx, tenant, id), { client: eigener, ...lange }),
        );
        await new Promise((r) => setTimeout(r, 200));
        const abgemeldet = eigener.$disconnect();
        await new Promise((r) => setTimeout(r, 50));
        los();
        const e = await lauf;
        await abgemeldet;
        expect(e).toBeInstanceOf(TenantFehler);
        expect(zeitlimitFehlercode(e)).toBeNull();
      });
    });

    it('das Warten auf eine Verbindung zählt nicht zum Limit', async () => {
      const eigener = erzeugeClient(process.env['DATABASE_URL'], { max: 1 });
      const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
      await mitGesperrterZeile(async (tenant, id, los) => {
        let belegt!: () => void;
        const haelt = new Promise<void>((r) => (belegt = r));
        const halter = mitTenant(randomUUID(), () => (belegt(), pause(600)), { client: eigener });
        await haelt;
        let begonnen!: () => void;
        const beginn = new Promise<void>((r) => (begonnen = r));
        const lauf = fehlerVon(
          mitTenant(tenant, (tx) => (begonnen(), aendere(tx, tenant, id)), {
            client: eigener,
            timeoutMs: 1_000,
            ...lange,
          }),
        );
        await halter;
        await beginn;
        await pause(600); // samt Warten mehr als das Limit, ohne deutlich weniger
        const abgemeldet = eigener.$disconnect();
        await pause(50);
        los();
        const e = await lauf;
        await abgemeldet;
        expect(e).toBeInstanceOf(TenantFehler);
        expect(zeitlimitFehlercode(e)).toBeNull();
      });
    });
  });

  it('`tx` nach dem Ende der Transaktion ist ein Programmierfehler, kein Zeitlimit', async () => {
    let alt!: Tx;
    await mitTenant(randomUUID(), async (tx) => {
      alt = tx;
    });
    const e = await fehlerVon(mitTenant(randomUUID(), () => einstellungen(alt)));
    expect(e).toMatchObject({ code: 'P2028' });
    expect(zeitlimitFehlercode(e)).toBeNull();
  });
});
