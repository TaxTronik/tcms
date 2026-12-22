// =============================================================================
// Gemeinsame Bausteine des Bereichs „feststellungen-ereignisse": Eingabeprüfung,
// Rechte-Grundprüfung, Zeilensperren (TS-05), ISO-Abbildung, Namen und die
// beiden Anlage-Helfer, die mehrere Wege teilen (Feststellung anlegen mit
// TS-04, außerplanmäßige Durchführung).
// =============================================================================

import { DienstFehler } from '@tcms/contract';
import type { Tx } from '@tcms/db';
import { kalenderjahr, kalendertagVon } from '@tcms/domain';
import { kanonisch, sha256 } from '@tcms/domain/audit';
import { mitAudit, type Protokoll } from '../../audit';
import type { DienstKontext } from '../../kontext';
import { alsKonflikt as alsDbKonflikt, istDbKonflikt } from '../../kern/konflikt';
import { naechsteFeststellungsnummer } from '../../kern/nummern';
import { auditGrenze, heuteDatum, leseStand, tagesende } from '../../kern/zeit';
import { auswirkungBeimAnlegen, kannLesen, type Auswirkung } from '../../rechte';

// ---------------------------------------------------------------------------
// Meldungen (für Nutzer; ohne interne Details)
// ---------------------------------------------------------------------------

export { EINGABE_UNGUELTIG, pruefeEingabe as pruefe } from '../../kern/eingabe';
export const KEIN_RECHT = 'Dieser Schritt ist zuständigen Personen vorbehalten.';
export const NUR_BERUFSTRAEGER = 'Dieser Schritt ist Berufsträger:innen vorbehalten.';
export const VERTRAULICH = 'Diese Feststellung ist vertraulich und nur für Beteiligte zugänglich.';
export const KEIN_PROGRAMM = 'Für diesen Mandanten ist noch kein Tax-CMS eingerichtet.';
export const ZWEITE_PERSON = 'Die Bestätigung muss durch eine zweite Person erfolgen.';
export const GEAENDERT = 'Der Stand hat sich zwischenzeitlich geändert. Bitte neu laden.';

// ---------------------------------------------------------------------------
// Gesehener Stand (TS-05)
// ---------------------------------------------------------------------------

/** Merkmal der gespeicherten Würdigungsangaben (Detail → `bisher` beim Ändern). */
export function wuerdigungMerkmal(f: {
  schwere: string;
  auswirkung: string;
  ursache: string | null;
}): string {
  return sha256(kanonisch({ schwere: f.schwere, auswirkung: f.auswirkung, ursache: f.ursache }));
}

// ---------------------------------------------------------------------------
// Änderung mit Protokoll; Unique-Verletzung und Schreibkonflikt → KONFLIKT
// ---------------------------------------------------------------------------

/**
 * Unique-Verletzung, Serialisierungsfehler oder Verklemmung der Datenbank?
 * Die eine Abbildung aus dem Kern (`kern/konflikt.ts`, Befund 92).
 */
export function istSchreibkonflikt(e: unknown): boolean {
  return istDbKonflikt(e);
}

/** Übersetzt einen Datenbankkonflikt in `KONFLIKT` (TS-05), sonst unverändert. */
export function alsKonflikt(e: unknown): unknown {
  return alsDbKonflikt(e, GEAENDERT);
}

/**
 * `mitAudit` des Bereichs: wie `mitAudit`, aber eine Verletzung eindeutiger
 * Schlüssel (Nummernkreise, Wiedervorlagen) oder ein Schreibkonflikt wird
 * zu `KONFLIKT` statt zu einem internen Fehler. Die Transaktion rollt in
 * jedem Fall zurück, weil der Fehler weitergeworfen wird.
 */
export async function aendere<T>(
  ctx: DienstKontext,
  fn: Parameters<typeof mitAudit<T>>[1],
): Promise<T> {
  try {
    return await mitAudit(ctx, fn);
  } catch (e) {
    throw alsKonflikt(e);
  }
}

