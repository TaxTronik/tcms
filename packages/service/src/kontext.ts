// =============================================================================
// Dienstkontext (ADR 0001 §2): Jede Fachoperation und jeder Lader ist eine
// Funktion `(ctx, eingabe)`. `ctx` bündelt die Transaktion des Tenants, den
// geprüften Akteur, die Uhr und die Ports zur Umgebung. Dienst (apps/api) und
// Demo-Oberfläche (apps/web) unterscheiden sich nur in den Ports.
// =============================================================================

import {
  AkteurNameSchema,
  DienstFehler,
  type Akteur,
  type PersonAkteur,
  type SystemAkteur,
} from '@tcms/contract';
import type { CodeSchluessel } from './bereiche/programm-beschreibung/code';
import { alsKonflikt } from './kern/konflikt';
import {
  EINGABE_MELDUNG,
  eingabeFehlercode,
  mitTenant,
  pruefeTenantId,
  ZEITLIMIT_MELDUNG,
  zeitlimitFehlercode,
  type TenantOptionen,
  type Tx,
} from '@tcms/db';

/**
 * „Heute" und „jetzt" für fachliche Werte (Fälligkeiten, Stichtage,
 * Zeitstempel in Fachobjekten). Audit-Zeitstempel sind davon unabhängig immer
 * die echte Zeit (`schreibeAudit`).
 */
export interface Uhr {
  jetzt(): Date;
  /** Kalendertag als `YYYY-MM-DD`. */
  heute(): string;
}

// Zeitzone und Kalendertag (Europe/Berlin): eine Implementierung in
// `@tcms/domain` (kalender.ts) für „heute", Stichtagsgrenzen und die Einordnung
// von Zeitpunkten.
import { kalendertag } from '@tcms/domain';
export { kalendertag, ZEITZONE } from '@tcms/domain';

/** Echte Uhr des Dienstes. `TCMS_DEMO_TODAY` wirkt hier nie (ADR 0001 §7). */
export const echteUhr: Uhr = {
  jetzt: () => new Date(),
  heute: () => kalendertag(new Date()),
};

/**
 * Anzeigenamen zu Personen-IDs der kanzleikonsole. Der Dienst löst keine Namen
 * auf (die kanzleikonsole rendert sie); die Demo nutzt eine statische Liste.
 */
export interface PersonenVerzeichnis {
  namen(ids: readonly string[]): Promise<Map<string, string>>;
}

/** Verzeichnis des Dienstes: kennt keine Namen. */
export const keinPersonenVerzeichnis: PersonenVerzeichnis = {
  namen: async () => new Map(),
};

/** Verweis auf einen Nachweis, wie ihn das Tax-CMS speichert (ADR 0001 §6). */
export interface NachweisVerweis {
  dokumentId: string;
  dateiname: string;
  mime: string;
  groesse: number;
  /** SHA-256 des Inhalts, hex, Kleinbuchstaben. */
  sha256: string;
}

export type NachweisEingang =
  | { art: 'VERWEIS'; verweis: NachweisVerweis }
  | { art: 'DATEI'; dateiname: string; mime: string; inhalt: Uint8Array };

/** Nimmt Nachweise an und liefert den zu speichernden Verweis. */
export interface NachweisAblage {
  annehmen(eingang: NachweisEingang): Promise<NachweisVerweis>;
}

/**
 * Kontext der Fachoperationen für Personen. Der Akteur ist immer eine Person
 * (Kanzleiperson oder Mandantenkontakt): Ein Systemakteur erhält nie einen
 * `DienstKontext` (`personAkteur`, `imDienst`), damit keine Fachoperation
 * und keine Rechteprüfung für Personen ihn je sieht (ADR 0001 §3.2).
 */
export interface DienstKontext {
  tx: Tx;
  akteur: PersonAkteur;
  uhr: Uhr;
  personen: PersonenVerzeichnis;
  ablage: NachweisAblage;
  /** Bricht lange Lesevorgänge ab, deren Ergebnis niemand mehr abwartet; wirft seinen Grund. */
  abbruch?: AbortSignal;
  /**
   * Schlüsselbund der Bestätigungscodes (`TCMS_CODE_SCHLUESSEL`, Hinweis H5).
   * Nur Operationen, die Codes ausstellen oder prüfen, brauchen ihn; fehlt er
   * dort, brechen sie ab (fail closed, `brauchtCodeSchluessel`).
   */
  codes?: CodeSchluessel;
}

