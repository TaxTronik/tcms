// =============================================================================
// Rückrechnung zum Stichtag (`?stand=YYYY-MM-DD`): Feststellungen, Maßnahmen,
// Ereignisse und Folgen tragen in der Datenbank nur ihren heutigen Zustand.
// Was zum Stichtag galt, folgt aus ihren Zeitpunkten und den Audit-Einträgen
// nach dem Stichtag. Eine Regel für den Tax-CMS-Kontext, die Listen und die
// Details (bisher rechneten Kontext und Listen nur einen Teil zurück, der
// Maßnahmenfilter des Kontexts war wirkungslos).
//
// Audit-Zeitstempel sind echte Zeit, fachliche Zeitpunkte folgen der Uhr
// (`auditGrenze`, kern/zeit.ts): Im aktuellen Stand gibt es keine späteren
// Einträge, die Rückrechnung ändert dort nichts.
// =============================================================================

import type { Tx } from '@tcms/db';
import {
  AUSWIRKUNG_LABEL,
  FESTSTELLUNG_STATUS_LABEL,
  KLASSE_RANG,
  P153_LABEL,
  type Auswirkung,
  type FeststellungStatus,
  type Klasse,
  type MassnahmeZurNachkontrolle,
  type Paragraph153Entscheidung,
} from '@tcms/domain';
import { leseKalendertag } from './zeit';

/** Audit-Eintrag nach dem Stichtag (nur, was die Rückrechnung liest). */
export interface SpaeterEintrag {
  aktion: string;
  objektId: string;
  detail: Record<string, unknown>;
}

/** Spätere Einträge je Objekt-ID, aufsteigend nach Position. */
export type SpaetereEintraege = ReadonlyMap<string, readonly SpaeterEintrag[]>;

export const KEINE_SPAETEREN: SpaetereEintraege = new Map();

/** Audit-Eintrag bis zum Stichtag: Beleg für einen später überschriebenen Zustand. */
export interface FruehererEintrag extends SpaeterEintrag {
  actorId: string | null;
  at: Date;
}

/** Frühere Einträge je Objekt-ID, aufsteigend nach Position. */
export type FruehereEintraege = ReadonlyMap<string, readonly FruehererEintrag[]>;

export const KEINE_FRUEHEREN: FruehereEintraege = new Map();

/** Fortsetzung des Wirksamkeitszeitraums; das Detail nennt `bisher` und `neu` als Kalendertag. */
export const ZEITRAUM_FORTGESETZT = 'tcms.programm.zeitraum_fortgesetzt';

/**
 * Aktionen, die einen Zustand ändern, den die Zeile nicht mit Zeitpunkt trägt. Eine neue Aktion
 * gehört hierher oder mit Grund in `rueckrechnung-aktionen.test.ts`.
 */
export const AKTIONEN = [
  'tcms.feststellung.status',
  'tcms.feststellung.wuerdigung',
  'tcms.feststellung.p153_entschieden',
  'tcms.feststellung.verwerfen_beantragt',
  'tcms.feststellung.verwerfen_abgelehnt',
  'tcms.feststellung.verwerfen_bestaetigt',
  'tcms.feststellung.nachkontrolle',
  'tcms.feststellung.vertraulich',
  'tcms.ereignis.abgeschlossen',
  'tcms.ereignis.verwerfen_beantragt',
  'tcms.ereignis.verwerfen_bestaetigt',
  'tcms.ereignis.verwerfen_abgelehnt',
  'tcms.ereignis.folge_hinzugefuegt',
  'tcms.ereignis.folge_angelegt',
  'tcms.ereignis.folge_verworfen',
  ZEITRAUM_FORTGESETZT,
  'tcms.ereignis.folge_erledigt',
  'tcms.ereignis.erledigt',
  'tcms.risiko.neu_bewertet',
  'tcms.risiko.bewertung_bestaetigt',
  'tcms.risiko.zur_freigabe',
  'tcms.risiko.freigegeben',
  'tcms.risiko.zurueckgewiesen',
  'tcms.risiko.aufgenommen',
  'tcms.kontrolle.neu_geplant',
  'tcms.ziele.freigabe_angefordert',
  'tcms.beschreibung.review_angefordert',
  'tcms.beschreibung.review_zurueckgewiesen',
  'tcms.beschreibung.freigabe_zurueckgezogen',
  'tcms.beschreibung.abgeloest',
];

