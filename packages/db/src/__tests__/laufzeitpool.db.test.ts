// =============================================================================
// Laufzeitpool nach einem stillen Ausfall der Datenbank (DB_TESTS=1, ADR 0001
// §4): Kommt auf einer Verbindung keine Antwort mehr, gibt der Client sie auf,
// statt ihren Poolplatz für immer zu belegen; sie wird nie wiederverwendet.
// `pruefeLaufzeitpool` (Health) unterscheidet einen blockierten von einem nur
// ausgelasteten Pool.
//
// Ein TCP-Proxy vor PostgreSQL hält die Antworten zurück, ohne die Verbindung zu
// schließen (`halteAn`), und liefert sie auf Wunsch nach (`weiter`).
// =============================================================================

import { randomUUID } from 'node:crypto';
import { connect, createServer, Socket, type AddressInfo, type Server } from 'node:net';
import { PrismaPg } from '@prisma/adapter-pg';
import type { PrismaClient } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ANWEISUNG_MAX_MS,
  erzeugeClient,
  LaufzeitpoolFehler,
  mitTenant,
  pruefeLaufzeitpool,
  VERBINDUNG_WARTEZEIT_MS,
  type Tx,
} from '../tenant';
import { zeitlimitFehlercode } from '../fehler';

const AKTIV = process.env['DB_TESTS'] === '1';

const fehlerVon = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  );
const anlegen = (tx: Tx) =>
  tx.mandant.create({ data: { id: randomUUID(), name: 'Mandant A', rechtsform: 'KapG' } });
const pid = (tx: Tx) =>
  tx.$queryRaw<{ pid: number }[]>`SELECT pg_catalog.pg_backend_pid() AS pid`.then((z) => z[0]!.pid);

/** Antwort des Servers: bereit, keine Transaktion offen (`ReadyForQuery`). */
const BEREIT = Buffer.from('Z\0\0\0\x05I', 'latin1');
/** Abschied des Servers beim Herunterfahren (57P01, `ErrorResponse`). */
const ABSCHIED = (() => {
  const felder = ['SFATAL', 'VFATAL', 'C57P01', 'Mterminating connection', ''].join('\0') + '\0';
  const kopf = Buffer.alloc(5, 'E');
  kopf.writeInt32BE(4 + felder.length, 1);
  return Buffer.concat([kopf, Buffer.from(felder, 'latin1')]);
})();