// ---------------------------------------------------------------------------
// Rechte-Grundprüfung
// ---------------------------------------------------------------------------

/**
 * Staff-Bereich (S10–S12): Kanzleiperson mit bestätigtem Bezug zu genau diesem
 * Mandanten (`kannLesen`, TS-03). Mandantenkontakte lesen und handeln hier
 * nicht (nur über die Portal-Endpunkte). Sonst `NICHT_GEFUNDEN`, ohne Hinweis
 * auf die Existenz.
 */
export function pruefeKanzleiZugriff(ctx: DienstKontext, mandantId: string): void {
  if (ctx.akteur.art !== 'KANZLEI' || !kannLesen(ctx.akteur, mandantId)) {
    throw new DienstFehler('NICHT_GEFUNDEN');
  }
}

/**
 * Mandant im Tenant des Akteurs vorhanden (RLS: ein Mandant eines anderen
 * Tenants ist unsichtbar)? Sonst `NICHT_GEFUNDEN` – vor jeder Rechteprüfung,
 * die `NICHT_BERECHTIGT` ergeben könnte (kein Existenz-Orakel).
 */
export async function pruefeMandant(tx: Tx, mandantId: string): Promise<void> {
  const m = await tx.mandant.findFirst({ where: { id: mandantId }, select: { id: true } });
  if (!m) throw new DienstFehler('NICHT_GEFUNDEN');
}

/** Programm des Mandanten (höchstens eines je Mandant, TS-05) oder null. */
export async function programmVon(tx: Tx, mandantId: string): Promise<{ id: string } | null> {
  return tx.tcmsProgramm.findFirst({
    where: { mandantId },
    orderBy: { createdAt: 'desc' },
    select: { id: true },
  });
}

/**
 * Kopf jedes Lesers: Kanzleizugriff, dann der Stichtag. `ende` begrenzt fachliche
 * Zeitpunkte, `auditEnde` die Audit-Einträge (echte Zeit, `kern/zeit.ts`).
 */
export function lesezugriff(ctx: DienstKontext, e: { mandantId: string; stand?: string }) {
  const mandantId = e.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  const heute = heuteDatum(ctx.uhr);
  const { stand, historisch } = leseStand(e.stand, heute);
  return {
    mandantId,
    stand,
    historisch,
    ende: tagesende(stand),
    auditEnde: auditGrenze(stand, heute),
    kopf: { stand: isoTag(stand), historisch },
  };
}

/** Wie `lesezugriff`, dazu der Mandant im Tenant und sein Programm (Listen, Länder). */
export async function listenzugriff(ctx: DienstKontext, e: { mandantId: string; stand?: string }) {
  const zugriff = lesezugriff(ctx, e);
  await pruefeMandant(ctx.tx, zugriff.mandantId);
  return { ...zugriff, programm: await programmVon(ctx.tx, zugriff.mandantId) };
}

// ---------------------------------------------------------------------------
// Zeilensperren (TS-05): Prüfung und Änderung in derselben Transaktion
// ---------------------------------------------------------------------------

/**
 * Sperrt eine Feststellung des Mandanten (`FOR UPDATE`) und prüft dabei die
 * Zugehörigkeit zum Programm dieses Mandanten. Fremder Mandant, fremder
 * Tenant (RLS) und unbekannte ID: `NICHT_GEFUNDEN`.
 */
export async function sperreFeststellung(
  tx: Tx,
  mandantId: string,
  feststellungId: string,
): Promise<void> {
  const zeilen = await tx.$queryRaw<{ id: string }[]>`
    SELECT f.id FROM "Feststellung" f
    JOIN "TcmsProgramm" p ON p.tenant_id = f.tenant_id AND p.id = f."programmId"
    WHERE f.id = ${feststellungId} AND p."mandantId" = ${mandantId}::uuid
    FOR UPDATE OF f`;
  if (zeilen.length !== 1) throw new DienstFehler('NICHT_GEFUNDEN');
}