/**
 * Spätere Einträge, die den Zustand davor nicht selbst nennen, und die Aktionen, deren
 * Einträge bis zum Stichtag ihn belegen – am selben Objekt oder an Objekten eines Typs, die
 * der spätere Eintrag nicht nennt.
 */
const BELEGE: readonly {
  spaeter: ReadonlySet<string>;
  fehlt: (detail: Record<string, unknown>) => boolean;
  frueher: readonly string[];
  objektTyp?: string;
}[] = [
  // Altbestand ohne `freigabeVorher` (rueckrechnung-risiken.ts).
  {
    spaeter: new Set([
      'tcms.risiko.neu_bewertet',
      'tcms.risiko.freigegeben',
      'tcms.risiko.zurueckgewiesen',
    ]),
    fehlt: (d) => !('freigabeVorher' in d),
    frueher: ['tcms.risiko.zur_freigabe', 'tcms.risiko.freigegeben'],
  },
  // Die Aufnahme überschreibt den Grund des abgelehnten Vorschlags.
  {
    spaeter: new Set(['tcms.risiko.aufgenommen']),
    fehlt: (d) => d['vorher'] === 'ABGELEHNT',
    frueher: ['tcms.risiko.abgelehnt'],
  },
  // Altbestand: Die neue Nachkontrolle nannte die ersetzte nicht (`nachkontrolleZumStand`).
  {
    spaeter: new Set(['tcms.feststellung.nachkontrolle']),
    fehlt: (d) => !('vorher' in d),
    frueher: ['tcms.feststellung.nachkontrolle'],
  },
  // Der Abschluss leert einen offenen Verwerfen-Antrag, ohne dessen Begründung zu nennen.
  {
    spaeter: new Set(['tcms.ereignis.abgeschlossen', 'tcms.ereignis.erledigt']),
    fehlt: () => true,
    frueher: ['tcms.ereignis.verwerfen_beantragt', 'tcms.ereignis.verwerfen_abgelehnt'],
  },
  // Altbestand: Das Verwerfen nannte nur die Zahl der verworfenen Folgen.
  {
    spaeter: new Set(['tcms.ereignis.verwerfen_bestaetigt']),
    fehlt: (d) => !Array.isArray(d['folgen']) && d['folgenVerworfen'] !== 0,
    frueher: ['tcms.ereignis.folge_angelegt', 'tcms.ereignis.folge_verworfen'],
    objektTyp: 'EreignisFolge',
  },
  // Altbestand ohne `review` (rueckrechnung-programm.ts).
  {
    spaeter: new Set(['tcms.beschreibung.review_zurueckgewiesen']),
    fehlt: (d) => !('review' in d),
    frueher: ['tcms.beschreibung.review_angefordert', 'tcms.beschreibung.review_abgeschlossen'],
  },
];

/** Audit-Detail als Objekt; jede andere Form gilt als leer. */
function detailVon(z: { detail: unknown }): Record<string, unknown> {
  return typeof z.detail === 'object' && z.detail !== null && !Array.isArray(z.detail)
    ? (z.detail as Record<string, unknown>)
    : {};
}

function jeObjekt<E extends { objektId: string }>(eintraege: readonly E[]): Map<string, E[]> {
  const je = new Map<string, E[]>();
  for (const e of eintraege) {
    const bisher = je.get(e.objektId);
    if (bisher) bisher.push(e);
    else je.set(e.objektId, [e]);
  }
  return je;
}

