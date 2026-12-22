// =============================================================================
// Nachzügler einer beendeten Transaktion (DB_TESTS=1, FP-A3-09, ADR 0001 §4).
//
// Prisma lädt Beziehungen mit `Promise.all`. Scheitert eine Teilabfrage schon an
// der Parametergrenze (P2029), wartet niemand auf die übrigen: Prisma rollt
// zurück, und sie schicken ihre Folgeabfragen hinter dem ROLLBACK her. Ebenso
// jedes `Promise.all` im Callback, neben dem ein anderer Teil scheitert.
//
// Zugesichert: Nach COMMIT oder ROLLBACK erreicht keine Abfrage dieser
// Transaktion mehr die Datenbank – nicht vor der Rückgabe der Verbindung (dort
// liefe sie einzeln bestätigt und ohne Tenant), nicht danach (dort liefe sie in
// der nächsten Transaktion, womöglich eines anderen Tenants).
// Und eine Verbindung, deren Transaktion die Datenbank nicht beendet hat, kommt
// nie zurück in den Pool.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import type { PrismaClient } from '@prisma/client';
import pg from 'pg';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { erzeugeClient, mitTenant, TenantFehler, type Tx } from '../tenant';

const AKTIV = process.env['DB_TESTS'] === '1';

const fehlerVon = (p: Promise<unknown>) =>
  p.then(
    () => null,
    (e: unknown) => e,
  );
const pid = (tx: Tx) =>
  tx.$queryRaw<{ pid: number }[]>`SELECT pg_catalog.pg_backend_pid() AS pid`.then((z) => z[0]!.pid);
const abfrage = (sql: string) => ({ sql, args: [], argTypes: [] });

