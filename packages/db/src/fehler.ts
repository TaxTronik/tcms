// =============================================================================
// Datenbankfehler wegen ungültiger Eingaben (RT4-T-08, Befund 50). PostgreSQL
// weist ab, was keine gültige Zeichenkette bzw. kein Kalendertag ist:
//
//   22021  character_not_in_repertoire   NUL in TEXT („invalid byte sequence 0x00")
//   22P05  untranslatable_character      `\u0000` in JSONB
//   22P02  invalid_text_representation   ungültiges JSON (einzelnes Surrogat),
//                                         ungültige UUID u. a.
//   22007  invalid_datetime_format       kein Datum
//   22008  datetime_field_overflow       Datum außerhalb des Kalenders (Jahr 0000)
//
// Der Vertrag weist solche Eingaben vorher ab (Text-Basisregel, `datum.ts`); bleibt eine
// Lücke, antwortet der Dienst `400 UNGUELTIG` statt `500 INTERN`. Gelesen
// werden nur die Codes (Prisma mit adapter-pg: `meta.driverAdapterError.cause`,
// `pg` direkt: `code`), nie Meldungen oder Details – sie enthalten Eingabewerte.
// =============================================================================

export const EINGABE_FEHLERCODES = ['22P05', '22021', '22P02', '22007', '22008'] as const;
export type EingabeFehlercode = (typeof EINGABE_FEHLERCODES)[number];

const NICHT_SPEICHERBAR = 'Die Eingabe enthält Zeichen, die nicht gespeichert werden können.';
const KEIN_DATUM = 'Die Eingabe enthält ein ungültiges Datum.';
/** Meldung je Code für Dienst und Dienstkern; nennt nie einen Eingabewert. */
export const EINGABE_MELDUNG: Readonly<Record<EingabeFehlercode, string>> = {
  '22021': NICHT_SPEICHERBAR,
  '22P05': NICHT_SPEICHERBAR,
  '22P02': NICHT_SPEICHERBAR,
  '22007': KEIN_DATUM,
  '22008': KEIN_DATUM,
};

/**
 * Zeitlimits der Transaktion (`mitTenant`, Befund 33). SQLSTATE der Datenbank:
 *
 *   55P03  lock_not_available   `lock_timeout`: zu lange auf eine Sperre gewartet
 *   57014  query_canceled       `statement_timeout`: Anweisung zu lange gelaufen
 *
 * und die Zeitlimits von Prisma, die `mitTenant` als `ZeitlimitFehler` meldet:
 *
 *   POOL_WARTEZEIT           keine Verbindung innerhalb von `maxWaitMs` frei
 *                            (Überlast); die Transaktion hat nie begonnen
 *   TRANSAKTION_ABGELAUFEN   `timeoutMs` überschritten; Prisma hat zurückgerollt
 *
 * In allen Fällen ist nichts geändert. Dienst und Dienstkern antworten darauf
 * `503 ZEITLIMIT` (wiederholbar) statt `500 INTERN`; ins Log nur der Code.
 */
export const ZEITLIMIT_FEHLERCODES = [
  '55P03',
  '57014',
  'POOL_WARTEZEIT',
  'TRANSAKTION_ABGELAUFEN',
] as const;
export type ZeitlimitFehlercode = (typeof ZEITLIMIT_FEHLERCODES)[number];

/** Meldung zu jedem Zeitlimit für Dienst und Dienstkern. */
export const ZEITLIMIT_MELDUNG =
  'Die Anfrage konnte nicht rechtzeitig bearbeitet werden. Bitte erneut versuchen.';