/**
 * Audit-Einträge der Programme nach `auditEnde` (Ende des Stichtags), nur im
 * historischen Stand; im aktuellen Stand ohne Abfrage leer.
 */
export async function ladeSpaetereEintraege(
  tx: Tx,
  programmIds: readonly string[],
  zeit: { historisch: boolean; auditEnde: Date },
  objekte?: { typ: string; ids: readonly string[] },
): Promise<SpaetereEintraege> {
  if (!zeit.historisch || programmIds.length === 0 || objekte?.ids.length === 0)
    return KEINE_SPAETEREN;
  const zeilen = await tx.auditEvent.findMany({
    where: {
      programmId: { in: [...programmIds] },
      ...(objekte ? { objektTyp: objekte.typ, objektId: { in: [...objekte.ids] } } : {}),
      aktion: { in: AKTIONEN },
      at: { gt: zeit.auditEnde },
    },
    orderBy: { pos: 'asc' },
    select: { aktion: true, objektId: true, detail: true },
  });
  return jeObjekt(
    zeilen.map((z) => ({ aktion: z.aktion, objektId: z.objektId, detail: detailVon(z) })),
  );
}

/**
 * Belege bis zum Stichtag für spätere Einträge, die den Zustand davor nicht selbst nennen
 * (`BELEGE`): eine gebündelte Abfrage, und nur, wenn es solche Einträge gibt.
 */
export async function ladeFruehereEintraege(
  tx: Tx,
  programmIds: readonly string[],
  zeit: { auditEnde: Date },
  spaeter: SpaetereEintraege,
): Promise<FruehereEintraege> {
  const alle = [...spaeter.values()].flat();
  const gesucht = BELEGE.flatMap((b) => {
    const ids = new Set(
      alle.filter((e) => b.spaeter.has(e.aktion) && b.fehlt(e.detail)).map((e) => e.objektId),
    );
    if (ids.size === 0) return [];
    const wo = b.objektTyp ? { objektTyp: b.objektTyp } : { objektId: { in: [...ids] } };
    return [{ aktion: { in: [...b.frueher] }, ...wo }];
  });
  if (gesucht.length === 0) return KEINE_FRUEHEREN;
  const zeilen = await tx.auditEvent.findMany({
    where: { programmId: { in: [...programmIds] }, at: { lte: zeit.auditEnde }, OR: gesucht },
    orderBy: { pos: 'asc' },
    select: { aktion: true, objektId: true, detail: true, actorId: true, at: true },
  });
  return jeObjekt(zeilen.map((z) => ({ ...z, detail: detailVon(z) })));
}

// ---------------------------------------------------------------------------
// Programm
// ---------------------------------------------------------------------------

/** Ende des Wirksamkeitszeitraums zum Stichtag: Die erste spätere Fortsetzung nennt das damalige. */
export function wirksamBisZumStand(
  wirksamBis: Date | null,
  spaeter: readonly SpaeterEintrag[],
): Date | null {
  const bisher = spaeter.find((e) => e.aktion === ZEITRAUM_FORTGESETZT)?.detail['bisher'];
  return (typeof bisher === 'string' ? leseKalendertag(bisher) : null) ?? wirksamBis;
}

// ---------------------------------------------------------------------------
// Maßnahmen
// ---------------------------------------------------------------------------

interface MassnahmeZeit {
  createdAt: Date;
  status: 'OFFEN' | 'ERLEDIGT';
  erledigtAm: Date | null;
  frist: Date;
}

/** Zum Stichtag erledigt: erledigt mit Zeitpunkt bis zum Ende des Stichtags. */
export function massnahmeErledigtAm(
  m: Omit<MassnahmeZeit, 'createdAt' | 'frist'>,
  ende: Date,
): boolean {
  return (
    m.status === 'ERLEDIGT' && m.erledigtAm != null && m.erledigtAm.getTime() <= ende.getTime()
  );
}