/** Sperrt ein Ereignis des Mandanten (`FOR UPDATE`), sonst `NICHT_GEFUNDEN`. */
export async function sperreEreignis(tx: Tx, mandantId: string, ereignisId: string): Promise<void> {
  const zeilen = await tx.$queryRaw<{ id: string }[]>`
    SELECT e.id FROM "Ereignis" e
    JOIN "TcmsProgramm" p ON p.tenant_id = e.tenant_id AND p.id = e."programmId"
    WHERE e.id = ${ereignisId} AND p."mandantId" = ${mandantId}::uuid
    FOR UPDATE OF e`;
  if (zeilen.length !== 1) throw new DienstFehler('NICHT_GEFUNDEN');
}

/**
 * Sperrt eine Maßnahme des Mandanten und liefert die ID ihrer Feststellung.
 * Die Feststellung wird zuerst gesperrt (gleiche Reihenfolge wie alle anderen
 * Operationen an Feststellungen: keine Verklemmung).
 */
export async function sperreMassnahme(
  tx: Tx,
  mandantId: string,
  massnahmeId: string,
): Promise<string> {
  const ziel = await tx.$queryRaw<{ feststellungId: string }[]>`
    SELECT m."feststellungId" FROM "Massnahme" m
    JOIN "Feststellung" f ON f.tenant_id = m.tenant_id AND f.id = m."feststellungId"
    JOIN "TcmsProgramm" p ON p.tenant_id = f.tenant_id AND p.id = f."programmId"
    WHERE m.id = ${massnahmeId} AND p."mandantId" = ${mandantId}::uuid`;
  const feststellungId = ziel[0]?.feststellungId;
  if (ziel.length !== 1 || !feststellungId) throw new DienstFehler('NICHT_GEFUNDEN');
  await sperreFeststellung(tx, mandantId, feststellungId);
  const zeilen = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Massnahme" WHERE id = ${massnahmeId} AND "feststellungId" = ${feststellungId}
    FOR UPDATE`;
  if (zeilen.length !== 1) throw new DienstFehler('NICHT_GEFUNDEN');
  return feststellungId;
}

/**
 * Hält die Programmzeile bis zum Ende der Transaktion fest (`FOR KEY SHARE`,
 * wie die Fremdschlüsselprüfung eines INSERT). Wer unter dem Programm Zeilen
 * anlegt und dafür einen Nummernkreis sperrt, nimmt diese Sperre vorher: So
 * gilt überall Programm → Nummernkreis (TS-05), und eine Operation, die das
 * Programm `FOR NO KEY UPDATE` hält und danach eine Nummer zieht (Profiländerung,
 * Länder-Monitor), verklemmt sich nicht mit einer Meldung. Unbekannt →
 * `NICHT_GEFUNDEN`.
 */
export async function halteProgramm(tx: Tx, programmId: string): Promise<void> {
  const zeilen = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "TcmsProgramm" WHERE id = ${programmId} FOR KEY SHARE`;
  if (zeilen.length !== 1) throw new DienstFehler('NICHT_GEFUNDEN');
}

/**
 * Wie `halteProgramm`, über den Mandanten; liefert die Programm-ID. Ohne
 * Programm schlicht `NICHT_GEFUNDEN` (die Operation fände ihr Objekt ohnehin
 * nicht; kein Hinweis auf den Mandanten).
 */
export async function halteProgrammDes(tx: Tx, mandantId: string): Promise<string> {
  const zeilen = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "TcmsProgramm" WHERE "mandantId" = ${mandantId}::uuid FOR KEY SHARE`;
  const id = zeilen[0]?.id;
  if (zeilen.length !== 1 || !id) throw new DienstFehler('NICHT_GEFUNDEN');
  return id;
}

/**
 * Sperrt das Programm des Mandanten (serialisiert z. B. Länderstände je
 * Programm). FOR NO KEY UPDATE (Sperrordnung, AGENTS.md TS-05): Das Anlegen
 * eines Ereignisses mit Nummernkreis-Lock wartet in seiner FK-Prüfung nicht
 * auf diese Sperre (keine Verklemmung Programm ↔ `nummer.ereignis`).
 */
export async function sperreProgramm(tx: Tx, mandantId: string): Promise<string> {
  const zeilen = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "TcmsProgramm" WHERE "mandantId" = ${mandantId}::uuid FOR NO KEY UPDATE`;
  const id = zeilen[0]?.id;
  if (zeilen.length !== 1 || !id) throw new DienstFehler('NICHT_GEFUNDEN', KEIN_PROGRAMM);
  return id;
}

