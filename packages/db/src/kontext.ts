// =============================================================================
// Mandantenkontext (ADR 0001 §4) – die eine Implementierung für tcms und fibu.
// fibu übernimmt diese Datei als vendorte Kopie; jeder Dienst bindet sie in
// `tenant.ts` an seine Werte (Präfix, Name der Einstellung, Laufzeitrolle,
// optional der Akteur für Datenbankregeln).
//
// Jeder Datenbankzugriff der Laufzeit läuft in genau einer Transaktion, in der
// die Tenant-Einstellung (`tcms.tenant_id`, `fibu.tenant_id`) transaktionslokal
// gesetzt ist; RLS filtert damit jede Tabelle auf diesen Tenant. Ohne Kontext
// sieht die Laufzeitrolle nichts.
//
// Akteur (nur wenn der Dienst ihn konfiguriert, fibu): Trigger, die eine
// handelnde Person brauchen, lesen ID, Art und Leitung aus drei weiteren
// transaktionslokalen Einstellungen, die nur `mitTenant` setzt.
//
// Fail closed:
//   - ungültige Tenant- und Akteurangaben werden vor jedem Datenbankzugriff
//     abgewiesen;
//   - eine Verbindung, deren Rolle Superuser ist, BYPASSRLS hat oder Tabellen
//     besitzt (und damit RLS abschalten könnte), wird nie benutzt;
//   - ist der Kontext nach dem Callback nicht mehr der gesetzte, wird die
//     Transaktion zurückgerollt (RT-02, `TenantFehler`).
//
// Bekanntes Restrisiko (ADR 0001 §10): Die Einstellungen sind für jede Rolle
// setzbar. RLS schützt daher nicht gegen beliebiges SQL derselben Rolle
// (SQL-Injection). Voraussetzung ist: nur parametrisierte Abfragen (statischer
// Test `roh-sql.test.ts`). Die Prüfung vor dem Commit fängt ein Umsetzen ab, das
// bis zum Ende der Transaktion bestehen bleibt – nicht ein Umsetzen und
// Zurücksetzen innerhalb derselben Transaktion.
// =============================================================================

import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';

export type Tx = Omit<
  PrismaClient,
  '$connect' | '$disconnect' | '$on' | '$transaction' | '$extends'
>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/** Fehler des Mandantenkontexts. Meldungen enthalten nie Eingabewerte. */
export class TenantFehler extends Error {
  constructor(meldung: string) {
    super(`[db] ${meldung}`);
    this.name = 'TenantFehler';
  }
}

/** Kanonische UUID (Kleinbuchstaben, nicht die Null-UUID) oder `TenantFehler` mit `meldung`. */
export function kanonischeUuid(wert: unknown, meldung: string): string {
  if (typeof wert !== 'string' || !UUID.test(wert)) throw new TenantFehler(meldung);
  const kanonisch = wert.toLowerCase();
  if (kanonisch === NIL_UUID) throw new TenantFehler(meldung);
  return kanonisch;
}

/** Kanonische Tenant-ID (Kleinbuchstaben) oder `TenantFehler`. */
export function pruefeTenantId(tenantId: unknown): string {
  return kanonischeUuid(tenantId, 'Ungültige Tenant-ID.');
}

/** Kanonische ID eines Teils des Tenants (fibu: Mandant) oder `TenantFehler`. */
const pruefeTeilId = (teilId: unknown) => kanonischeUuid(teilId, 'Ungültige Mandanten-ID.');

/**
 * Vergebliches Warten auf Platz oder Verbindung, oder abgelaufenes
 * Transaktionslimit (`Plaetze`, `versiegele`, `transaktionsZeitlimit`).
 */
export class ZeitlimitFehler extends Error {
  constructor(
    readonly code: 'POOL_WARTEZEIT' | 'TRANSAKTION_ABGELAUFEN',
    ursache: unknown,
  ) {
    super(`[db] ${code}`, { cause: ursache });
    this.name = 'ZeitlimitFehler';
  }
}

/**
 * Prisma meldet jeden Fehler seiner Transaktionsverwaltung als P2028: das
 * vergebliche Warten auf eine Verbindung, das abgelaufene Transaktionslimit,
 * aber auch Programmierfehler (etwa `tx` nach dem Ende der Transaktion). Nur
 * die ersten beiden sind Zeitlimits; alles andere bleibt unverändert (`null`).
 *
 * `laeuftSeitMs`: Zeit seit dem Start des Callbacks, `null` = nie gestartet. Bei
 * Ablauf nennt Prisma Limit und Dauer in `meta`; kennt es die Transaktion nicht
 * mehr (es merkt sich nur die letzten 100), entscheidet die eigene Messung.
 *
 * Trifft der Ablauf eine Operation aus mehreren Abfragen, scheitert die nächste
 * an `versiegele`. Von dessen Fehler behält Prisma nur den Code.
 */
export function transaktionsZeitlimit(
  e: unknown,
  laeuftSeitMs: number | null,
  limitMs: number,
): ZeitlimitFehler | null {
  const f = e as { code?: unknown; meta?: { timeout?: unknown } } | null | undefined;
  if (f?.code === 'TRANSAKTION_ABGELAUFEN') return new ZeitlimitFehler(f.code, e);
  if (f?.code !== 'P2028') return null;
  if (laeuftSeitMs === null) return new ZeitlimitFehler('POOL_WARTEZEIT', e);
  if (typeof f.meta?.timeout === 'number' || laeuftSeitMs >= limitMs) {
    return new ZeitlimitFehler('TRANSAKTION_ABGELAUFEN', e);
  }
  return null;
}