/**
 * Maßnahmen zum Stichtag: später angelegte fehlen, später erledigte sind offen;
 * dazu die älteste Frist der offenen. Kennzahlen (offen, gesamt, Frist) und
 * Zeilen rechnen über dieselbe Menge.
 */
export function massnahmenZumStand<M extends MassnahmeZeit>(
  liste: readonly M[],
  ende: Date,
): { bestand: M[]; offen: M[]; aeltesteFrist: Date | null } {
  const bestand = liste.filter((m) => m.createdAt.getTime() <= ende.getTime());
  const offen = bestand.filter((m) => !massnahmeErledigtAm(m, ende));
  const fristen = offen.map((m) => m.frist.getTime()).sort((a, b) => a - b);
  return { bestand, offen, aeltesteFrist: fristen.length ? new Date(fristen[0]!) : null };
}

/** Maßnahmen, wie sie eine Nachkontrolle belegen muss (`nachkontrolleLage`), zum Stichtag. */
export function massnahmenZurNachkontrolle(
  liste: readonly Omit<MassnahmeZeit, 'frist'>[],
  ende: Date,
): MassnahmeZurNachkontrolle[] {
  return liste
    .filter((m) => m.createdAt.getTime() <= ende.getTime())
    .map((m) => ({
      angelegtAm: m.createdAt,
      erledigtAm: massnahmeErledigtAm(m, ende) ? m.erledigtAm : null,
    }));
}

// ---------------------------------------------------------------------------
// Feststellungen
// ---------------------------------------------------------------------------

interface Wuerdigung {
  schwere: Klasse;
  auswirkung: Auswirkung;
  ursache: string | null;
}

/** Betroffene Erklärungen tragen kein Erfassungsdatum, ihr Anlage-Audit nennt die ID. */
export function spaeterErklaerteIds(
  eintraege: readonly { aktion: string; detail: unknown }[],
): Set<string> {
  const ids = new Set<string>();
  for (const e of eintraege) {
    if (e.aktion !== 'tcms.feststellung.erklaerung' || !e.detail || typeof e.detail !== 'object')
      continue;
    const id = (e.detail as Record<string, unknown>)['erklaerungId'];
    if (typeof id === 'string') ids.add(id);
  }
  return ids;
}

/** Die erste spätere Änderung nennt den vollständigen Stand vor der Änderung. */
export function wuerdigungZumStand(f: Wuerdigung, spaeter: readonly SpaeterEintrag[]): Wuerdigung {
  const vorher = spaeter.find((a) => a.aktion === 'tcms.feststellung.wuerdigung')?.detail['vorher'];
  if (!vorher || typeof vorher !== 'object') return f;
  const { schwere, auswirkung, ursache } = vorher as Record<string, unknown>;
  if (
    typeof schwere !== 'string' ||
    !Object.hasOwn(KLASSE_RANG, schwere) ||
    typeof auswirkung !== 'string' ||
    !Object.hasOwn(AUSWIRKUNG_LABEL, auswirkung) ||
    (typeof ursache !== 'string' && ursache !== null)
  )
    return f;
  return { schwere: schwere as Klasse, auswirkung: auswirkung as Auswirkung, ursache };
}

/** Je verknüpfte Nachkontrollen (Durchführungs-IDs), jüngste zuerst; `eintraege` aufsteigend. */
export function verknuepfteNachkontrollen(
  f: { nachkontrolleId: string | null },
  eintraege: readonly SpaeterEintrag[],
): string[] {
  const ids = eintraege
    .filter((e) => e.aktion === 'tcms.feststellung.nachkontrolle')
    .flatMap((e) => [e.detail['vorher'], e.detail['durchfuehrungId']]);
  return [...new Set([...ids, f.nachkontrolleId].reverse())].filter(
    (id): id is string => typeof id === 'string',
  );
}