// ---------------------------------------------------------------------------
// Abbildung (JSON, ADR 0001 §7)
// ---------------------------------------------------------------------------

/** Kalendertag (DATE-Spalte, UTC-Mitternacht) als `YYYY-MM-DD`. */
export function isoTag(d: Date): string {
  return d.toISOString().slice(0, 10);
}
export function isoTagOderNull(d: Date | null | undefined): string | null {
  return d ? isoTag(d) : null;
}
export function isoZeit(d: Date): string {
  return d.toISOString();
}
export function isoZeitOderNull(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}
/** `YYYY-MM-DD` als Date auf UTC-Mitternacht. */
export function alsTag(iso: string): Date {
  return new Date(`${iso}T00:00:00Z`);
}

const TAG_MS = 86_400_000;
/** Höchstens so viele Tage nach heute liegt eine Frist oder Fälligkeit (Tippfehler wie 2062). */
export const MAX_FRIST_TAGE = 5 * 366;

export const FRIST_ZU_WEIT = 'Das Datum liegt zu weit in der Zukunft (höchstens fünf Jahre).';

/**
 * Frist oder Fälligkeit im Fenster [heute, heute + `MAX_FRIST_TAGE`]: nicht in
 * der Vergangenheit und nicht beliebig weit in der Zukunft (sonst würde sie nie
 * fällig, etwa nach einem Tippfehler). Liefert den Grund oder null.
 */
export function fristFehler(tag: Date, heute: Date, vergangen: string): string | null {
  if (tag.getTime() < heute.getTime()) return vergangen;
  if (tag.getTime() > heute.getTime() + MAX_FRIST_TAGE * TAG_MS) return FRIST_ZU_WEIT;
  return null;
}

/** Wie `fristFehler`, aber als `UNGUELTIG` mit Feldfehler. */
export function pruefeFrist(tag: Date, heute: Date, feld: string, vergangen: string): void {
  const text = fristFehler(tag, heute, vergangen);
  if (text) throw new DienstFehler('UNGUELTIG', text, { [feld]: [text] });
}

/** Ein Ereignis liegt höchstens zwei Jahre vor oder nach heute (Kanzlei wie Portal). */
export const EREIGNIS_DATUM_TAGE = 730;

/** Datum eines Ereignisses im Fenster heute ± `EREIGNIS_DATUM_TAGE`, sonst `UNGUELTIG`. */
export function pruefeEreignisDatum(datum: Date, heute: Date, text: string): void {
  if (Math.abs(datum.getTime() - heute.getTime()) > EREIGNIS_DATUM_TAGE * TAG_MS) {
    throw new DienstFehler('UNGUELTIG', text, { datum: [text] });
  }
}

/** Anzeigenamen über den Port (im Dienst leer, ADR 0001 §5) als sortierte Liste. */
export async function namenListe(
  ctx: DienstKontext,
  ids: Iterable<string | null | undefined>,
): Promise<{ id: string; name: string }[]> {
  const eindeutig = [...new Set([...ids].filter((x): x is string => !!x))].sort();
  if (eindeutig.length === 0) return [];
  const namen = await ctx.personen.namen(eindeutig);
  return eindeutig.flatMap((id) => {
    const name = namen.get(id);
    return name ? [{ id, name }] : [];
  });
}

/** Text-Wert aus einem Audit-Detail. */
export function text(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v);
}

// ---------------------------------------------------------------------------
// Feststellung anlegen – einziger Weg für alle Quellen (TS-04)
// ---------------------------------------------------------------------------