/** Einstellungen des Pools, die vom Standard von `pg` abweichen (Namen wie dort). */
export interface PoolOptionen {
  /** Höchstzahl der Verbindungen (Standard `Poolgrenzen.verbindungen`). */
  max?: number;
  /**
   * Zeitlimit des Clients je Anweisung in ms (Standard: keines). Nur für
   * Verbindungen, deren Anweisungen die Datenbank vorher abbricht (`mitTenant`).
   */
  query_timeout?: number;
}

/**
 * Netz und Verbindungsaufbau: Fällt die Datenbank ohne Abschied aus (Host,
 * Failover, Netz), wartet eine laufende Anweisung sonst für immer. Keepalive
 * erkennt das nach 10 s Stille (unter Linux nach weiteren 10 s, libuv); ohne
 * `keepAliveInitialDelayMillis` gälte die Vorgabe des Systems, meist 2 Stunden.
 * Das Zeitlimit für den Verbindungsaufbau liegt über `VERBINDUNG_WARTEZEIT_MS`,
 * damit zuerst Prisma das Warten beendet (`POOL_WARTEZEIT`).
 */
const VERBINDUNG = {
  keepAlive: true,
  keepAliveInitialDelayMillis: 10_000,
  connectionTimeoutMillis: 15_000,
} as const;

/** Eine Transaktion des Treiberadapters: genau eine Verbindung von BEGIN bis `release`. */
type AdapterTransaktion = Awaited<
  ReturnType<Awaited<ReturnType<PrismaPg['connect']>>['startTransaction']>
>;

/**
 * Lässt nach COMMIT oder ROLLBACK keine Abfrage dieser Transaktion mehr zur
 * Datenbank (FP-A3-09). Prisma führt Teilabfragen gleichzeitig aus
 * (`Promise.all` je Beziehung, ebenso im Callback); scheitert eine, wartet
 * niemand auf die übrigen, und ihre Folgeabfragen kommen erst nach dem ROLLBACK.
 * `pg` nähme sie an, solange es die Verbindung gibt: Vor der Rückgabe liefen sie
 * einzeln bestätigt und ohne Tenant, danach in der nächsten Transaktion.
 *
 * Gesperrt wird schon beim Absenden, nicht erst bei der Antwort: `pg` arbeitet
 * die Anweisungen einer Verbindung der Reihe nach ab. Was vor dem ROLLBACK
 * ankommt, läuft noch in der Transaktion. Bricht es sie ab, scheitert das COMMIT.
 *
 * `limit`: Transaktionslimit in ms (`null` = keines). Ein ROLLBACK nach seinem
 * Ablauf kommt vom Limit. Dann ist es die Ursache jedes weiteren Fehlers, auch
 * einer Abfrage, die noch auf ihre Antwort wartet (verstummte Datenbank). Den
 * Ablauf merkt sich ein eigener Zeitgeber: Node ruft gleich lange Zeitgeber in der
 * Reihenfolge ihres Starts auf, ihn also immer vor dem von Prisma. Ein Vergleich mit
 * `performance.now()` taugt dafür nicht: Je nach Kernel misst Node Zeitgeber mit einer
 * gröberen Uhr. Geht sie beim Start nach (ausgelasteter Host), laufen sie Millisekunden
 * zu früh ab, und der Aufrufer bekäme den Fehler der Abfrage statt des Zeitlimits.
 *
 * `zurueck` läuft, sobald die Verbindung wieder im Pool ist.
 */
function versiegele(
  tx: AdapterTransaktion,
  limit: number | null,
  zurueck: () => void,
): AdapterTransaktion {
  /** Ab dem Absenden von COMMIT oder ROLLBACK: der Fehler jeder weiteren Abfrage. */
  let ende: Error | null = null;
  let abgelaufen = false;
  const zeitgeber = limit === null ? null : setTimeout(() => (abgelaufen = true), limit).unref();
  const beende = (vomLimit: boolean) => {
    if (zeitgeber) clearTimeout(zeitgeber);
    ende ??= vomLimit
      ? new ZeitlimitFehler('TRANSAKTION_ABGELAUFEN', undefined)
      : new TenantFehler('Abfrage nach dem Ende der Transaktion.');
  };
  const pruefeOffen = () => {
    if (ende) throw ende;
  };
  const fuehreAus = async <T>(abfrage: () => Promise<T>): Promise<T> => {
    pruefeOffen();
    try {
      return await abfrage();
    } catch (e) {
      throw ende instanceof ZeitlimitFehler ? ende : e;
    }
  };
  const queryRaw = tx.queryRaw.bind(tx);
  const executeRaw = tx.executeRaw.bind(tx);
  // Auf das COMMIT einer abgebrochenen Transaktion antwortet PostgreSQL ohne Fehler, aber mit
  // ROLLBACK. Dazu kommt es, wenn nach der letzten Prüfung noch eine Abfrage scheitert, auf die
  // niemand wartet. `executeRaw` verschweigt die Antwort, `performIO` nicht.
  const bestaetige = async (abfrage: Parameters<typeof executeRaw>[0]) => {
    const { command } = await (
      tx as unknown as { performIO(a: typeof abfrage): Promise<{ command: string }> }
    ).performIO(abfrage);
    if (command !== 'COMMIT') throw new TenantFehler('Transaktion abgebrochen statt bestätigt.');
    return 0;
  };
  tx.queryRaw = (abfrage) => fuehreAus(() => queryRaw(abfrage));
  tx.executeRaw = (abfrage) =>
    fuehreAus(() => {
      if (abfrage.sql === 'COMMIT') {
        beende(false);
        return bestaetige(abfrage);
      }
      if (abfrage.sql !== 'ROLLBACK') return executeRaw(abfrage);
      beende(abgelaufen);
      // Scheitert das ROLLBACK (Verbindung tot, ohne Antwort oder Anweisung abgebrochen),
      // schließt die Rückgabe die Verbindung (`PoolAdapter`), und die Datenbank rollt
      // selbst zurück. Den Fehler behandelte niemand, denn nach dem Limit schickt Prisma
      // das ROLLBACK aus einem Zeitgeber: Node beendete den ganzen Prozess.
      return executeRaw(abfrage).catch(() => 0);
    });
  for (const abschluss of ['commit', 'rollback'] as const) {
    const gibZurueck = tx[abschluss].bind(tx);
    tx[abschluss] = async () => {
      beende(false);
      await gibZurueck();
      zurueck();
    };
  }
  return tx;
}