/**
 * Nachkontrolle zum Stichtag: die jüngste je verknüpfte, die es damals schon gab (`gabEs`).
 * Eine neue überschreibt die Verknüpfung; ihr Eintrag nennt die ersetzte (`vorher`), im
 * Altbestand nennt sie der Eintrag ihrer eigenen Anlage (`BELEGE`).
 */
export function nachkontrolleZumStand(
  f: { nachkontrolleId: string | null },
  eintraege: readonly SpaeterEintrag[],
  gabEs: (id: string) => boolean,
): string | null {
  return verknuepfteNachkontrollen(f, eintraege).find(gabEs) ?? null;
}

/** Kennzeichen „vertraulich“ zum Stichtag: Der erste spätere Wechsel nennt das Gegenteil. */
export function vertraulichZumStand(
  f: { vertraulich: boolean },
  spaeter: readonly SpaeterEintrag[],
): boolean {
  const wechsel = spaeter.find((e) => e.aktion === 'tcms.feststellung.vertraulich');
  return wechsel ? wechsel.detail['vertraulich'] !== true : f.vertraulich;
}

/**
 * Zugriffsschutz einer Feststellung: vertraulich heute oder zum Stichtag. Ein früher Stichtag
 * legt nie frei, was heute geschützt ist.
 */
export function vertraulichGeschuetzt(
  f: { vertraulich: boolean },
  spaeter: readonly SpaeterEintrag[],
): boolean {
  return f.vertraulich || vertraulichZumStand(f, spaeter);
}

/** Eine später überschriebene Klärungsentscheidung bleibt für frühere Stichtage sichtbar. */
export function p153EntscheidungZumStand(
  f: { p153Entscheidung: Paragraph153Entscheidung | null; p153EntschiedenAm: Date | null },
  spaeter: readonly SpaeterEintrag[],
  ende: Date,
): Paragraph153Entscheidung | null {
  if (p153EntschiedenAm(f, ende)) return f.p153Entscheidung;
  const vorher = spaeter.find((a) => a.aktion === 'tcms.feststellung.p153_entschieden')?.detail[
    'vorher'
  ];
  return typeof vorher === 'string' && Object.hasOwn(P153_LABEL, vorher)
    ? (vorher as Paragraph153Entscheidung)
    : null;
}

/**
 * Status einer Feststellung zum Stichtag: der Ausgangsstatus (`von`) des
 * ersten protokollierten Statuswechsels oder Verwerfens nach dem Stichtag;
 * ohne solchen Eintrag eine später geschlossene als „Nachkontrolle“.
 */
export function feststellungsStatusZumStand(
  f: { status: FeststellungStatus; geschlossenAm: Date | null },
  spaeter: readonly SpaeterEintrag[],
  ende: Date,
): FeststellungStatus {
  const erster = spaeter.find(
    (e) =>
      e.aktion === 'tcms.feststellung.status' ||
      e.aktion === 'tcms.feststellung.verwerfen_bestaetigt',
  );
  const von = erster?.detail['von'];
  if (typeof von === 'string' && von in FESTSTELLUNG_STATUS_LABEL) return von as FeststellungStatus;
  if (
    f.status === 'GESCHLOSSEN' &&
    f.geschlossenAm != null &&
    f.geschlossenAm.getTime() > ende.getTime()
  )
    return 'NACHKONTROLLE';
  return f.status;
}

/** Antrag auf Verwerfen einer Feststellung. */
export interface VerwerfenAntrag {
  begruendung: string;
  beantragtVon: string;
  bestaetigtVon: string | null;
  /** Kennung für die Bestätigung; leer, wenn das Audit sie nicht nennt (Altbestand). */
  antragId: string;
}

/**
 * Antrag auf Verwerfen einer Feststellung zum Stichtag aus dem ersten späteren Eintrag dazu:
 * später beantragt → keiner; später abgelehnt oder zurückgezogen → der abgelehnte (aus dem
 * Eintrag); später bestätigt → der heutige, noch unbestätigt; sonst der heutige.
 */