export type DienstPorts = Pick<DienstKontext, 'uhr' | 'personen' | 'ablage' | 'codes'>;

/**
 * Kontext der Systemoperationen (Stufe 4: Nachrichten abholen und Zustellung
 * melden). Nur der Systemakteur; keine Namensauflösung und keine Ablage, weil
 * Systemoperationen weder Personen anzeigen noch Nachweise annehmen. Jede
 * Systemoperation prüft die Art zusätzlich selbst (fail closed).
 */
export interface SystemKontext {
  tx: Tx;
  akteur: SystemAkteur;
  uhr: Uhr;
  /** Schlüsselbund der Bestätigungscodes (Prüfen offener Code-Nachrichten beim Abruf). */
  codes?: CodeSchluessel;
}

export type SystemPorts = Pick<SystemKontext, 'uhr' | 'codes'>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function uuid(wert: unknown): string {
  if (typeof wert !== 'string' || !UUID.test(wert)) throw new DienstFehler('NICHT_AUTHENTIFIZIERT');
  return wert.toLowerCase();
}

/**
 * Kanonische, unveränderliche Kopie eines Akteurs: alle IDs als UUID in
 * Kleinbuchstaben. Ohne diese Normalisierung könnte dieselbe Person in zwei
 * Schreibweisen als „zweite Person" gelten (Vier-Augen, AGENTS.md Regel 4).
 * Ungültige IDs: `NICHT_AUTHENTIFIZIERT` ohne Detail. Der Name folgt derselben
 * Regel wie der Claim `nam` (`AkteurNameSchema`: getrimmt, 1–200 Zeichen, keine
 * Steuer-, Richtungs- oder unsichtbaren Zeichen, kein einzelnes Surrogat), auch
 * für Akteure, die nicht aus einer Bestätigung stammen (Demo).
 */
export function normalisiereAkteur(a: Akteur): Akteur {
  // Unbekannte oder fehlende Art: nicht authentifiziert (fail closed).
  if (!a || typeof a !== 'object') throw new DienstFehler('NICHT_AUTHENTIFIZIERT');
  const geprueft = AkteurNameSchema.safeParse(a.name);
  if (!geprueft.success) throw new DienstFehler('NICHT_AUTHENTIFIZIERT');
  const name = geprueft.data;
  if (a.art === 'KANZLEI') {
    return Object.freeze({
      art: 'KANZLEI',
      tenantId: pruefeTenantIdOderFehler(a.tenantId),
      id: uuid(a.id),
      name,
      istAdmin: a.istAdmin === true,
      istBerufstraeger: a.istBerufstraeger === true,
      mandant: a.mandant
        ? Object.freeze({
            id: uuid(a.mandant.id),
            zustaendigBerufstraeger: a.mandant.zustaendigBerufstraeger === true,
            hauptbearbeitung: a.mandant.hauptbearbeitung === true,
          })
        : null,
    });
  }
  if (a.art === 'MANDANT') {
    return Object.freeze({
      art: 'MANDANT',
      tenantId: pruefeTenantIdOderFehler(a.tenantId),
      id: uuid(a.id),
      name,
      mandantId: uuid(a.mandantId),
    });
  }
  if (a.art === 'SYSTEM') {
    // Nur die Felder des Systemakteurs: keine Rollen, kein Mandantenbezug.
    return Object.freeze({
      art: 'SYSTEM',
      tenantId: pruefeTenantIdOderFehler(a.tenantId),
      id: uuid(a.id),
      name,
    });
  }
  throw new DienstFehler('NICHT_AUTHENTIFIZIERT');
}

/**
 * Normalisierter Akteur einer Fachoperation für Personen. Ein Systemakteur
 * erhält `NICHT_GEFUNDEN` wie ein unbekannter Pfad (kein Hinweis auf Inhalte,
 * ADR 0001 §3.4): Er darf ausschließlich die Systemoperationen
 * (`SystemKontext`), nie eine Operation für Personen.
 */
export function personAkteur(a: Akteur): PersonAkteur {
  const n = normalisiereAkteur(a);
  if (n.art !== 'KANZLEI' && n.art !== 'MANDANT') throw new DienstFehler('NICHT_GEFUNDEN');
  return n;
}

/** Normalisierter Systemakteur; jede Person erhält `NICHT_GEFUNDEN` (ADR 0001 §3.4). */
export function systemAkteur(a: Akteur): SystemAkteur {
  const n = normalisiereAkteur(a);
  if (n.art !== 'SYSTEM') throw new DienstFehler('NICHT_GEFUNDEN');
  return n;
}