describe.skipIf(!AKTIV)('Laufzeitpool', () => {
  let proxy: Server;
  let proxyUrl: string;
  /** Die Datenbank fährt herunter: Auf die nächste Bereitschaft folgt sofort ihr Abschied. */
  let faehrtHerunter = false;
  let paare: { anClient: Socket; gestaut: Buffer[] | null }[] = [];
  const clients: PrismaClient[] = [];
  const client = (url: string, pool: Parameters<typeof erzeugeClient>[1]) => {
    const c = erzeugeClient(url, pool);
    clients.push(c);
    return c;
  };
  /** Bestehende Verbindungen: Antworten der Datenbank ab jetzt zurückhalten. */
  const halteAn = () => paare.forEach((p) => (p.gestaut ??= []));
  /** Zurückgehaltene Antworten nachliefern. */
  const weiter = () =>
    paare.forEach((p) => {
      p.gestaut?.forEach((d) => p.anClient.write(d));
      p.gestaut = null;
    });

  beforeAll(async () => {
    const ziel = new URL(process.env['DATABASE_URL']!);
    const [host, port] = [ziel.hostname, Number(ziel.port || 5432)];
    proxy = createServer((anClient) => {
      const anDb = connect(port, host);
      const paar = { anClient, gestaut: null as Buffer[] | null };
      paare.push(paar);
      anClient.on('data', (d) => anDb.write(d));
      anDb.on('data', (d) => {
        if (paar.gestaut) paar.gestaut.push(d);
        else if (faehrtHerunter && d.includes(BEREIT)) anClient.end(Buffer.concat([d, ABSCHIED]));
        else anClient.write(d);
      });
      for (const s of [anClient, anDb]) {
        s.on('error', () => undefined);
        s.on('close', () => {
          anClient.destroy();
          anDb.destroy();
        });
      }
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    ziel.hostname = '127.0.0.1';
    ziel.port = String((proxy.address() as AddressInfo).port);
    proxyUrl = ziel.href;
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    faehrtHerunter = false;
    paare.forEach((p) => p.anClient.destroy());
    paare = [];
    await Promise.all(clients.splice(0).map((c) => c.$disconnect()));
  });
  afterAll(async () => {
    await new Promise((r) => proxy.close(r));
  });

  it('die Laufzeitverbindung nutzt Keepalive und Zeitlimits über denen der Datenbank', async () => {
    const verbinde = vi.spyOn(PrismaPg.prototype, 'connect');
    const keepalive = vi.spyOn(Socket.prototype, 'setKeepAlive');
    await mitTenant(randomUUID(), pid); // ohne `client`: die Laufzeitverbindung
    const adapter = await (verbinde.mock.results[0]!.value as ReturnType<PrismaPg['connect']>);
    const { options } = adapter.underlyingDriver();
    // Erste Prüfung nach 10 s Stille; ohne Angabe gälte die Vorgabe des Systems (2 h).
    expect(keepalive).toHaveBeenCalledWith(true, 10_000);
    // Erst bricht die Datenbank ab (statement_timeout), dann erst der Client.
    expect(options.query_timeout).toBeGreaterThan(ANWEISUNG_MAX_MS);
    // Erst meldet Prisma `POOL_WARTEZEIT`, dann erst gibt `pg` das Verbinden auf.
    expect(options.connectionTimeoutMillis).toBeGreaterThan(VERBINDUNG_WARTEZEIT_MS);
    // Ausdrücklich gesetzt: Daraus folgen die Plätze je Tenant (FP-A8-04).
    expect(options.max).toBe(10);
  });

  it('eine Verbindung ohne Antwort blockiert ihren Poolplatz nicht', async () => {
    const c = client(proxyUrl, { max: 1, query_timeout: 300 });
    const e = await fehlerVon(
      mitTenant(
        randomUUID(),
        async (tx) => {
          halteAn();
          return pid(tx);
        },
        { client: c },
      ),
    );
    expect(e).toBeInstanceOf(Error);
    // Neue Verbindung statt der toten: sofort wieder arbeitsfähig.
    const beginn = Date.now();
    expect(await mitTenant(randomUUID(), pid, { client: c })).toBeGreaterThan(0);
    expect(Date.now() - beginn).toBeLessThan(250);
  });

  it('verspätete Antworten: die abgebrochene Transaktion wird nie mit der nächsten bestätigt', async () => {
    const c = client(proxyUrl, { max: 1, query_timeout: 300 });
    const tenant = randomUUID();
    const e = await fehlerVon(
      mitTenant(
        tenant,
        async (tx) => {
          await pid(tx);
          halteAn();
          // Die Datenbank legt an, die Antwort kommt nicht an; das ROLLBACK auch nicht.
          return anlegen(tx);
        },
        { client: c },
      ),
    );
    expect(e).toBeInstanceOf(Error);
    weiter();
    await new Promise((r) => setTimeout(r, 50));
    expect(await mitTenant(tenant, (tx) => tx.mandant.count(), { client: c })).toBe(0);
    expect(await mitTenant(tenant, (tx) => tx.mandant.count())).toBe(0);
  });

  // Prisma schickt sein ROLLBACK nach dem Limit aus einem Zeitgeber, dessen Fehler niemand
  // behandelt: Scheiterte es, beendete Node den Prozess samt allen übrigen Anfragen.
  // `vorsprungMs`: So viel früher als nach `performance.now()` läuft das Limit ab, weil die gröbere
  // Uhr der Zeitgeber beim BEGIN nachgeht (ausgelasteter Host, CI-Lauf 106).
  const trenne = () => paare.forEach((p) => p.anClient.destroy());
  it.each([
    ['die Datenbank verstummt', () => undefined, 0],
    ['die Verbindung bricht danach ab', trenne, 0],
    ['die Verbindung bricht danach ab (Zeitgeber geht vor)', trenne, 5],
  ])(
    'Transaktionslimit läuft ab, %s: ein Zeitlimit für den Aufrufer, sonst folgenlos',
    async (_fall, nachDemLimit, vorsprungMs) => {
      const verbinde = PrismaPg.prototype.connect;
      vi.spyOn(PrismaPg.prototype, 'connect').mockImplementation(async function (this: PrismaPg) {
        const adapter = await verbinde.call(this);
        const beginne = adapter.startTransaction.bind(adapter);
        adapter.startTransaction = async (isolation) => {
          const tx = await beginne(isolation);
          const uhr = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + vorsprungMs);
          setImmediate(() => uhr.mockRestore());
          return tx;
        };
        return adapter;
      });
      const unbehandelt: unknown[] = [];
      const merke = (grund: unknown) => unbehandelt.push(grund);
      process.on('unhandledRejection', merke);
      try {
        // Reihenfolge wie im Betrieb: erst das Limit (30 s), dann der Client (35 s).
        const c = client(proxyUrl, { max: 1, query_timeout: 400 });
        const e = await fehlerVon(
          mitTenant(
            randomUUID(),
            async (tx) => {
              await pid(tx);
              halteAn();
              setTimeout(nachDemLimit, 300);
              return pid(tx);
            },
            { client: c, timeoutMs: 200 },
          ),
        );
        // Das ROLLBACK gibt der Client erst nach seinem eigenen Zeitlimit auf.
        await new Promise((r) => setTimeout(r, 500));
        expect(unbehandelt).toEqual([]);
        expect(zeitlimitFehlercode(e)).toBe('TRANSAKTION_ABGELAUFEN');
        // Poolplatz und Platz des Tenants sind frei, die Verbindung ist neu.
        expect(await mitTenant(randomUUID(), pid, { client: c })).toBeGreaterThan(0);
      } finally {
        process.off('unhandledRejection', merke);
      }
    },
  );

  // Bereitschaft und Abschied in einem Paket: Zwischen Pool und Prisma hört dann niemand auf
  // `error` der neuen Verbindung, und Node beendete den Prozess samt allen übrigen Anfragen.
  it('fährt die Datenbank im Augenblick der Anmeldung herunter, scheitert nur diese Anfrage', async () => {
    const ausnahmen: unknown[] = [];
    const merke = (grund: unknown) => ausnahmen.push(grund);
    process.on('uncaughtException', merke);
    try {
      const c = client(proxyUrl, { max: 1 });
      await mitTenant(randomUUID(), pid, { client: c }); // die Rollenprüfung ist erledigt
      paare.forEach((p) => p.anClient.destroy());
      await new Promise((r) => setTimeout(r, 50)); // der Pool ist leer
      faehrtHerunter = true;
      expect(await fehlerVon(mitTenant(randomUUID(), pid, { client: c }))).toBeInstanceOf(Error);
      faehrtHerunter = false;
      expect(ausnahmen).toEqual([]);
      expect(await mitTenant(randomUUID(), pid, { client: c })).toBeGreaterThan(0);
    } finally {
      process.off('uncaughtException', merke);
    }
  });

  it('im Normalbetrieb bleibt die Verbindung im Pool, auch nach einem Rollback', async () => {
    const c = client(process.env['DATABASE_URL']!, { max: 1 });
    const erste = await mitTenant(randomUUID(), pid, { client: c });
    await fehlerVon(
      mitTenant(randomUUID(), (tx) => tx.$queryRaw`SELECT 1 / ${0}::int AS x`, { client: c }),
    );
    expect(await mitTenant(randomUUID(), pid, { client: c })).toBe(erste);
  });

  describe('pruefeLaufzeitpool', () => {
    /** Belegt die einzige Verbindung von `c`, bis die Prüfung fertig ist. */
    async function belegt<T>(c: PrismaClient, pruefe: () => Promise<T>): Promise<T> {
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
        { client: c },
      );
      await haelt;
      try {
        return await pruefe();
      } finally {
        loslassen();
        await halter;
      }
    }

    it('freier Pool: in Ordnung', async () => {
      await pruefeLaufzeitpool();
    });

    it('ausgelasteter Pool mit frischen Antworten: in Ordnung; ohne Antworten: blockiert', async () => {
      const c = client(process.env['DATABASE_URL']!, { max: 1 });
      await mitTenant(randomUUID(), pid, { client: c });
      await belegt(c, async () => {
        const beginn = Date.now();
        await pruefeLaufzeitpool({ client: c, wartezeitMs: 100 });
        expect(Date.now() - beginn).toBeLessThan(1_000);
        const e = await fehlerVon(
          pruefeLaufzeitpool({ client: c, wartezeitMs: 100, hoechsteStilleMs: 50 }),
        );
        expect(e).toBeInstanceOf(LaufzeitpoolFehler);
      });
      // Gegenprobe: wieder frei, dieselbe strenge Grenze besteht.
      await pruefeLaufzeitpool({ client: c, hoechsteStilleMs: 50 });
    });

    it('auch aus einer zweiten Kopie des Moduls: ausgelastet ist nicht blockiert', async () => {
      const c = client(process.env['DATABASE_URL']!, { max: 1 });
      await mitTenant(randomUUID(), pid, { client: c });
      vi.resetModules(); // wie ein Bundler, der das Modul je Einstieg einbindet
      const kopie = await import('../tenant');
      expect(kopie.pruefeLaufzeitpool).not.toBe(pruefeLaufzeitpool);
      await belegt(c, () => kopie.pruefeLaufzeitpool({ client: c, wartezeitMs: 100 }));
    });

    it('nicht erreichbare Datenbank: Fehler, auch kurz nach der letzten Antwort', async () => {
      const c = client(proxyUrl, { max: 1 });
      await mitTenant(randomUUID(), pid, { client: c });
      const { port } = proxy.address() as AddressInfo;
      paare.forEach((p) => p.anClient.destroy());
      await new Promise((r) => proxy.close(r));
      try {
        const e = await fehlerVon(pruefeLaufzeitpool({ client: c }));
        expect(e).toBeInstanceOf(Error);
        expect(e).not.toBeInstanceOf(LaufzeitpoolFehler);
      } finally {
        await new Promise<void>((r) => proxy.listen(port, '127.0.0.1', r));
      }
    });
  });
});