export function verwerfenAntragZumStand(
  f: {
    verwerfenBegruendung: string | null;
    verwerfenBeantragtVon: string | null;
    verwerfenBestaetigtVon: string | null;
    verwerfenAntragId: string;
  },
  spaeter: readonly SpaeterEintrag[],
): VerwerfenAntrag | null {
  const erster = spaeter.find((x) => x.aktion.startsWith('tcms.feststellung.verwerfen_'));
  if (erster?.aktion === 'tcms.feststellung.verwerfen_beantragt') return null;
  if (erster?.aktion === 'tcms.feststellung.verwerfen_abgelehnt') {
    const { begruendung, beantragtVon, antragId } = erster.detail;
    return typeof begruendung === 'string' && typeof beantragtVon === 'string'
      ? {
          begruendung,
          beantragtVon,
          bestaetigtVon: null,
          antragId: typeof antragId === 'string' ? antragId : '',
        }
      : null;
  }
  return f.verwerfenBeantragtVon && f.verwerfenBegruendung
    ? {
        begruendung: f.verwerfenBegruendung,
        beantragtVon: f.verwerfenBeantragtVon,
        bestaetigtVon: erster ? null : f.verwerfenBestaetigtVon,
        antragId: f.verwerfenAntragId,
      }
    : null;
}

/** §-153-Würdigung zum Stichtag entschieden (Entscheidung mit Zeitpunkt bis zum Stichtag). */
export function p153EntschiedenAm(
  f: { p153Entscheidung: string | null; p153EntschiedenAm: Date | null },
  ende: Date,
): boolean {
  return (
    f.p153Entscheidung != null &&
    f.p153EntschiedenAm != null &&
    f.p153EntschiedenAm.getTime() <= ende.getTime()
  );
}

/** §-153-Würdigung offen: Auswirkung nicht ausgeschlossen, nicht entschieden, nicht verworfen. */
export function p153OffenAm(
  f: { auswirkung: 'JA' | 'NEIN' | 'UNKLAR' },
  entschieden: boolean,
  statusAmStand: FeststellungStatus,
): boolean {
  return (
    (f.auswirkung === 'JA' || f.auswirkung === 'UNKLAR') &&
    !entschieden &&
    statusAmStand !== 'VERWORFEN'
  );
}

// ---------------------------------------------------------------------------
// Ereignisse und Folgen
// ---------------------------------------------------------------------------

type EreignisStatus = 'NEU' | 'IN_TRIAGE' | 'ERLEDIGT' | 'VERWORFEN';

export interface EreignisZumStand {
  status: EreignisStatus;
  triagiertVon: string | null;
  triagiertAm: Date | null;
  /** Begründung des zum Stichtag offenen bzw. bestätigten Verwerfen-Antrags. */
  verwerfenBegruendung: string | null;
}

const VERWERFEN_AKTIONEN = new Set([
  'tcms.ereignis.verwerfen_beantragt',
  'tcms.ereignis.verwerfen_abgelehnt',
  'tcms.ereignis.verwerfen_bestaetigt',
  'tcms.ereignis.abgeschlossen',
  'tcms.ereignis.erledigt',
]);
/** Abschluss von Hand bzw. durch die Neubewertung; beide leeren einen offenen Antrag. */
const ABSCHLUSS_AKTIONEN = new Set(['tcms.ereignis.abgeschlossen', 'tcms.ereignis.erledigt']);

/**
 * Ereignis zum Stichtag: erst nach dem Stichtag triagiert → neu (ohne Triage);
 * nach dem Stichtag abgeschlossen oder verworfen → in Triage. Der
 * Verwerfen-Antrag zum Stichtag folgt aus dem ersten späteren Eintrag dazu:
 * später beantragt → keiner; später abgelehnt → der abgelehnte (Begründung
 * aus dem Eintrag); später bestätigt → der heutige; später abgeschlossen oder
 * durch Neubewertung erledigt (leert den Antrag) → der jüngste Antrag bis zum
 * Stichtag (`frueher`), sofern er nicht abgelehnt wurde.
 */