/**
 * Plätze gleichzeitiger Transaktionen je Schlüssel. Ist keiner frei, wartet der
 * Aufruf der Reihe nach, ohne eine Verbindung zu belegen.
 */
class Plaetze {
  private readonly staende = new Map<string, { belegt: number; wartende: Set<() => void> }>();

  constructor(private readonly jeSchluessel: number) {}

  /**
   * Nimmt einen Platz und liefert dessen Rückgabe (genau einmal aufzurufen).
   * `sofort` wartet nie, zählt aber mit; sonst endet das Warten bei `frist`
   * (`performance.now()`) mit `POOL_WARTEZEIT`.
   */
  async nimm(schluessel: string, frist: number, sofort: boolean): Promise<() => void> {
    const stand = this.staende.get(schluessel) ?? { belegt: 0, wartende: new Set() };
    this.staende.set(schluessel, stand);
    if (sofort || stand.belegt < this.jeSchluessel) {
      stand.belegt += 1;
    } else {
      await new Promise<void>((los, scheitere) => {
        const dran = () => {
          clearTimeout(timer);
          los();
        };
        const gibAuf = () => {
          stand.wartende.delete(dran);
          scheitere(new ZeitlimitFehler('POOL_WARTEZEIT', undefined));
        };
        const timer = setTimeout(gibAuf, Math.max(0, frist - performance.now()));
        stand.wartende.add(dran);
      });
    }
    return () => {
      // Der Platz geht direkt an den nächsten Wartenden: Niemand überholt ihn.
      const [dran] = stand.belegt > this.jeSchluessel ? [] : stand.wartende;
      if (dran) {
        stand.wartende.delete(dran);
        dran();
        return;
      }
      stand.belegt -= 1;
      if (stand.belegt === 0) this.staende.delete(schluessel);
    };
  }
}

/** Gleichzeitige Transaktionen je Prozess (`Plaetze`, FP-A8-04). */
export interface Poolgrenzen {
  /** Verbindungen des Laufzeitpools (Standard 10). */
  verbindungen: number;
  /** Transaktionen je Tenant (Standard: die Hälfte der Verbindungen, aufgerundet). */
  jeTenant: number;
  /** Transaktionen je `teilId` eines Tenants (Standard: die Hälfte von `jeTenant`, aufgerundet). */
  jeTeil: number;
}

/** Vollständige Grenzen eines Pools aus den Angaben des Dienstes oder `TenantFehler`. */
function vollstaendigePoolgrenzen(angaben: Partial<Poolgrenzen>): Poolgrenzen {
  const verbindungen = angaben.verbindungen ?? 10;
  const jeTenant = angaben.jeTenant ?? Math.ceil(verbindungen / 2);
  const jeTeil = angaben.jeTeil ?? Math.ceil(jeTenant / 2);
  for (const zahl of [verbindungen, jeTenant, jeTeil]) {
    if (!Number.isSafeInteger(zahl) || zahl < 1) {
      throw new TenantFehler('Ungültige Grenze gleichzeitiger Transaktionen.');
    }
  }
  return { verbindungen, jeTenant, jeTeil };
}

/** Ein Aufruf von `mitTenant`, wie ihn der Adapter bei der Vergabe der Plätze sieht. */
interface Anmeldung {
  tenant: string;
  teil: string | null;
  /** Ende der Wartezeit (`performance.now()`). */
  frist: number;
  /** Höchstdauer der Transaktion in ms. */
  limit: number;
  /** Offen, solange die Transaktion ihre Plätze hält. */
  stand: { offen: boolean };
  /**
   * Stände der Transaktionen, aus deren Callback der Aufruf kommt. Ist eine davon noch
   * offen, wartet er nie auf einen Platz.
   */
  aeussere: { offen: boolean }[];
  /** Beginn des Callbacks (`performance.now()`), vorher `null`. */
  begonnen: number | null;
}

/**
 * Adapter, der eine Verbindung mit offener Anweisung oder Transaktion nie in den
 * Pool zurückgibt. Nach `query_timeout` verwirft `pg` auch das eingereihte
 * ROLLBACK, Prisma gibt die Verbindung aber trotzdem frei: Meldete sich die
 * Datenbank danach wieder, liefe die nächste Anfrage in der noch offenen
 * Transaktion und bestätigte deren Änderungen mit. Bricht die Datenbank COMMIT
 * oder ROLLBACK selbst ab (`pg_cancel_backend`), scheiterte die nächste Anfrage an
 * der abgebrochenen Transaktion (25P02). Transaktionen gibt er nur versiegelt heraus.
 *
 * Vor der Verbindung nimmt eine Transaktion von `mitTenant` ihre Plätze (erst je
 * Teil, dann je Tenant) und gibt sie mit der Verbindung zurück, wie auch immer
 * sie endet. Sonst belegt ein Tenant, dessen Anfragen aufeinander warten, den
 * ganzen Pool (FP-A8-04). In dieser Reihenfolge stehen von jedem Teil höchstens
 * `jeTeil` Aufrufe um einen Platz des Tenants an, von jedem Tenant höchstens
 * `jeTenant` um eine Verbindung: Ein langer Rückstau hält nur sich selbst auf.
 */