export interface NeueFeststellung {
  mandantId: string;
  programmId: string;
  titel: string;
  sachverhalt: string;
  quelle: 'KONTROLLE' | 'EREIGNIS' | 'STICHPROBE' | 'HINWEIS' | 'AUSSENPRUEFUNG';
  quelleText: string;
  durchfuehrungId?: string | null;
  ereignisId?: string | null;
  klasse: 'DESIGNMANGEL' | 'DURCHFUEHRUNGSMANGEL' | 'STEUERLICHER_FEHLER' | 'HINWEIS';
  schwere: 'GERING' | 'MITTEL' | 'HOCH' | 'KRITISCH';
  /** Vom Aufrufer angegebene steuerliche Auswirkung (wirkt als „NEIN" nur mit `kannWuerdigen`). */
  auswirkung: Auswirkung;
  risikoIds?: readonly string[];
  /** Zusätzliche Angaben für das Audit-Detail (z. B. Quelle, Durchführung). */
  detail?: Record<string, unknown>;
}

export interface AngelegteFeststellung {
  id: string;
  nummer: string;
  auswirkung: Auswirkung;
  auswirkungHerabgestuft: boolean;
  protokoll: Protokoll;
}

/**
 * Legt eine Feststellung in der laufenden Transaktion an. Einziger Weg für
 * manuelle Erfassung, Folge „Feststellung anlegen" und Befund aus der
 * Gegenzeichnung: Die steuerliche Auswirkung „NEIN" ist eine
 * Würdigungsentscheidung und gilt nur mit `kannWuerdigen` des Akteurs; sonst
 * entsteht „UNKLAR" (TS-04, AGENTS.md Regel 5). Risiken und Durchführung
 * müssen zum Programm gehören (sonst `NICHT_GEFUNDEN`). Das Recht zum Anlegen
 * (`kannBearbeiten` bzw. Gegenzeichnung) prüft der Aufrufer; das zurückgegebene
 * Protokoll schreibt er mit `mitAudit`.
 */