export function ereignisZumStand(
  e: EreignisZumStand,
  spaeter: readonly SpaeterEintrag[],
  ende: Date,
  frueher: readonly FruehererEintrag[] = [],
): EreignisZumStand {
  const neu = e.triagiertAm != null && e.triagiertAm.getTime() > ende.getTime();
  const abschluss = spaeter.some(
    (x) => ABSCHLUSS_AKTIONEN.has(x.aktion) || x.aktion === 'tcms.ereignis.verwerfen_bestaetigt',
  );
  const status: EreignisStatus = neu
    ? 'NEU'
    : abschluss && (e.status === 'ERLEDIGT' || e.status === 'VERWORFEN')
      ? 'IN_TRIAGE'
      : e.status;
  const erster = spaeter.find((x) => VERWERFEN_AKTIONEN.has(x.aktion));
  let verwerfenBegruendung = e.verwerfenBegruendung;
  const begruendungAus = (x: SpaeterEintrag | undefined) => {
    const b = x?.detail['begruendung'];
    return typeof b === 'string' ? b : null;
  };
  if (erster?.aktion === 'tcms.ereignis.verwerfen_abgelehnt') {
    verwerfenBegruendung = begruendungAus(erster);
  } else if (erster && ABSCHLUSS_AKTIONEN.has(erster.aktion)) {
    const antrag = frueher.filter((x) => VERWERFEN_AKTIONEN.has(x.aktion)).at(-1);
    verwerfenBegruendung =
      antrag?.aktion === 'tcms.ereignis.verwerfen_beantragt' ? begruendungAus(antrag) : null;
  } else if (erster && erster.aktion !== 'tcms.ereignis.verwerfen_bestaetigt') {
    verwerfenBegruendung = null;
  }
  return {
    status,
    triagiertVon: neu ? null : e.triagiertVon,
    triagiertAm: neu ? null : e.triagiertAm,
    verwerfenBegruendung,
  };
}

type FolgeStatus = 'VORGESCHLAGEN' | 'ANGELEGT' | 'ERLEDIGT' | 'VERWORFEN';

/** Spätere Einträge des Ereignisses und Einträge der Folge bis zum Stichtag. */
export interface FolgeUmfeld {
  ereignis: readonly SpaeterEintrag[];
  frueher: readonly FruehererEintrag[];
}
const OHNE_UMFELD: FolgeUmfeld = { ereignis: [], frueher: [] };

/** Angabe eines Ereignis-Eintrags zu einer Folge (`folgen: [{ id, … }]`). */
function angabeZurFolge(x: SpaeterEintrag, folgeId: string): Record<string, unknown> | undefined {
  const folgen = x.detail['folgen'];
  if (!Array.isArray(folgen)) return undefined;
  return folgen.map((f) => detailVon({ detail: f })).find((f) => f['id'] === folgeId);
}

/**
 * Folge zum Stichtag (`null`: erst nach dem Stichtag hinzugefügt). Status aus
 * den späteren Schritten zurückgerechnet: später verworfen → der Status davor
 * (`vorher`), später erledigt → angelegt, später angelegt → vorgeschlagen; das
 * verknüpfte Objekt nur, wenn die Folge zum Stichtag angelegt war. Zwei Schritte
 * stehen am Ereignis (`umfeld`): Das Verwerfen verwirft seine offenen Folgen, die
 * Neubewertung erledigt die Folge und überschreibt ihr Objekt. Altbestand ohne
 * Angabe je Folge: verworfen → der Status aus den Einträgen bis zum Stichtag,
 * überschriebenes Objekt → unbekannt (`null`), nie das spätere.
 */