class PoolAdapter extends PrismaPg {
  /** Letzte vollständige Antwort: Eine Verbindung kam arbeitsfähig zurück. */
  letzteAntwort = -Infinity;
  private readonly jeTenant: Plaetze;
  private readonly jeTeil: Plaetze;

  constructor(
    pool: ConstructorParameters<typeof PrismaPg>[0],
    grenzen: Poolgrenzen,
    private readonly anmeldungen: AsyncLocalStorage<Anmeldung>,
  ) {
    super(pool);
    this.jeTenant = new Plaetze(grenzen.jeTenant);
    this.jeTeil = new Plaetze(grenzen.jeTeil);
  }

  /** Plätze eines Aufrufs von `mitTenant` und ihre Rückgabe. */
  private async nimmPlaetze(a: Anmeldung): Promise<() => void> {
    const verschachtelt = a.aeussere.some((s) => s.offen);
    const nimm = (plaetze: Plaetze, schluessel: string) =>
      plaetze.nimm(schluessel, a.frist, verschachtelt);
    const gibTeil = a.teil === null ? null : await nimm(this.jeTeil, a.teil);
    const gibTenant = await nimm(this.jeTenant, a.tenant).catch((e: unknown) => {
      gibTeil?.();
      throw e;
    });
    a.stand.offen = true;
    return () => {
      a.stand.offen = false;
      gibTenant();
      gibTeil?.();
    };
  }

  override async connect() {
    const adapter = await super.connect();
    const pool = adapter.underlyingDriver();
    /** Verbindungen, die laut letzter Antwort der Datenbank in einer Transaktion sind. */
    const inTransaktion = new WeakSet<object>();
    pool.on('connect', (verbindung) => {
      // Fährt die Datenbank genau jetzt herunter, kommt ihr Abschied im selben Paket wie die
      // Bereitschaft: Der Pool hört dann nicht mehr auf `error`, Prisma noch nicht, und Node
      // beendete den ganzen Prozess. Die Transaktion scheitert ohnehin an ihrem BEGIN.
      verbindung.on('error', () => undefined);
      // Vor `pg` selbst, das beim Ende einer Abfrage die Verbindung schon zurückgeben kann.
      const { connection } = verbindung as unknown as { connection: EventEmitter };
      connection.prependListener('readyForQuery', ({ status }: { status: string }) => {
        if (status === 'I') inTransaktion.delete(verbindung);
        else inTransaktion.add(verbindung);
      });
    });
    pool.on('release', (_fehler, verbindung) => {
      // `readyForQuery` (pg) ist erst nach der letzten Antwort der Datenbank wahr.
      const beantwortet = (verbindung as { readyForQuery?: boolean }).readyForQuery === true;
      if (beantwortet) this.letzteAntwort = performance.now();
      if (!beantwortet || inTransaktion.has(verbindung)) {
        void verbindung.end(); // schließt den Socket; der Pool entfernt sie danach
      }
    });
    const beginne = adapter.startTransaction.bind(adapter);
    adapter.startTransaction = async (isolation) => {
      const a = this.anmeldungen.getStore();
      // Eine Transaktion ohne `mitTenant` (Seed) ist unbegrenzt, auch in dessen Callback:
      // Seine eigene beginnt vor ihm.
      const eigene = a?.begonnen === null ? a : undefined;
      const gibPlaetze = eigene ? await this.nimmPlaetze(eigene) : () => undefined;
      try {
        const tx = await beginne(isolation);
        // Wie Prisma erst nach dem BEGIN: Das Warten auf die Verbindung zählt nicht zum Limit.
        return versiegele(tx, eigene?.limit ?? null, gibPlaetze);
      } catch (e) {
        gibPlaetze();
        throw e;
      }
    };
    return adapter;
  }
}

/** Handelnde Person einer Transaktion (nur bei konfiguriertem Akteur). */
export interface Akteur {
  id: string;
  art: string;
  /** Leitung (z. B. Vier-Augen-Ausnahme); nur für die konfigurierte Leitungsart. */
  leitung?: boolean;
}

export interface AkteurKonfiguration {
  /** Namen der transaktionslokalen Einstellungen für ID, Art und Leitung. */
  einstellungen: { readonly id: string; readonly art: string; readonly leitung: string };
  /** Zulässige Arten. */
  arten: readonly string[];
  /** Die einzige Art, für die `leitung` gesetzt werden darf. */
  leitungsArt: string;
  /**
   * Liest den Akteur über die SQL-Funktionen des Dienstes, also so, wie die
   * Trigger ihn sehen (`null`-Werte bei fehlender oder ungültiger Einstellung).
   */
  lies: (
    tx: Tx,
  ) => Promise<{ id: string | null; art: string | null; leitung: boolean } | undefined>;
}

export interface KontextKonfiguration {
  /** Präfix des Dienstes: Sperrschlüssel und Singleton der Laufzeitverbindung. */
  praefix: string;
  /** Name der Einstellung, die RLS auswertet (`<praefix>.tenant_id`). */
  tenantEinstellung: string;
  /** Name der Laufzeitrolle (nur für Meldungen). */
  laufzeitRolle: string;
  /** Hinweis an die Meldung einer fehlenden Verbindungs-URL (z. B. auf `.env.example`). */
  hinweisUrl?: string;
  /**
   * Liest den Tenant über die SQL-Funktion des Dienstes, die auch RLS auswertet
   * (`null` bei fehlender oder ungültiger Einstellung).
   */
  liesTenant: (tx: Tx) => Promise<string | null | undefined>;
  /** Akteur für Datenbankregeln; ohne Angabe nimmt `mitTenant` keinen an. */
  akteur?: AkteurKonfiguration;
  /** Abweichende Grenzen gleichzeitiger Transaktionen. */
  poolgrenzen?: Partial<Poolgrenzen>;
}

