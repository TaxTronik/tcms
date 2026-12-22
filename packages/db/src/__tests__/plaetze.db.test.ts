// =============================================================================
// Grenze gleichzeitiger Transaktionen (DB_TESTS=1, FP-A8-04, ADR 0001 §4): Je
// Tenant und je Teil (`teilId`, fibu: Mandant) laufen nur so viele, dass andere
// Verbindungen übrig bleiben. Wer wartet, hält keine Verbindung, kommt der Reihe
// nach dran und gibt nach `maxWaitMs` mit `POOL_WARTEZEIT` auf.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { zeitlimitFehlercode } from '../fehler';
import { erzeugeKontext, type KontextKonfiguration, type Poolgrenzen } from '../kontext';
import {
  erzeugeClient,
  mitTenant,
  TENANT_EINSTELLUNG,
  TenantFehler,
  type TenantOptionen,
  type Tx,
} from '../tenant';

const AKTIV = process.env['DB_TESTS'] === '1';

const fehlerVon = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  );
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const ping = (tx: Tx) => tx.$queryRaw`SELECT 1`;

/** Transaktionen, die ihre Verbindung bis `los()` halten. */
function halter() {
  let los!: () => void;
  const schranke = new Promise<void>((r) => (los = r));
  const begonnen: string[] = [];
  const laeufe: Promise<void>[] = [];
  return {
    laeufe,
    /** Namen der begonnenen Transaktionen, in der Reihenfolge ihres Beginns. */
    begonnen,
    starte(name: string, tenant: string, opts: TenantOptionen, mit = mitTenant) {
      const lauf = mit(
        tenant,
        async (tx) => {
          begonnen.push(name);
          await ping(tx);
          await schranke;
        },
        opts,
      );
      laeufe.push(lauf);
      return lauf;
    },
    /** Lässt alle los und wartet auf ihr Ende. */
    async ende() {
      los();
      await Promise.all(laeufe);
    },
  };
}