export function folgeZumStand(
  f: {
    id: string;
    art: string;
    ziel: string | null;
    status: FolgeStatus;
    erledigtAm: Date | null;
    objektId: string | null;
  },
  spaeter: readonly SpaeterEintrag[],
  ende: Date,
  umfeld: FolgeUmfeld = OHNE_UMFELD,
): { status: FolgeStatus; objektId: string | null } | null {
  if (spaeter.some((x) => x.aktion === 'tcms.ereignis.folge_hinzugefuegt')) return null;
  const angelegtSpaeter = spaeter.some((x) => x.aktion === 'tcms.ereignis.folge_angelegt');
  let { status, objektId } = f;
  if (status === 'VERWORFEN') status = vorVerwerfen(f.id, spaeter, umfeld);
  if (status === 'ERLEDIGT' && f.erledigtAm && f.erledigtAm.getTime() > ende.getTime()) {
    status = 'ANGELEGT';
    objektId = objektVorErledigung(f, umfeld);
  }
  if ((status === 'ANGELEGT' || status === 'ERLEDIGT') && angelegtSpaeter) status = 'VORGESCHLAGEN';
  return { status, objektId: status === 'VORGESCHLAGEN' ? null : objektId };
}

/** Zuständigkeit und Frist zum Stand: Eine Folge erhält sie erst mit dem Anlegen. */
export function zuweisungZumStand<Z, F>(
  status: FolgeStatus,
  f: { zustaendig: Z; frist: F },
): { zustaendig: Z | null; frist: F | null } {
  return status === 'VORGESCHLAGEN'
    ? { zustaendig: null, frist: null }
    : { zustaendig: f.zustaendig, frist: f.frist };
}

/** Status einer heute verworfenen Folge vor dem späteren Verwerfen (sonst: verworfen). */
function vorVerwerfen(
  folgeId: string,
  spaeter: readonly SpaeterEintrag[],
  { ereignis, frueher }: FolgeUmfeld,
): FolgeStatus {
  const alsOffen = (vorher: unknown): FolgeStatus =>
    vorher === 'ANGELEGT' ? 'ANGELEGT' : 'VORGESCHLAGEN';
  const einzeln = spaeter.filter((x) => x.aktion === 'tcms.ereignis.folge_verworfen').at(-1);
  if (einzeln) return alsOffen(einzeln.detail['vorher']);
  const mitEreignis = ereignis.find((x) => x.aktion === 'tcms.ereignis.verwerfen_bestaetigt');
  if (!mitEreignis) return 'VERWORFEN';
  const angabe = angabeZurFolge(mitEreignis, folgeId);
  if (angabe) return alsOffen(angabe['vorher']);
  if (Array.isArray(mitEreignis.detail['folgen'])) return 'VERWORFEN';
  const letzter = frueher.filter((x) => x.aktion.startsWith('tcms.ereignis.folge_')).at(-1)?.aktion;
  if (letzter === 'tcms.ereignis.folge_verworfen') return 'VERWORFEN';
  return letzter === 'tcms.ereignis.folge_angelegt' ? 'ANGELEGT' : 'VORGESCHLAGEN';
}

/** Verknüpftes Objekt vor der Erledigung; nur die Neubewertung überschreibt es. */
function objektVorErledigung(
  f: { id: string; art: string; ziel: string | null; objektId: string | null },
  { ereignis }: FolgeUmfeld,
): string | null {
  for (const x of ereignis) {
    if (x.aktion !== 'tcms.ereignis.folge_erledigt') continue;
    const angabe = angabeZurFolge(x, f.id);
    if (angabe) return typeof angabe['objektId'] === 'string' ? angabe['objektId'] : null;
    const altbestand = !Array.isArray(x.detail['folgen']);
    if (altbestand && x.detail['folge'] === f.art && x.detail['ziel'] === f.ziel) return null;
  }
  return f.objektId;
}