describe.skipIf(!AKTIV)('Nachzügler einer beendeten Transaktion (FP-A3-09)', () => {
  let c: PrismaClient;
  /** Anweisungen in der Reihenfolge, in der `pg` sie annimmt. */
  let anweisungen: string[] = [];
  /** Diese Anweisung weist der Server ab und behält die abgebrochene Transaktion. */
  let abweisen: string | null = null;
  /** Läuft einmal, sobald `pg` die Prüfung des Kontexts vor dem COMMIT annimmt. */
  let nachPruefung: ((_: unknown) => void) | null = null;
  beforeEach(() => {
    nachPruefung = null;
    c = erzeugeClient(process.env['DATABASE_URL'], { max: 1 });
    anweisungen = [];
    const query = pg.Client.prototype.query as (...a: unknown[]) => unknown;
    vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
      this: pg.Client,
      ...a: unknown[]
    ) {
      const { text } = a[0] as { text: string };
      anweisungen.push(text.trim());
      if (text.includes('current_setting')) nachPruefung?.(null);
      if (text !== abweisen) return query.apply(this, a);
      const antwort = query.call(this, 'SELECT 1 / 0') as Promise<unknown>;
      // Fehler und Bereitschaft kommen in zwei Paketen: Hier ist immer schon beides da.
      return antwort.catch(async (e: unknown) => {
        await vi.waitFor(() => expect(this).toHaveProperty('readyForQuery', true));
        throw e;
      });
    } as never);
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await c.$disconnect();
  });

  /** Anweisungen nach dem ersten ROLLBACK, die keine neue Transaktion eröffnet hat. */
  const nachRollback = () => {
    const rest = anweisungen.slice(anweisungen.indexOf('ROLLBACK') + 1);
    const begin = rest.indexOf('BEGIN');
    return begin < 0 ? rest : rest.slice(0, begin);
  };

  describe('Parametergrenze in einer Beziehung (P2029)', () => {
    const tenant = randomUUID();
    afterAll(async () => {
      await mitTenant(tenant, (tx) => tx.mandant.deleteMany());
    });

    it('die übrigen Teilabfragen laufen weder nach dem ROLLBACK noch in der nächsten Transaktion', async () => {
      // Je Mandant zwei Schlüsselspalten: über 32 767 Parameter. Mit `orderBy`
      // teilt Prisma die Abfrage der Beziehung nicht auf, ohne schon.
      await mitTenant(
        tenant,
        (tx) => tx.$executeRaw`
          INSERT INTO "Mandant" (id, name, rechtsform)
          SELECT gen_random_uuid(), 'Mandant A', 'KapG' FROM generate_series(1, 17000)`,
      );
      const verbindung = await mitTenant(randomUUID(), pid, { client: c });
      anweisungen = [];
      const e = await fehlerVon(
        mitTenant(
          tenant,
          (tx) =>
            tx.mandant.findMany({
              include: { programme: { orderBy: { id: 'asc' } }, kontakte: true, nachrichten: true },
            }),
          { client: c },
        ),
      );
      expect(e).toMatchObject({ code: 'P2029' });
      // Anderer Tenant, eigene Isolationsstufe: scheiterte an einer Abfrage davor (25001).
      const danach = await mitTenant(randomUUID(), pid, {
        client: c,
        isolationLevel: 'RepeatableRead',
      });
      expect(nachRollback()).toEqual([]);
      // Die Verbindung ist sauber und bleibt im Pool.
      expect(danach).toBe(verbindung);
    }, 60_000);
  });

  it('ein Nachzügler schreibt nichts: weder außerhalb der Transaktion noch in die nächste', async () => {
    const jti = randomUUID();
    const exp = new Date(Date.now() + 60_000);
    const e = await fehlerVon(
      mitTenant(
        randomUUID(),
        (tx) =>
          Promise.all([
            tx.$queryRaw`SELECT 1 FROM pg_catalog.pg_sleep(0.2)`.then(() => {
              throw new Error('fachliche Abweisung');
            }),
            // Erst SELECT, dann INSERT (kein ON CONFLICT, weil die Schlüssel abweichen). Die
            // Tabelle hat keinen Tenant, RLS hielte das INSERT also nicht auf. Einen Tick
            // später: Was im selben Tick beginnt, führt Prisma nacheinander aus.
            new Promise((r) => setImmediate(r)).then(() =>
              tx.akteurJti.upsert({
                where: { jti: `${jti}-alt` },
                create: { jti, exp },
                update: {},
              }),
            ),
          ]),
        { client: c },
      ),
    );
    expect(e).toMatchObject({ message: 'fachliche Abweisung' });
    await mitTenant(randomUUID(), pid, { client: c });
    // Was der Server schon hat, beendet er auch, wenn die Verbindung schließt.
    await new Promise((r) => setTimeout(r, 100));
    expect(await c.akteurJti.count({ where: { jti } })).toBe(0);
    expect(nachRollback()).toEqual([]);
  });

  it('bricht ein Nachzügler die Transaktion vor dem COMMIT ab, gilt sie nicht als gespeichert', async () => {
    const [tenant, id] = [randomUUID(), randomUUID()];
    const anlegen = (tx: Tx) =>
      tx.mandant.create({ data: { id, name: 'Mandant A', rechtsform: 'KapG' } });
    let nachzuegler!: Promise<unknown>;
    const lauf = mitTenant(
      tenant,
      async (tx) => {
        await anlegen(tx);
        // Der Callback fängt den Fehler einer Teilaufgabe ab, die andere läuft weiter.
        await Promise.all([
          Promise.reject(new Error('fachliche Abweisung')),
          (nachzuegler = new Promise((r) => (nachPruefung = r)).then(() => fehlerVon(anlegen(tx)))),
        ]).catch(() => undefined);
        return 'gespeichert';
      },
      { client: c },
    );
    const ergebnis = await lauf.catch((e: unknown) => e);
    expect(await nachzuegler).toMatchObject({ code: 'P2002' });
    // Auf das COMMIT einer abgebrochenen Transaktion antwortet PostgreSQL ohne Fehler mit ROLLBACK.
    expect(await mitTenant(tenant, (tx) => tx.mandant.count(), { client: c })).toBe(0);
    expect(ergebnis).toBeInstanceOf(TenantFehler);
  });

  it.each(['COMMIT', 'ROLLBACK'])(
    'weist die Datenbank das %s ab, kommt die Verbindung nicht zurück in den Pool',
    async (ende) => {
      const lauf = (tx: Tx) =>
        ende === 'COMMIT' ? pid(tx) : Promise.reject(new Error('fachliche Abweisung'));
      const verbindung = await mitTenant(randomUUID(), pid, { client: c });
      abweisen = ende; // im Betrieb: ein Abbruch genau in diesem Augenblick (pg_cancel_backend)
      expect(await fehlerVon(mitTenant(randomUUID(), lauf, { client: c }))).toBeInstanceOf(Error);
      abweisen = null;
      // Sonst scheiterte die nächste Anfrage an der abgebrochenen Transaktion (25P02).
      expect(await mitTenant(randomUUID(), pid, { client: c })).not.toBe(verbindung);
    },
  );

  it.each(['COMMIT', 'ROLLBACK'])(
    'nach %s weist der Adapter jede Abfrage ab: vor der Antwort, vor der Rückgabe und danach',
    async (ende) => {
      const verbinde = vi.spyOn(PrismaPg.prototype, 'connect');
      await c.$connect();
      const adapter = await (verbinde.mock.results[0]!.value as ReturnType<PrismaPg['connect']>);
      const erste = await adapter.startTransaction();
      const abgewiesen: Promise<unknown>[] = [];
      const versuche = () =>
        abgewiesen.push(
          fehlerVon(erste.queryRaw(abfrage('SELECT 1'))),
          fehlerVon(erste.executeRaw(abfrage('ROLLBACK'))),
        );
      const beendet = erste.executeRaw(abfrage(ende));
      versuche(); // vor der Antwort
      await beendet;
      versuche(); // vor der Rückgabe
      await (ende === 'COMMIT' ? erste.commit() : erste.rollback());
      // Dieselbe Verbindung (max 1), nächste Transaktion.
      const zweite = await adapter.startTransaction('REPEATABLE READ' as never);
      versuche();
      const e2 = await fehlerVon(zweite.queryRaw(abfrage('SELECT 2')));
      await fehlerVon(zweite.executeRaw(abfrage('COMMIT')));
      await zweite.commit();
      for (const e of await Promise.all(abgewiesen)) expect(e).toBeInstanceOf(TenantFehler);
      expect(e2).toBeNull();
      expect(anweisungen).toEqual([
        'BEGIN',
        ende,
        'BEGIN',
        'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ',
        'SELECT 2',
        'COMMIT',
      ]);
    },
  );
});