export async function legeFeststellungAn(
  ctx: DienstKontext,
  zeitpunkt: Date,
  f: NeueFeststellung,
): Promise<AngelegteFeststellung> {
  const tx = ctx.tx;
  const risikoIds = [...new Set(f.risikoIds ?? [])].sort();
  // Elternzeilen vor dem Nummernkreis festhalten (FOR KEY SHARE wie die
  // Fremdschlüsselprüfung des INSERT, TS-05): Programm → Risiken (nach ID) →
  // Durchführung → Nummernkreis. Sonst wartete der INSERT mit gehaltenem
  // Nummernkreis auf eine Zeilensperre (Verklemmung mit der Gegenzeichnung, die
  // die Durchführung hält und danach eine Nummer zieht).
  await halteProgramm(tx, f.programmId);
  if (risikoIds.length > 0) {
    const gefunden = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Risiko"
      WHERE "programmId" = ${f.programmId} AND id = ANY(${risikoIds}::text[])
      ORDER BY id FOR KEY SHARE`;
    if (gefunden.length !== risikoIds.length) throw new DienstFehler('NICHT_GEFUNDEN');
  }
  if (f.durchfuehrungId) {
    const d = await tx.$queryRaw<{ id: string }[]>`
      SELECT d.id FROM "Durchfuehrung" d
      JOIN "Kontrolle" k ON k.tenant_id = d.tenant_id AND k.id = d."kontrolleId"
      WHERE d.id = ${f.durchfuehrungId} AND k."programmId" = ${f.programmId}
      FOR KEY SHARE OF d`;
    if (d.length !== 1) throw new DienstFehler('NICHT_GEFUNDEN');
  }
  const auswirkung = auswirkungBeimAnlegen(ctx.akteur, f.mandantId, f.auswirkung);
  const herabgestuft = auswirkung !== f.auswirkung;
  const nummer = await naechsteFeststellungsnummer(tx, f.programmId, kalenderjahr(zeitpunkt));
  const neu = await tx.feststellung.create({
    data: {
      programmId: f.programmId,
      nummer,
      titel: f.titel,
      sachverhalt: f.sachverhalt,
      quelle: f.quelle,
      quelleText: f.quelleText,
      durchfuehrungId: f.durchfuehrungId ?? null,
      ereignisId: f.ereignisId ?? null,
      klasse: f.klasse,
      schwere: f.schwere,
      auswirkung,
      status: 'ERFASST',
      erfasstVon: ctx.akteur.id,
      erfasstAm: zeitpunkt,
      risiken: { create: risikoIds.map((risikoId) => ({ risikoId })) },
    },
    select: { id: true },
  });
  return {
    id: neu.id,
    nummer,
    auswirkung,
    auswirkungHerabgestuft: herabgestuft,
    protokoll: {
      aktion: 'tcms.feststellung.erfasst',
      objektTyp: 'Feststellung',
      objektId: neu.id,
      programmId: f.programmId,
      detail: {
        ...f.detail,
        nummer,
        auswirkung,
        ...(herabgestuft ? { auswirkungAngegeben: f.auswirkung } : {}),
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Außerplanmäßige Durchführung (Nachkontrolle, Folge „Kontrolle einplanen")
// ---------------------------------------------------------------------------

/**
 * Legt eine außerplanmäßige Durchführung mit dem zum Zeitpunkt gültigen
 * Kontrollstand an (Muster: Seed `baueProgramm`). Periode = Tag der Anlage,
 * damit sie sofort fällig ist. Die Kontrolle muss zum Programm gehören und
 * aktiv sein (sonst `UNGUELTIG` mit Grund).
 */
export async function legeAusserplanmaessigeDurchfuehrungAn(
  tx: Tx,
  a: {
    programmId: string;
    kontrolleId: string;
    faelligAm: Date;
    anlass: string;
    label: string;
    ereignisFolgeId?: string | null;
    zeitpunkt: Date;
  },
): Promise<{ id: string; code: string }> {
  const k = await tx.kontrolle.findFirst({
    where: { id: a.kontrolleId, programmId: a.programmId },
    include: { staende: { orderBy: [{ version: 'asc' }, { id: 'asc' }] } },
  });
  if (!k) throw new DienstFehler('NICHT_GEFUNDEN');
  const t = a.zeitpunkt.getTime();
  if (k.aktivAb.getTime() > t || (k.entfallenAb && k.entfallenAb.getTime() <= t)) {
    throw new DienstFehler('UNGUELTIG', 'Die Kontrolle ist im Programm nicht aktiv.');
  }
  const stand = k.staende
    .filter(
      (x) => x.gueltigAb.getTime() <= t && (x.gueltigBis == null || x.gueltigBis.getTime() > t),
    )
    .sort((x, y) => y.gueltigAb.getTime() - x.gueltigAb.getTime())[0];
  if (!stand) throw new DienstFehler('UNGUELTIG', 'Die Kontrolle hat keinen gültigen Stand.');
  // Tag der Anlage nach Berliner Kalendertag (wie „heute").
  const tag = kalendertagVon(a.zeitpunkt);
  const d = await tx.durchfuehrung.create({
    data: {
      kontrolleId: k.id,
      kontrolleStandId: stand.id,
      periodeLabel: a.label,
      periodeVon: tag,
      periodeBis: tag,
      faelligAm: a.faelligAm,
      ausserplanmaessig: true,
      anlass: a.anlass,
      ereignisFolgeId: a.ereignisFolgeId ?? null,
      createdAt: a.zeitpunkt,
    },
    select: { id: true },
  });
  return { id: d.id, code: k.code };
}

/** Verlaufstext zum Ende eines Antrags auf Verwerfen ohne Bestätigung (Feststellung, Ereignis). */
export function verwerfenBeendetText(d: Record<string, unknown>): string {
  return `Antrag auf Verwerfen ${d['zurueckgezogen'] === true ? 'zurückgezogen' : 'abgelehnt'}`;
}