export interface TenantOptionen {
  /** Handelnde Person (nur bei konfiguriertem Akteur). */
  akteur?: Akteur;
  /**
   * Teil des Tenants (UUID, fibu: Mandant), dessen gleichzeitige Transaktionen
   * zusätzlich begrenzt sind (`Poolgrenzen.jeTeil`). Kein Zugriffsschutz.
   */
  teilId?: string;
  /** Höchstdauer der Transaktion in ms (Standard 30 000). */
  timeoutMs?: number;
  /** Höchste Wartezeit auf Platz (`Poolgrenzen`) und Verbindung zusammen in ms (Standard 10 000). */
  maxWaitMs?: number;
  /**
   * Höchste Wartezeit einer Anweisung auf eine Sperre in ms (`lock_timeout`,
   * transaktionslokal). Standard 5 000, höchstens die Anweisungsdauer.
   */
  sperrWartezeitMs?: number;
  /**
   * Höchstdauer einer Anweisung in ms (`statement_timeout`, transaktionslokal),
   * höchstens `ANWEISUNG_MAX_MS`. Standard: die Hälfte von `timeoutMs` (15 000
   * bei 30 000).
   */
  anweisungsdauerMs?: number;
  isolationLevel?: Prisma.TransactionIsolationLevel;
  /** Nur für Tests: andere Verbindung als `DATABASE_URL` (wird ebenso geprüft). */
  client?: PrismaClient;
}

/** Ereignis im Log, wenn der Kontext in einer Transaktion umgesetzt wurde. */
export const KONTEXT_VERAENDERT = 'tenant_kontext_veraendert';

/** Standard der Transaktionsdauer (Prisma `timeout`) in ms. */
export const TRANSAKTION_MS = 30_000;
/**
 * Obergrenze einer einzelnen Anweisung (`statement_timeout`) in ms, auch bei
 * längeren Transaktionen: Das Zeitlimit des Clients (`query_timeout` des
 * Laufzeitpools) liegt fest darüber und darf nie zuerst greifen.
 */
export const ANWEISUNG_MAX_MS = 30_000;
/** Standard der Wartezeit auf eine Poolverbindung (Prisma `maxWait`) in ms. */
export const VERBINDUNG_WARTEZEIT_MS = 10_000;
/** Standard der Wartezeit auf eine Sperre (`lock_timeout`) in ms. */
export const SPERR_WARTEZEIT_MS = 5_000;

/**
 * Meldet einen umgesetzten Kontext als JSON-Zeile (wie das Log des Dienstes).
 * Bewusst ohne Details: keine Tenant-IDs, keine Werte, kein SQL.
 */
function meldeKontextVeraendert(): void {
  process.stdout.write(
    `${JSON.stringify({ zeit: new Date().toISOString(), stufe: 'error', ereignis: KONTEXT_VERAENDERT })}\n`,
  );
}

const positiveMs = (wert: number | undefined, standard: number): number => {
  const ms = wert ?? standard;
  if (!Number.isSafeInteger(ms) || ms <= 0) throw new TenantFehler('Ungültiges Zeitlimit.');
  return ms;
};

/**
 * Zeitlimits einer Transaktion (ADR 0001 §4). Das Prisma-Limit
 * (`timeoutMs`) bricht eine Anweisung, die in der Datenbank wartet, nicht ab:
 * Prisma stellt sein ROLLBACK nur hinter die wartende Anweisung, und die
 * Poolverbindung bleibt belegt, bis der Sperrinhaber endet. Deshalb setzt
 * `mitTenant` die Grenzen auch in der Datenbank, transaktionslokal:
 *
 *   lock_timeout       5 s: Sperren halten Operationen sonst Millisekunden
 *                      (keine Netzaufrufe in der Transaktion); wer länger
 *                      wartet, steht hinter einer hängenden oder fremden
 *                      Transaktion (z. B. einer Migration). Abbruch mit 55P03.
 *   statement_timeout  halbes Transaktionslimit (15 s, höchstens
 *                      `ANWEISUNG_MAX_MS`): Eine einzelne Anweisung endet in
 *                      der Datenbank spätestens dann, die Verbindung wird
 *                      frei, auch wenn Prisma die Transaktion schon
 *                      aufgegeben hat. Abbruch mit 57014.
 *
 * Beide Abbrüche beantworten Dienst und Dienstkern mit `503 ZEITLIMIT`
 * (`zeitlimitFehlercode`), ohne Interna; ebenso das vergebliche Warten auf eine
 * Verbindung (`maxWaitMs`) und das abgelaufene Transaktionslimit selbst
 * (`transaktionsZeitlimit`).
 */
function zeitlimits(opts: TenantOptionen) {
  const transaktion = positiveMs(opts.timeoutMs, TRANSAKTION_MS);
  const anweisung = positiveMs(
    opts.anweisungsdauerMs,
    Math.min(Math.ceil(transaktion / 2), ANWEISUNG_MAX_MS),
  );
  if (anweisung > ANWEISUNG_MAX_MS) throw new TenantFehler('Ungültiges Zeitlimit.');
  const sperre = positiveMs(opts.sperrWartezeitMs, Math.min(SPERR_WARTEZEIT_MS, anweisung));
  const verbindung = positiveMs(opts.maxWaitMs, VERBINDUNG_WARTEZEIT_MS);
  return { transaktion, anweisung, sperre, verbindung };
}

interface RollenBefund {
  rolle: string;
  umgeht: boolean;
  besitzt: boolean;
}

interface KontextStand {
  tenant: string | null;
  id: string | null;
  art: string | null;
  leitung: string | null;
}