function pruefeTenantIdOderFehler(id: unknown): string {
  try {
    return pruefeTenantId(id);
  } catch {
    throw new DienstFehler('NICHT_AUTHENTIFIZIERT');
  }
}

/**
 * Datenbankfehler wegen ungültiger Eingabe (`eingabeFehlercode`: 22P05, 22021,
 * 22P02, 22007, 22008) als `UNGUELTIG` statt als roher Fehler (sonst `500 INTERN`);
 * alle anderen Fehler unverändert. Die Transaktion ist dann schon
 * zurückgerollt; die Meldung nennt keine Werte.
 */
export function alsEingabefehler(e: unknown): unknown {
  if (e instanceof DienstFehler) return e;
  const code = eingabeFehlercode(e);
  return code ? new DienstFehler('UNGUELTIG', EINGABE_MELDUNG[code]) : e;
}

/**
 * Zeitlimit der Datenbank (`zeitlimitFehlercode`: Sperre, Anweisung, Verbindung,
 * Transaktion; alle aus `mitTenant`) als `ZEITLIMIT` statt als roher Fehler
 * (sonst `500 INTERN`); alle anderen Fehler unverändert. Die Transaktion hat
 * nie begonnen oder ist zurückgerollt; die Meldung nennt keine Interna.
 */
export function alsZeitlimit(e: unknown): unknown {
  if (e instanceof DienstFehler) return e;
  return zeitlimitFehlercode(e) ? new DienstFehler('ZEITLIMIT', ZEITLIMIT_MELDUNG) : e;
}

/** Datenbankfehler, die der Dienstkern selbst abbildet (Eingabe, Zeitlimit, Konflikt). */
const alsDienstfehler = (e: unknown): unknown => alsKonflikt(alsZeitlimit(alsEingabefehler(e)));

const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/**
 * Optionen der Transaktion eines Akteurs: Mit Bezug auf einen Mandanten zählt sie zu dessen
 * Plätzen (`Poolgrenzen.jeTeil`), damit ein Mandant nicht alle Plätze der Kanzlei belegt.
 * Kein Zugriffsschutz; den Zugang prüfen `pruefeZugang` und die Rechtefunktionen.
 *
 * Die Nil-UUID ist als `cli.id` vertragsgültig, bezeichnet aber keinen Mandanten: nicht
 * gefunden, statt dass `mitTenant` sie erst als ungültigen Teil abweist (`500 INTERN`).
 */
export function plaetzeVon(akteur: Akteur): Pick<TenantOptionen, 'teilId'> {
  const teilId =
    akteur.art === 'MANDANT'
      ? akteur.mandantId
      : akteur.art === 'KANZLEI'
        ? akteur.mandant?.id
        : undefined;
  if (teilId === NIL_UUID) throw new DienstFehler('NICHT_GEFUNDEN');
  return teilId === undefined ? {} : { teilId };
}

/**
 * Führt `fn` in genau einer Transaktion im Tenant des Akteurs aus (ADR 0001
 * §4). Der Tenant kommt ausschließlich aus dem Akteur, nie aus der Eingabe.
 */
export async function imDienst<T>(
  akteur: Akteur,
  ports: DienstPorts,
  fn: (ctx: DienstKontext) => Promise<T>,
  opts?: TenantOptionen,
): Promise<T> {
  // Vor der Transaktion: Ein Systemakteur öffnet für Personenoperationen keine.
  const a = personAkteur(akteur);
  try {
    return await mitTenant(a.tenantId, (tx) => fn({ tx, akteur: a, ...ports }), {
      ...plaetzeVon(a),
      ...opts,
    });
  } catch (e) {
    throw alsDienstfehler(e);
  }
}

/**
 * Wie `imDienst` für Systemoperationen: genau eine Transaktion im Tenant des
 * Systemakteurs; jede Person erhält `NICHT_GEFUNDEN`, bevor eine Transaktion
 * geöffnet wird.
 */
export async function imSystemdienst<T>(
  akteur: Akteur,
  ports: SystemPorts,
  fn: (ctx: SystemKontext) => Promise<T>,
  opts?: TenantOptionen,
): Promise<T> {
  const a = systemAkteur(akteur);
  try {
    return await mitTenant(a.tenantId, (tx) => fn({ tx, akteur: a, ...ports }), opts);
  } catch (e) {
    throw alsDienstfehler(e);
  }
}