/** Zeitlimit von Prisma, von `mitTenant` aus P2028 abgeleitet (`transaktionsZeitlimit`). */
export class ZeitlimitFehler extends Error {
  constructor(
    readonly code: Extract<ZeitlimitFehlercode, 'POOL_WARTEZEIT' | 'TRANSAKTION_ABGELAUFEN'>,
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
 */
export function transaktionsZeitlimit(
  e: unknown,
  laeuftSeitMs: number | null,
  limitMs: number,
): ZeitlimitFehler | null {
  const f = e as { code?: unknown; meta?: { timeout?: unknown } } | null | undefined;
  if (f?.code !== 'P2028') return null;
  if (laeuftSeitMs === null) return new ZeitlimitFehler('POOL_WARTEZEIT', e);
  if (typeof f.meta?.timeout === 'number' || laeuftSeitMs >= limitMs) {
    return new ZeitlimitFehler('TRANSAKTION_ABGELAUFEN', e);
  }
  return null;
}

/**
 * Erster Code aus `codes` in `code`/`originalCode` des Fehlers und seiner
 * Ursachen (`meta`, `driverAdapterError`, `cause`; höchstens fünf Ebenen).
 */
function sucheCode<C extends string>(e: unknown, codes: readonly C[]): C | null {
  const passt = (c: unknown): c is C => typeof c === 'string' && codes.includes(c as C);
  const gesehen = new Set<object>();
  const suche = (x: unknown, tiefe: number): C | null => {
    if (!x || typeof x !== 'object' || tiefe > 5 || gesehen.has(x)) return null;
    gesehen.add(x);
    const o = x as Record<string, unknown>;
    if (passt(o['originalCode'])) return o['originalCode'];
    if (passt(o['code'])) return o['code'];
    for (const k of ['meta', 'driverAdapterError', 'cause']) {
      const r = suche(o[k], tiefe + 1);
      if (r) return r;
    }
    return null;
  };
  return suche(e, 0);
}

/** Code eines Datenbankfehlers wegen ungültiger Eingabe, sonst `null`. */
export function eingabeFehlercode(e: unknown): EingabeFehlercode | null {
  return sucheCode(e, EINGABE_FEHLERCODES);
}

/** Code eines Zeitlimits (Sperre, Anweisung, Verbindung, Transaktion), sonst `null`. */
export function zeitlimitFehlercode(e: unknown): ZeitlimitFehlercode | null {
  return sucheCode(e, ZEITLIMIT_FEHLERCODES);
}

// =============================================================================
// Gleichzeitige Änderungen (TS-05, Befund 92). Die Datenbank weist ab, wenn
// zwei Transaktionen sich in die Quere kommen:
//
//   23505  unique_violation        eindeutiger Schlüssel (Prisma: P2002)
//   40001  serialization_failure   Schreibkonflikt (Prisma: P2034)
//   40P01  deadlock_detected       Verklemmung; Prisma 7 mit adapter-pg kennt
//                                   dafür keinen eigenen Code (P2039 bei
//                                   Modellabfragen, P2010 bei Raw-SQL), der
//                                   SQLSTATE steht nur in
//                                   `meta.driverAdapterError.cause.originalCode`
//
// Gelesen werden wie oben nur die Codes, mit derselben Suchstrecke.
// =============================================================================

export const KONFLIKT_FEHLERCODES = ['23505', '40001', '40P01'] as const;
export type KonfliktFehlercode = (typeof KONFLIKT_FEHLERCODES)[number];

/** Prisma-Codes, die genau einem SQLSTATE entsprechen. */
const PRISMA_KONFLIKT: Readonly<Record<string, KonfliktFehlercode>> = {
  P2002: '23505',
  P2034: '40001',
};

function alsKonfliktCode(c: unknown): KonfliktFehlercode | null {
  if (typeof c !== 'string') return null;
  if ((KONFLIKT_FEHLERCODES as readonly string[]).includes(c)) return c as KonfliktFehlercode;
  return Object.hasOwn(PRISMA_KONFLIKT, c) ? PRISMA_KONFLIKT[c]! : null;
}

/**
 * SQLSTATE einer gleichzeitigen Änderung (Eindeutigkeit, Serialisierung,
 * Verklemmung), sonst `null`. Sucht wie `eingabeFehlercode` in
 * `code`/`originalCode` des Fehlers und seiner Ursachen (`meta`,
 * `driverAdapterError`, `cause`; höchstens fünf Ebenen); Prisma-Codes P2002
 * und P2034 zählen als 23505 bzw. 40001.
 */
export function konfliktFehlercode(e: unknown): KonfliktFehlercode | null {
  const gesehen = new Set<object>();
  const suche = (x: unknown, tiefe: number): KonfliktFehlercode | null => {
    if (!x || typeof x !== 'object' || tiefe > 5 || gesehen.has(x)) return null;
    gesehen.add(x);
    const o = x as Record<string, unknown>;
    const direkt = alsKonfliktCode(o['originalCode']) ?? alsKonfliktCode(o['code']);
    if (direkt) return direkt;
    for (const k of ['meta', 'driverAdapterError', 'cause']) {
      const r = suche(o[k], tiefe + 1);
      if (r) return r;
    }
    return null;
  };
  return suche(e, 0);
}