/** Der Laufzeitpool ist blockiert: Seit Langem kam keine Antwort der Datenbank. */
export class LaufzeitpoolFehler extends Error {
  constructor() {
    super('[db] Laufzeitpool ohne Antwort der Datenbank.');
    this.name = 'LaufzeitpoolFehler';
  }
}

const leer = (w: string | null | undefined) => w === null || w === undefined || w === '';

/**
 * Bindet den Mandantenkontext an die Werte eines Dienstes. Liefert die
 * Funktionen, die der Dienst in `tenant.ts` exportiert.
 */
export function erzeugeKontext(k: KontextKonfiguration) {
  const akteurK = k.akteur;
  vollstaendigePoolgrenzen(k.poolgrenzen ?? {}); // ungültige Angaben sofort abweisen
  const singleton = `__${k.praefix}Laufzeit`;
  const ablage = globalThis as unknown as Record<string, PrismaClient | undefined>;
  const geprueft = new WeakSet<PrismaClient>();
  // Global wie der Laufzeitclient: Beide Seiten müssen denselben Speicher sehen,
  // auch wenn ein Bundler dieses Modul mehrfach lädt.
  const jeProzess = <T>(name: string, erzeuge: () => T): T =>
    ((globalThis as unknown as Record<string, unknown>)[`__${k.praefix}${name}`] ??=
      erzeuge()) as T;
  const anmeldungen = jeProzess('Anmeldungen', () => new AsyncLocalStorage<Anmeldung>());
  /** Zeitpunkt der letzten Antwort der Datenbank je Client (`performance.now()`). */
  const letzteAntwort = jeProzess('LetzteAntwort', () => new WeakMap<PrismaClient, () => number>());

  /** Prisma-Client für eine Verbindungs-URL (Laufzeit, Werkzeuge, Tests). */
  function erzeugeClient(url: string | undefined, pool: PoolOptionen = {}): PrismaClient {
    if (!url) {
      throw new TenantFehler(`Verbindungs-URL fehlt.${k.hinweisUrl ? ` ${k.hinweisUrl}` : ''}`);
    }
    const grenzen = vollstaendigePoolgrenzen({
      ...k.poolgrenzen,
      ...(pool.max === undefined ? {} : { verbindungen: pool.max }),
    });
    const adapter = new PoolAdapter(
      { ...VERBINDUNG, ...pool, max: grenzen.verbindungen, connectionString: url },
      grenzen,
      anmeldungen,
    );
    const client = new PrismaClient({ adapter });
    letzteAntwort.set(client, () => adapter.letzteAntwort);
    return client;
  }

  /** Kanonischer Akteur oder `TenantFehler`. */
  function pruefeAkteur(akteur: unknown): Required<Akteur> {
    if (!akteurK) throw new TenantFehler('Akteur ist für diesen Dienst nicht vorgesehen.');
    if (typeof akteur !== 'object' || akteur === null) throw new TenantFehler('Ungültiger Akteur.');
    const a = akteur as Record<string, unknown>;
    const id = kanonischeUuid(a['id'], 'Ungültige Akteur-ID.');
    if (typeof a['art'] !== 'string' || !akteurK.arten.includes(a['art'])) {
      throw new TenantFehler('Ungültige Akteur-Art.');
    }
    if (a['leitung'] !== undefined && typeof a['leitung'] !== 'boolean') {
      throw new TenantFehler('Ungültige Angabe zur Leitung.');
    }
    if (a['leitung'] === true && a['art'] !== akteurK.leitungsArt) {
      throw new TenantFehler(`Leitung gibt es nur für die Akteur-Art ${akteurK.leitungsArt}.`);
    }
    return { id, art: a['art'], leitung: a['leitung'] === true };
  }

  /**
   * Laufzeitverbindung (`DATABASE_URL`, Laufzeitrolle). Hot-Reload-sicherer
   * Singleton; die Verbindung entsteht erst beim ersten Zugriff (Build ohne DB).
   */
  function laufzeitClient(): PrismaClient {
    if (!ablage[singleton]) {
      ablage[singleton] = erzeugeClient(process.env['DATABASE_URL'], {
        // Über dem höchsten `statement_timeout`: Greift nur, wenn die Datenbank
        // gar nicht mehr antwortet (Keepalive bestätigt dann womöglich weiter).
        query_timeout: ANWEISUNG_MAX_MS + 5_000,
      });
    }
    return ablage[singleton];
  }

  /**
   * Prüft, dass die Verbindung RLS nicht umgehen kann: Weder Sitzungs- noch
   * aktuelle Rolle ist Superuser oder hat BYPASSRLS, ist Mitglied einer solchen
   * Rolle (SET ROLE) oder Eigentümer einer Tabelle im Schema `public` (direkt
   * oder über eine Mitgliedschaft; Eigentümer können RLS abschalten). Wirft sonst.
   */
  async function pruefeLaufzeitRolle(client: PrismaClient | Tx): Promise<void> {
    const befunde = await client.$queryRaw<RollenBefund[]>`
      SELECT r.rolname::text AS rolle,
             EXISTS (
               SELECT 1 FROM pg_catalog.pg_roles s
               WHERE (s.rolsuper OR s.rolbypassrls)
                 AND pg_catalog.pg_has_role(r.oid, s.oid, 'MEMBER')
             ) AS umgeht,
             EXISTS (
               SELECT 1 FROM pg_catalog.pg_class c
               JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
                 AND pg_catalog.pg_has_role(r.oid, c.relowner, 'MEMBER')
             ) AS besitzt
      FROM pg_catalog.pg_roles r
      WHERE r.rolname IN (current_user, session_user)`;
    if (befunde.length === 0) throw new TenantFehler('Laufzeitrolle nicht ermittelbar.');
    for (const b of befunde) {
      if (b.umgeht || b.besitzt) {
        // Rollenname ist kein Geheimnis und hilft beim Betrieb; keine URL, kein Passwort.
        throw new TenantFehler(
          `Laufzeitverbindung abgewiesen: Rolle „${b.rolle}" ist Superuser, hat BYPASSRLS oder besitzt Tabellen. DATABASE_URL muss die Rolle ${k.laufzeitRolle} verwenden.`,
        );
      }
    }
  }

  async function stelleLaufzeitRolleSicher(client: PrismaClient): Promise<void> {
    if (geprueft.has(client)) return;
    await pruefeLaufzeitRolle(client); // wirft bei jedem Aufruf erneut, nie zwischengespeichert
    geprueft.add(client);
  }

  /**
   * Prüft die Laufzeitverbindung (`DATABASE_URL`) beim Start des Dienstes, damit
   * er gar nicht erst Anfragen annimmt, wenn die Rolle RLS umgehen könnte (fail
   * closed). `mitTenant` prüft unabhängig davon vor der ersten Nutzung.
   */
  async function pruefeLaufzeitverbindung(): Promise<void> {
    await stelleLaufzeitRolleSicher(laufzeitClient());
  }

  /**
   * Prüft den Laufzeitpool mit `SELECT 1` (Health, ohne Tenant und ohne einen
   * Client herauszugeben). Wird keine Verbindung rechtzeitig frei, zählt die
   * letzte Antwort der Datenbank: Unter bloßer Überlast kommen Verbindungen
   * laufend zurück, spätestens nach dem Transaktionslimit und einer letzten
   * Anweisung; bleibt das länger aus, ist der Pool blockiert (`LaufzeitpoolFehler`).
   */
  async function pruefeLaufzeitpool(
    opts: {
      /** Wartezeit auf die Antwort in ms (Standard 1 000). */
      wartezeitMs?: number;
      /** So lange darf die letzte Antwort zurückliegen, in ms. */
      hoechsteStilleMs?: number;
      /** Nur für Tests: andere Verbindung als `DATABASE_URL`. */
      client?: PrismaClient;
    } = {},
  ): Promise<void> {
    const client = opts.client ?? laufzeitClient();
    const antwort = client.$queryRaw`SELECT 1`.then(() => true);
    let timer: NodeJS.Timeout | undefined;
    const frist = new Promise<false>((r) => {
      timer = setTimeout(() => r(false), opts.wartezeitMs ?? 1_000);
    });
    try {
      if (await Promise.race([antwort, frist])) return;
    } finally {
      clearTimeout(timer);
    }
    antwort.catch(() => undefined); // endet später, das Ergebnis zählt nicht mehr
    const stille = performance.now() - (letzteAntwort.get(client)?.() ?? -Infinity);
    if (stille > (opts.hoechsteStilleMs ?? TRANSAKTION_MS + ANWEISUNG_MAX_MS)) {
      throw new LaufzeitpoolFehler();
    }
  }

  /**
   * Prüft vor dem Commit, dass Tenant (und Akteur) noch genau die von
   * `mitTenant` gesetzten Werte sind (RT-02). Sonst Log-Eintrag ohne Details und
   * `TenantFehler` – die Transaktion wird zurückgerollt, das Ergebnis des
   * Callbacks verlässt `mitTenant` nicht.
   */
  async function pruefeKontextUnveraendert(
    tx: Tx,
    tenant: string,
    akteur: Required<Akteur> | null,
  ): Promise<void> {
    if (!akteurK) {
      const [zeile] = await tx.$queryRaw<{ wert: string | null }[]>`
        SELECT pg_catalog.current_setting(${k.tenantEinstellung}, true) AS wert`;
      if (zeile?.wert !== tenant) {
        meldeKontextVeraendert();
        throw new TenantFehler('Tenant-Kontext wurde in der Transaktion verändert.');
      }
      return;
    }
    const e = akteurK.einstellungen;
    const [stand] = await tx.$queryRaw<KontextStand[]>`
      SELECT pg_catalog.current_setting(${k.tenantEinstellung}, true) AS tenant,
             pg_catalog.current_setting(${e.id}, true) AS id,
             pg_catalog.current_setting(${e.art}, true) AS art,
             pg_catalog.current_setting(${e.leitung}, true) AS leitung`;
    const ok =
      stand?.tenant === tenant &&
      (akteur === null
        ? leer(stand.id) && leer(stand.art) && leer(stand.leitung)
        : stand.id === akteur.id &&
          stand.art === akteur.art &&
          stand.leitung === (akteur.leitung ? 'on' : 'off'));
    if (!ok) {
      meldeKontextVeraendert();
      throw new TenantFehler('Tenant- oder Akteur-Kontext wurde in der Transaktion verändert.');
    }
  }

  /**
   * Führt `fn` in einer Transaktion im Kontext des Tenants (und optional des
   * Akteurs) aus – die einzige Stelle, die diese Einstellungen setzt. Lesen wie
   * Schreiben einer Anfrage laufen vollständig in genau einer solchen
   * Transaktion (ADR 0001 §4). `fn` darf `tx` nicht über das Ende hinaus halten.
   * Hat `fn` den Kontext umgesetzt, wird zurückgerollt (`TenantFehler`). Wartet
   * eine Anweisung zu lange auf eine Sperre oder dauert zu lange, bricht die
   * Datenbank sie ab (`zeitlimits`); wird kein Platz (`Poolgrenzen`) oder keine
   * Verbindung frei oder läuft das Transaktionslimit ab, wirft `mitTenant`
   * `ZeitlimitFehler`. Ein Aufruf aus einer offenen Transaktion heraus wartet
   * nicht auf einen Platz: Der könnte an ihr selbst hängen. Sind sie und
   * jede äußere beendet, wartet er wie jeder andere.
   */
  async function mitTenant<T>(
    tenantId: string,
    fn: (tx: Tx) => Promise<T>,
    opts: TenantOptionen = {},
  ): Promise<T> {
    const tenant = pruefeTenantId(tenantId);
    const akteur = opts.akteur === undefined ? null : pruefeAkteur(opts.akteur);
    const teilId = opts.teilId === undefined ? null : pruefeTeilId(opts.teilId);
    const grenzen = zeitlimits(opts);
    const client = opts.client ?? laufzeitClient();
    await stelleLaufzeitRolleSicher(client);
    const aussen = anmeldungen.getStore();
    const anmeldung: Anmeldung = {
      tenant,
      teil: teilId && `${tenant}|${teilId}`,
      frist: performance.now() + grenzen.verbindung,
      limit: grenzen.transaktion,
      stand: { offen: false },
      // Nur die Stände, nicht die Aufrufe selbst: So bleibt kein beendeter Aufruf erreichbar.
      aeussere: aussen ? [aussen.stand, ...aussen.aeussere].filter((s) => s.offen) : [],
      begonnen: null,
    };
    const transaktion = () =>
      client.$transaction(
        async (tx) => {
          anmeldung.begonnen = performance.now();
          // is_local = true: gilt nur bis zum Ende dieser Transaktion, nie für die
          // Poolverbindung danach.
          if (akteurK) {
            const e = akteurK.einstellungen;
            await tx.$executeRaw`
              SELECT pg_catalog.set_config(${k.tenantEinstellung}, ${tenant}, true),
                     pg_catalog.set_config(${e.id}, ${akteur?.id ?? ''}, true),
                     pg_catalog.set_config(${e.art}, ${akteur?.art ?? ''}, true),
                     pg_catalog.set_config(${e.leitung}, ${akteur === null ? '' : akteur.leitung ? 'on' : 'off'}, true),
                     pg_catalog.set_config('lock_timeout', ${`${grenzen.sperre}ms`}, true),
                     pg_catalog.set_config('statement_timeout', ${`${grenzen.anweisung}ms`}, true)`;
          } else {
            await tx.$executeRaw`
              SELECT pg_catalog.set_config(${k.tenantEinstellung}, ${tenant}, true),
                     pg_catalog.set_config('lock_timeout', ${`${grenzen.sperre}ms`}, true),
                     pg_catalog.set_config('statement_timeout', ${`${grenzen.anweisung}ms`}, true)`;
          }
          const ergebnis = await fn(tx);
          // RT-02: vor dem Commit, im selben Zug wie die Änderungen von `fn`.
          await pruefeKontextUnveraendert(tx, tenant, akteur);
          return ergebnis;
        },
        {
          timeout: grenzen.transaktion,
          maxWait: grenzen.verbindung,
          ...(opts.isolationLevel ? { isolationLevel: opts.isolationLevel } : {}),
        },
      );
    try {
      return await anmeldungen.run(anmeldung, transaktion);
    } catch (e) {
      const { begonnen } = anmeldung;
      const laeuftSeitMs = begonnen === null ? null : performance.now() - begonnen;
      throw transaktionsZeitlimit(e, laeuftSeitMs, grenzen.transaktion) ?? e;
    }
  }

  /**
   * Tenant der laufenden Transaktion (kanonisch, aus der Datenbank gelesen, wie
   * RLS ihn sieht). Wirft, wenn kein gültiger Kontext gesetzt ist.
   */
  async function aktuellerTenant(tx: Tx): Promise<string> {
    const tenant = await k.liesTenant(tx);
    if (!tenant) throw new TenantFehler('Kein Tenant-Kontext gesetzt.');
    return pruefeTenantId(tenant);
  }

  /** Akteur der laufenden Transaktion (aus der Datenbank gelesen) oder `null`. */
  async function aktuellerAkteur(tx: Tx): Promise<Required<Akteur> | null> {
    if (!akteurK) return null;
    const zeile = await akteurK.lies(tx);
    if (!zeile?.id || !zeile.art) return null;
    return pruefeAkteur({ id: zeile.id, art: zeile.art, leitung: zeile.leitung });
  }

  /**
   * 64-Bit-Schlüssel für Advisory-Locks je Tenant und Bereich (ADR 0001 §4,
   * TS-08), optional zusätzlich je Teilschlüssel (fibu: Mandant):
   * verschiedene Tenants und Teile sperren sich nicht gegenseitig.
   */
  function sperrSchluessel(bereich: string, tenantId: string, teilId?: string): bigint {
    const teil = teilId === undefined ? '' : `|${pruefeTeilId(teilId)}`;
    const digest = createHash('sha256')
      .update(`${k.praefix}|${bereich}|${pruefeTenantId(tenantId)}${teil}`)
      .digest();
    return digest.readBigInt64BE(0);
  }

  /**
   * Transaktionsgebundene Sperre je Tenant und Bereich (z. B. `audit`,
   * Nummernkreise), optional je Teilschlüssel. Der Tenant kommt aus dem
   * Kontext, nicht vom Aufrufer.
   */
  async function tenantSperre(tx: Tx, bereich: string, teilId?: string): Promise<string> {
    const tenant = await aktuellerTenant(tx);
    const schluessel = sperrSchluessel(bereich, tenant, teilId);
    await tx.$executeRaw`SELECT pg_catalog.pg_advisory_xact_lock(${schluessel}::bigint)`;
    return tenant;
  }

  return {
    erzeugeClient,
    mitTenant,
    aktuellerTenant,
    aktuellerAkteur,
    pruefeAkteur,
    pruefeLaufzeitRolle,
    pruefeLaufzeitverbindung,
    pruefeLaufzeitpool,
    sperrSchluessel,
    tenantSperre,
  };
}