describe.skipIf(!AKTIV)('Grenze gleichzeitiger Transaktionen (FP-A8-04)', () => {
  /** Vier Verbindungen: höchstens zwei Transaktionen je Tenant, eine je Teil. */
  let c: PrismaClient;
  let pool: Awaited<ReturnType<PrismaPg['connect']>>['underlyingDriver'] extends () => infer P
    ? P
    : never;
  beforeEach(async () => {
    const verbinde = vi.spyOn(PrismaPg.prototype, 'connect');
    c = erzeugeClient(process.env['DATABASE_URL'], { max: 4 });
    await c.$connect();
    pool = (
      await (verbinde.mock.results[0]!.value as ReturnType<PrismaPg['connect']>)
    ).underlyingDriver();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await c.$disconnect();
  });

  /** Alle Plätze von `tenant` sind frei: Genau zwei Transaktionen laufen gleichzeitig. */
  async function pruefeAllePlaetzeFrei(tenant: string) {
    const h = halter();
    for (const name of ['1', '2', '3']) void h.starte(name, tenant, { client: c });
    await vi.waitFor(() => expect(h.begonnen).toHaveLength(2));
    await pause(50);
    expect(h.begonnen).toHaveLength(2);
    await h.ende();
    expect(h.begonnen).toHaveLength(3);
  }

  it('zwölf Aufrufe eines Tenants lassen einer anderen Kanzlei Verbindungen (Laufzeitpool)', async () => {
    const h = halter();
    const tenant = randomUUID();
    for (let i = 0; i < 12; i++) void h.starte(String(i), tenant, {});
    try {
      await vi.waitFor(() => expect(h.begonnen.length).toBeGreaterThanOrEqual(5));
      const beginn = Date.now();
      await mitTenant(randomUUID(), ping, { maxWaitMs: 1_000 });
      expect(Date.now() - beginn).toBeLessThan(1_000);
      expect(h.begonnen).toHaveLength(5); // die Hälfte der zehn Verbindungen
    } finally {
      await h.ende();
    }
    expect(h.begonnen).toHaveLength(12);
  });

  it('wartende Aufrufe halten keine Verbindung', async () => {
    const h = halter();
    const tenant = randomUUID();
    for (let i = 0; i < 6; i++) void h.starte('a', tenant, { client: c });
    try {
      await vi.waitFor(() => expect(h.begonnen).toHaveLength(2));
      await pause(50);
      expect(h.begonnen).toHaveLength(2);
      expect(pool.totalCount - pool.idleCount).toBe(2);
      expect(pool.waitingCount).toBe(0);
    } finally {
      await h.ende();
    }
    expect(h.begonnen).toHaveLength(6);
  });

  it('Wartende kommen der Reihe nach dran; wer später kommt, überholt nicht', async () => {
    const h = halter();
    const tenant = randomUUID();
    const opts = { client: c, teilId: randomUUID() }; // ein Platz
    await mitTenant(tenant, ping, opts); // die Rollenprüfung vor der ersten Nutzung ist erledigt
    for (const name of ['1', '2', '3', '4']) void h.starte(name, tenant, opts);
    await vi.waitFor(() => expect(h.begonnen).toHaveLength(1));
    // Meldet sich im Augenblick, in dem der Platz frei wird.
    void h.laeufe[0]!.then(() => h.starte('5', tenant, opts));
    await h.ende();
    await vi.waitFor(() => expect(h.begonnen).toEqual(['1', '2', '3', '4', '5']));
    await h.ende();
  });

  it('ein Mandant lässt den übrigen Mandanten desselben Tenants Plätze', async () => {
    const h = halter();
    const tenant = randomUUID();
    const [x, y] = [randomUUID(), randomUUID()];
    for (let i = 0; i < 6; i++) void h.starte('x', tenant, { client: c, teilId: x });
    try {
      await vi.waitFor(() => expect(h.begonnen).toHaveLength(1));
      // Groß geschrieben ist es derselbe Mandant.
      const e = await fehlerVon(
        mitTenant(tenant, ping, { client: c, teilId: x.toUpperCase(), maxWaitMs: 100 }),
      );
      expect(zeitlimitFehlercode(e)).toBe('POOL_WARTEZEIT');
      await mitTenant(tenant, ping, { client: c, teilId: y, maxWaitMs: 1_000 });
      // Dieselbe Mandanten-ID eines anderen Tenants ist ein anderer Mandant.
      await mitTenant(randomUUID(), ping, { client: c, teilId: x, maxWaitMs: 1_000 });
      expect(h.begonnen).toEqual(['x']);
    } finally {
      await h.ende();
    }
    expect(h.begonnen).toHaveLength(6);
    await pruefeAllePlaetzeFrei(tenant);
  });

  it('der Rückstau zweier Mandanten hält einen dritten nicht auf', async () => {
    const h = halter();
    const tenant = randomUUID();
    const [x, y, z] = [randomUUID(), randomUUID(), randomUUID()];
    for (let i = 0; i < 5; i++) {
      void h.starte('x', tenant, { client: c, teilId: x });
      void h.starte('y', tenant, { client: c, teilId: y });
    }
    // x und y belegen beide Plätze des Tenants, acht weitere warten schon länger als z.
    await vi.waitFor(() => expect(h.begonnen).toHaveLength(2));
    void h.starte('z', tenant, { client: c, teilId: z });
    await h.ende();
    expect(h.begonnen).toHaveLength(11);
    expect(h.begonnen.indexOf('z')).toBeLessThanOrEqual(3);
  });

  it('das Warten endet nach maxWaitMs mit POOL_WARTEZEIT; danach sind alle Plätze frei', async () => {
    const h = halter();
    const tenant = randomUUID();
    void h.starte('1', tenant, { client: c });
    void h.starte('2', tenant, { client: c });
    const teilId = randomUUID(); // sein Platz ist frei, der des Tenants nicht
    let gelaufen = false;
    try {
      await vi.waitFor(() => expect(h.begonnen).toHaveLength(2));
      const beginn = Date.now();
      const e = await fehlerVon(
        mitTenant(
          tenant,
          async () => {
            gelaufen = true;
          },
          { client: c, teilId, maxWaitMs: 150 },
        ),
      );
      expect(zeitlimitFehlercode(e)).toBe('POOL_WARTEZEIT');
      expect(Date.now() - beginn).toBeLessThan(1_000);
    } finally {
      await h.ende();
    }
    await mitTenant(tenant, ping, { client: c, teilId, maxWaitMs: 1_000 });
    await pruefeAllePlaetzeFrei(tenant);
    expect(gelaufen).toBe(false);
  });

  it('Fehler, Abbruch und Zeitlimit geben den Platz zurück', async () => {
    const tenant = randomUUID();
    const scheitert: [string, (tx: Tx) => Promise<unknown>, TenantOptionen][] = [
      ['fachlich', () => Promise.reject(new Error('fachliche Abweisung')), {}],
      ['Datenbank', (tx) => tx.$queryRaw`SELECT 1 / ${0}::int AS x`, {}],
      ['Anweisung', (tx) => tx.$queryRaw`SELECT pg_catalog.pg_sleep(5)`, { anweisungsdauerMs: 50 }],
      ['Transaktion', () => pause(150), { timeoutMs: 50 }],
    ];
    for (const [name, fn, opts] of scheitert) {
      for (let i = 0; i < 3; i++) {
        const e = await fehlerVon(mitTenant(tenant, fn, { client: c, maxWaitMs: 2_000, ...opts }));
        expect(e, name).toBeInstanceOf(Error);
        expect(zeitlimitFehlercode(e), name).not.toBe('POOL_WARTEZEIT');
      }
    }
    // Verbindungsaufbau scheitert: Die Transaktion beginnt nie.
    const verbinden = vi.spyOn(pool, 'connect');
    for (let i = 0; i < 3; i++) {
      verbinden.mockRejectedValueOnce(new Error('nicht erreichbar') as never);
      const e = await fehlerVon(mitTenant(tenant, ping, { client: c, maxWaitMs: 2_000 }));
      expect(zeitlimitFehlercode(e)).toBeNull();
      expect(e).toBeInstanceOf(Error);
    }
    await pruefeAllePlaetzeFrei(tenant);
  });

  it('ein Callback, der nie endet, hält den Platz nur bis zum Transaktionslimit', async () => {
    const tenant = randomUUID();
    for (let i = 0; i < 2; i++) {
      void mitTenant(tenant, () => new Promise(() => undefined), { client: c, timeoutMs: 200 });
    }
    await mitTenant(tenant, ping, { client: c, maxWaitMs: 3_000 });
    await pruefeAllePlaetzeFrei(tenant);
  });

  describe('verschachtelte Aufrufe', () => {
    it('blockieren sich nicht selbst, auch wenn alle Plätze belegt sind', async () => {
      const tenant = randomUUID();
      const teilId = randomUUID();
      const opts = { client: c, maxWaitMs: 1_000 };
      let gehalten = 0;
      const beide = Array.from({ length: 2 }, () =>
        mitTenant(
          tenant,
          async (tx) => {
            await ping(tx);
            gehalten += 1;
            await vi.waitFor(() => expect(gehalten).toBe(2));
            await mitTenant(tenant, ping, { ...opts, teilId });
            return 'fertig';
          },
          opts,
        ),
      );
      expect(await Promise.all(beide)).toEqual(['fertig', 'fertig']);
      await pruefeAllePlaetzeFrei(tenant);
    });

    it('gelten als verschachtelt, solange die äußere offen ist, auch nach dem Ende der inneren', async () => {
      const tenant = randomUUID();
      const opts = { client: c, teilId: randomUUID(), maxWaitMs: 500 }; // ein Platz
      await mitTenant(
        tenant,
        async (tx) => {
          await ping(tx);
          let innereFertig!: () => void;
          const fertig = new Promise<void>((r) => (innereFertig = r));
          let danach!: Promise<unknown>;
          await mitTenant(
            tenant,
            async (innen) => {
              await ping(innen);
              danach = fertig.then(() => mitTenant(tenant, ping, opts));
            },
            opts,
          );
          innereFertig();
          await danach;
        },
        opts,
      );
      await pruefeAllePlaetzeFrei(tenant);
    });

    it('was die Transaktion überdauert, wartet wieder wie jeder andere', async () => {
      const tenant = randomUUID();
      const h = halter();
      let spaeter!: Promise<unknown>;
      await mitTenant(
        tenant,
        async (tx) => {
          await ping(tx);
          spaeter = (async () => {
            await vi.waitFor(() => expect(h.begonnen).toHaveLength(2));
            return fehlerVon(mitTenant(tenant, ping, { client: c, maxWaitMs: 100 }));
          })();
        },
        { client: c },
      );
      void h.starte('1', tenant, { client: c });
      void h.starte('2', tenant, { client: c });
      try {
        expect(zeitlimitFehlercode(await spaeter)).toBe('POOL_WARTEZEIT');
      } finally {
        await h.ende();
      }
    });

    it('Nachzügler einer beendeten äußeren warten, auch solange eine innere noch läuft', async () => {
      const tenant = randomUUID();
      const h = halter();
      let beendet!: () => void;
      const ende = new Promise<void>((r) => (beendet = r));
      let gestartet!: Promise<void>;
      await mitTenant(
        tenant,
        async (tx) => {
          await ping(tx);
          void h.starte('innere', tenant, { client: c }); // überdauert die äußere
          await vi.waitFor(() => expect(h.begonnen).toHaveLength(1));
          gestartet = ende.then(() => {
            for (let i = 0; i < 6; i++) void h.starte('Nachzügler', tenant, { client: c });
          });
        },
        { client: c },
      );
      beendet();
      await gestartet;
      try {
        await vi.waitFor(() => expect(h.begonnen).toHaveLength(2));
        await mitTenant(randomUUID(), ping, { client: c, maxWaitMs: 1_000 });
        expect(h.begonnen).toHaveLength(2);
      } finally {
        await h.ende();
      }
      expect(h.begonnen).toHaveLength(7);
      await pruefeAllePlaetzeFrei(tenant);
    });

    it('aus einer offenen inneren heraus wartet keiner, auch wenn die äußere beendet ist', async () => {
      const tenant = randomUUID();
      const opts = { client: c, teilId: randomUUID(), maxWaitMs: 500 }; // ein Platz
      let beendet!: () => void;
      const ende = new Promise<void>((r) => (beendet = r));
      let innere!: Promise<unknown>;
      await mitTenant(
        tenant,
        async (tx) => {
          await ping(tx);
          await new Promise<void>((begonnen) => {
            innere = mitTenant(
              tenant,
              async (innen) => {
                await ping(innen);
                begonnen();
                await ende;
                await mitTenant(tenant, ping, opts);
              },
              opts,
            );
          });
        },
        opts,
      );
      beendet();
      await innere;
      await pruefeAllePlaetzeFrei(tenant);
    });
  });

  describe('Transaktion ohne mitTenant im Callback', () => {
    it('zählt nicht mit und wartet nicht, auch nach Ablauf der äußeren Wartezeit', async () => {
      const tenant = randomUUID();
      const teilId = randomUUID(); // ein Platz, den der äußere Aufruf belegt
      const anderer = erzeugeClient(process.env['DATABASE_URL'], { max: 2 }); // ein Platz je Teil
      const h = halter();
      try {
        await mitTenant(
          tenant,
          async (tx) => {
            await ping(tx);
            // Beim anderen Client belegt derselbe Mandant seinen Platz selbst.
            void h.starte('x', tenant, { client: anderer, teilId });
            await vi.waitFor(() => expect(h.begonnen).toHaveLength(1));
            await pause(150); // länger als `maxWaitMs`
            for (const client of [anderer, c]) {
              await client.$transaction((frei) => ping(frei));
            }
          },
          { client: c, teilId, maxWaitMs: 100 },
        );
      } finally {
        await h.ende();
        await anderer.$disconnect();
      }
      await pruefeAllePlaetzeFrei(tenant);
    });

    it('beendet die äußere nicht: Was danach folgt, bleibt verschachtelt', async () => {
      const tenant = randomUUID();
      const opts = { client: c, teilId: randomUUID(), maxWaitMs: 500 }; // ein Platz
      await mitTenant(
        tenant,
        async (tx) => {
          await ping(tx);
          await c.$transaction((frei) => ping(frei));
          await mitTenant(tenant, ping, opts);
        },
        opts,
      );
      await pruefeAllePlaetzeFrei(tenant);
    });
  });

  describe('Vorgaben', () => {
    const konfiguration = (poolgrenzen: Partial<Poolgrenzen>): KontextKonfiguration => ({
      praefix: `test${randomUUID()}`,
      tenantEinstellung: TENANT_EINSTELLUNG,
      laufzeitRolle: 'tcms_app',
      liesTenant: async () => null,
      poolgrenzen,
    });

    it('jeder Dienst kann eigene Grenzen setzen', async () => {
      const eigener = erzeugeKontext(konfiguration({ verbindungen: 6, jeTenant: 3, jeTeil: 2 }));
      const client = eigener.erzeugeClient(process.env['DATABASE_URL']);
      const h = halter();
      const [tenant, teilId] = [randomUUID(), randomUUID()];
      for (let i = 0; i < 4; i++) {
        void h.starte('x', tenant, { client, teilId }, eigener.mitTenant);
      }
      await vi.waitFor(() => expect(h.begonnen).toHaveLength(2));
      for (let i = 0; i < 4; i++) void h.starte('ohne', tenant, { client }, eigener.mitTenant);
      try {
        await vi.waitFor(() => expect(h.begonnen).toHaveLength(3));
        await pause(50);
        expect(h.begonnen).toEqual(['x', 'x', 'ohne']);
      } finally {
        await h.ende();
        await client.$disconnect();
      }
    });

    it('ungültige Grenzen und Teile werden vor jedem Datenbankzugriff abgewiesen', async () => {
      for (const grenzen of [{ verbindungen: 0 }, { jeTenant: 1.5 }, { jeTeil: -1 }]) {
        expect(() => erzeugeKontext(konfiguration(grenzen)), JSON.stringify(grenzen)).toThrow(
          TenantFehler,
        );
      }
      const e = await fehlerVon(mitTenant(randomUUID(), ping, { client: c, teilId: 'x' }));
      expect(e).toBeInstanceOf(TenantFehler);
    });
  });
});
