// =============================================================================
// Lader der Kontrolldurchführung (bisher apps/web/src/server/durchfuehrung-
// daten.ts: ladeDurchfuehrungDetail): Kanzlei-Detail (S8), Kontrollaufgabe
// und Aufgabenliste im Portal (P2), Nachweis-Verweis für Downloads.
//
// Rechte (TS-03): Kanzleipersonen nur mit bestätigtem Bezug zum Mandanten
// (`kannLesen`), Mandantenkontakte nur für Aufgaben ihrer Seite, die ihnen
// offenstehen (GV/TCB oder zugewiesen). Fremder Mandant, fremder Tenant,
// unbekannte ID, Objekt eines anderen Mandanten: immer NICHT_GEFUNDEN.
// Ergebnisse sind JSON (ISO-Strings, Listen); Personen nur als IDs, Namen
// über `ctx.personen` (im Dienst leer). Vertrauliche Feststellungen sind für
// Nicht-Beteiligte maskiert (`kannVertraulichLesen` mit `beteiligteVon`, eine
// Regel für alle Lesepfade; die Kanzleileitung liest alle, tcms-s12): nur ID,
// Nummer und Status wie im dedizierten Lesepfad, ohne Titel und Schwere (RT-01).
// =============================================================================

import {
  DienstFehler,
  DurchfuehrungLesenEingabeSchema,
  KontrollaufgabenEingabeSchema,
  NachweisLesenEingabeSchema,
  NachweiseJeDokumentEingabeSchema,
  type DurchfuehrungDetail,
  type DurchfuehrungLesenEingabe,
  type Kontrollaufgabe,
  type Kontrollaufgaben,
  type KontrollaufgabenEingabe,
  type NachweisErgebnis,
  type NachweisLesenEingabe,
  type NachweiseJeDokument,
  type NachweiseJeDokumentEingabe,
} from '@tcms/contract';
import type { Prisma } from '@tcms/db';
import { addTage, fmtDatum, isoDatum, statusAm, type AnzeigeStatus } from '@tcms/domain';
import { gueltigerStand } from '../../kern/kontroll-vorlage';
import { periodeFuerKanzlei, periodeFuerPortal } from '../../kern/nachkontrolle-label';
import { zaehleNachweise } from '../../kern/nachweis-zahl';
import { auditGrenze, heuteDatum, leseStand, tagesende } from '../../kern/zeit';
import {
  feststellungsStatusZumStand,
  ladeSpaetereEintraege,
  vertraulichGeschuetzt,
  vertraulichZumStand,
  wuerdigungZumStand,
} from '../../kern/rueckrechnung';
import { pruefrundenZumStand, pruefrundeZumStand } from '../../kern/rueckrechnung-durchfuehrung';
import {
  planZumStand,
  vorhandenZumStand,
  entfernteDurchfuehrung,
} from '../../kern/rueckrechnung-plan';
import { entscheidungZumStand } from '../../kern/vorschlaege';
import type { DienstKontext } from '../../kontext';
import { beteiligteVon, gleicheId, kannVertraulichLesen } from '../../rechte';
import {
  endgueltigZum,
  gueltigerKontrollStand,
  zustaendigkeitsStand,
} from '../../kern/zustaendigkeit';
import {
  antragMerkmal,
  ladeLage,
  pruefeEingabe,
  pruefeLeserecht,
  zustaendigkeitsStandVon,
  type Lage,
} from './lage';
import {
  ABGESCHLOSSEN,
  aufgabenRang,
  darfPortalLesen,
  durchfuehrungsRechte,
  portalAufgabe,
  rechteFlags,
} from './rechte';
import {
  fassungMerkmal,
  inhaltMerkmal,
  leseKennzahlen,
  leseSchrittAntworten,
  leseSchrittDefs,
  leseWerte,
  pruefeEinreichung,
} from './werte';

const iso = (d: Date): string => d.toISOString();
const isoN = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const vorStand = (d: Date | null | undefined, ende: Date): Date | null =>
  d && d.getTime() <= ende.getTime() ? d : null;

type Nachweiszeile = Lage['d']['nachweise'][number];

/** Gesperrt ab der Einreichung, offen nach einer Zurückweisung (`sperreNachweise`). */
const NACHWEISE_GESPERRT: ReadonlySet<AnzeigeStatus> = new Set([
  'ZUR_GEGENZEICHNUNG',
  'OHNE_BEFUND',
  'MIT_BEFUND',
  'ENTFALLEN',
]);

/** Nachweis als Antwort: nur die Felder des Verweises und der Sperre (ADR 0001 §6). */
export function nachweisAntwort(n: Nachweiszeile) {
  return {
    id: n.id,
    dokumentId: n.dokumentId,
    dateiname: n.dateiname,
    mime: n.mime,
    groesse: n.groesse,
    sha256: n.sha256,
    gesperrt: n.gesperrt,
    hochgeladenVon: n.hochgeladenVon,
    hochgeladenAm: iso(n.hochgeladenAm),
  };
}

/** Text eines Verlaufseintrags; jede Aktion, die in den Verlauf gelangt, hat einen eigenen Fall. */
export function verlaufText(
  aktion: string,
  detail: Record<string, unknown>,
  partei: 'KANZLEI' | 'MANDANT',
): string {
  const s = (k: string) => (typeof detail[k] === 'string' ? (detail[k] as string) : '');
  switch (aktion) {
    case 'tcms.durchfuehrung.begonnen':
      return 'Durchführung begonnen';
    case 'tcms.durchfuehrung.gespeichert':
      return typeof detail['erledigt'] === 'number' && typeof detail['gesamt'] === 'number'
        ? `Entwurf gespeichert (${detail['erledigt']} von ${detail['gesamt']} Schritten)`
        : 'Entwurf gespeichert';
    case 'tcms.durchfuehrung.nachweis_hochgeladen':
      return `Nachweis hochgeladen: ${s('dateiname')}`;
    case 'tcms.durchfuehrung.nachweis_entfernt':
      return `Nachweis entfernt: ${s('dateiname')}`;
    case 'tcms.durchfuehrung.eingereicht':
      return partei === 'MANDANT' ? 'an die Kanzlei übermittelt' : 'zur Gegenzeichnung eingereicht';
    case 'tcms.durchfuehrung.mandant_bestaetigt':
      return 'Vollständigkeit bestätigt (zweite Person beim Mandanten)';
    case 'tcms.durchfuehrung.gegengezeichnet':
      return detail['ergebnis'] === 'MIT_BEFUND'
        ? 'gegengezeichnet – abgeschlossen mit Befund'
        : 'gegengezeichnet – abgeschlossen ohne Befund';
    case 'tcms.durchfuehrung.zurueckgewiesen':
      return `zurückgewiesen: ${s('begruendung')}`;
    case 'tcms.durchfuehrung.entfallen_beantragt':
      return `Entfallen beantragt: ${s('begruendung')}`;
    case 'tcms.durchfuehrung.entfallen':
      return 'Entfallen freigegeben';
    case 'tcms.durchfuehrung.entfallen_abgelehnt':
      return s('begruendung')
        ? `Entfallen-Antrag abgelehnt: ${s('begruendung')}`
        : 'Entfallen-Antrag zurückgezogen';
    case 'tcms.durchfuehrung.nachtrag_angelegt':
      return `Nachtrag angelegt: ${s('begruendung')}`;
    case 'tcms.durchfuehrung.ausserplanmaessig':
      return s('anlass') ? `außerplanmäßig angelegt (${s('anlass')})` : 'außerplanmäßig angelegt';
    case 'tcms.feststellung.erfasst':
      return `Feststellung ${s('nummer')} erfasst`;
    case 'tcms.feststellung.nachkontrolle':
      return `als Nachkontrolle mit Feststellung ${s('nummer')} verknüpft`;
    default: {
      const teil = aktion.split('.').pop() ?? aktion;
      return teil.replace(/_/g, ' ');
    }
  }
}

interface Gemeinsam {
  felder: Omit<Kontrollaufgabe, 'kontrolle' | 'namen' | 'rechte'>;
  kontrolle: Kontrollaufgabe['kontrolle'];
  audit: { pos: number; at: Date; actorId: string | null; aktion: string; detail: unknown }[];
  ende: Date;
  /** Durchführung derselben Kontrolle, die es zum Stichtag schon gab (Regel wie im Plan). */
  gabEs: (d: Parameters<typeof vorhandenZumStand>[0]) => boolean;
  /** Zum Stichtag geplante, seither durch eine Neuplanung entfernte Durchführungen der Kontrolle. */
  entfernte: Kurzzeile[];
  personen: Set<string>;
  /** Entfallen-Antrag bzw. -Freigabe zum Stichtag (antragstellende Person); Kanzlei-Sicht. */
  entfallenVon: string | null;
  /** Kontrollstand der Zuständigkeit zum Stichtag. */
  zustaendig: Lage['zustaendigkeitsStand'];
}

const ABSCHLUSS_AKTIONEN = new Set([
  'tcms.durchfuehrung.gegengezeichnet',
  'tcms.durchfuehrung.entfallen',
]);

/**
 * Kontrollstand mit der Designbeurteilung zu dieser Durchführung. Sie gehört der
 * Kontrolle, nicht dem Plan (jede Beurteilung legt einen neuen Stand mit gleichem Inhalt
 * an): Eine offene Durchführung nennt die zum Stichtag gültige, eine abgeschlossene oder
 * entfallene die bei ihrem Abschluss gültige – den Stand vor der ersten Beurteilung, die
 * im Audit nach dem Abschluss steht. Nur ohne Eintrag zum Abschluss (Altbestand)
 * entscheidet dessen Zeitpunkt: Am festen Tag der Demo läuft die Uhrzeit zurück.
 */
async function beurteilungsStand(
  ctx: DienstKontext,
  d: Lage['d'],
  audit: Gemeinsam['audit'],
  stand: Date,
  heute: Date,
): Promise<Lage['zustaendigkeitsStand']> {
  const staende = d.kontrolle.staende;
  const eigener = d.kontrolleStand;
  if (!endgueltigZum(d, stand, heute)) {
    return gueltigerKontrollStand(staende, stand, heute) ?? eigener;
  }
  const abschluss = audit.find((e) => ABSCHLUSS_AKTIONEN.has(e.aktion));
  if (!abschluss) {
    const am = d.status === 'ENTFALLEN' ? d.entfallenAm : d.abgeschlossenAm;
    return (am && gueltigerStand(staende, am)) || eigener;
  }
  const naechste = await ctx.tx.auditEvent.findFirst({
    where: {
      objektTyp: 'Kontrolle',
      objektId: d.kontrolleId,
      aktion: 'tcms.kontrolle.design',
      pos: { gt: abschluss.pos },
    },
    orderBy: { pos: 'asc' },
    select: { detail: true },
  });
  const version = (naechste?.detail as { version?: number } | null | undefined)?.version;
  return staende.filter((s) => version === undefined || s.version < version).at(-1) ?? eigener;
}

const ENTFALLEN_AKTIONEN = new Set([
  'tcms.durchfuehrung.entfallen_beantragt',
  'tcms.durchfuehrung.entfallen_abgelehnt',
  'tcms.durchfuehrung.entfallen',
]);

function detailText(detail: unknown, schluessel: string): string | null {
  if (!detail || typeof detail !== 'object') return null;
  const v = (detail as Record<string, unknown>)[schluessel];
  return typeof v === 'string' ? v : null;
}

/**
 * Felder, die Kanzlei-Detail und Portal-Aufgabe teilen, zum Stichtag. Inhalt
 * (Schritte, Kennzahlen, Mindestnachweise) aus dem geplanten Stand der
 * Durchführung, Zuständigkeit aus dem Stand zum Stichtag (`kern/zustaendigkeit.ts`).
 * Im historischen Stand nur, was zum Stichtag schon bestand (Inhalte erst ab
 * Beginn, Zurückweisung und Entfallen nach dem Audit). Die Begründung eines
 * offenen Entfallen-Antrags ist ein Kanzlei-Vorgang.
 */
async function gemeinsam(
  ctx: DienstKontext,
  lage: Lage,
  stand: Date,
  historisch: boolean,
): Promise<Gemeinsam> {
  const { d, heute } = lage;
  const kanzlei = ctx.akteur.art === 'KANZLEI';
  const ks = d.kontrolleStand;
  const zk = historisch ? zustaendigkeitsStandVon(d, stand, heute) : lage.zustaendigkeitsStand;
  const ende = tagesende(stand);
  // Einträge der Durchführung und solche, die sie im Detail nennen (Nachweise,
  // Feststellungen, Nachtrag). Drei Zweige als UNION, damit je ein Index des
  // Tenants greift: (objektTyp, objektId), (detailDurchfuehrungId),
  // (detailNachtragZuId). Generierte Spalten statt `detail->>'…'` bzw. eines
  // JSON-Pfadfilters: Diese sind nicht LEAKPROOF, unter RLS nutzt PostgreSQL
  // dafür keinen Index (Migration 20261117070000). `pos` ist je Tenant eindeutig.
  const audit = await ctx.tx.$queryRaw<Gemeinsam['audit']>`
    SELECT pos, at, "actorId", aktion, detail FROM "AuditEvent"
     WHERE "objektTyp" = 'Durchfuehrung' AND "objektId" = ${d.id}
    UNION
    SELECT pos, at, "actorId", aktion, detail FROM "AuditEvent"
     WHERE "detailDurchfuehrungId" = ${d.id}
    UNION
    SELECT pos, at, "actorId", aktion, detail FROM "AuditEvent"
     WHERE "detailNachtragZuId" = ${d.id}
    ORDER BY pos DESC`;
  // Audit-Zeitstempel sind echte Zeit (auditGrenze, kern/zeit.ts).
  const grenze = auditGrenze(stand, heute).getTime();
  const imStand = audit.filter((e) => e.at.getTime() <= grenze);
  const spaetereDerKontrolle = await ladeSpaetereEintraege(
    ctx.tx,
    [lage.programmId],
    { historisch, auditEnde: auditGrenze(stand, heute) },
    { typ: 'Kontrolle', ids: [d.kontrolleId] },
  );
  const plan = planZumStand(spaetereDerKontrolle.get(d.kontrolleId) ?? []);
  const gueltiger = gueltigerKontrollStand(d.kontrolle.staende, stand, heute);
  const gabEs: Gemeinsam['gabEs'] = (x) =>
    !!gueltiger && vorhandenZumStand(x, ende, plan.spaeterAngelegt);
  const entfernte = gueltiger
    ? plan.entfernt.map((p) => entfernteDurchfuehrung(d.kontrolleId, gueltiger, p))
    : [];
  const letztes = (aktion: string) => imStand.find((e) => e.aktion === aktion) ?? null;
  // Einreichung und Zurückweisung setzen die Mandantenbestätigung zurück.
  // Nur eine Bestätigung aus der zum Stichtag laufenden Prüfrunde anzeigen.
  const pruefschritt = imStand.find(
    (e) =>
      e.aktion === 'tcms.durchfuehrung.mandant_bestaetigt' ||
      e.aktion === 'tcms.durchfuehrung.eingereicht' ||
      e.aktion === 'tcms.durchfuehrung.zurueckgewiesen',
  );
  const bestaetigt =
    pruefschritt?.aktion === 'tcms.durchfuehrung.mandant_bestaetigt' ? pruefschritt : null;
  const zurueck = letztes('tcms.durchfuehrung.zurueckgewiesen');
  // Prüfrunde zum Stichtag: spätere Einreichungen überschreiben Person und Zeitpunkte.
  const z = historisch ? pruefrundeZumStand(d, [...imStand].reverse(), ende) : d;
  const anzeige = statusAm(z, stand);

  // Inhalte nur, wenn die Durchführung zum Stichtag begonnen war (zuletzt
  // gespeicherte Fassung, Zwischenstände werden nicht versioniert).
  const begonnen = !historisch || vorStand(d.begonnenAm, ende) !== null;
  const defs = leseSchrittDefs(ks.schritte);
  const antworten = leseSchrittAntworten(begonnen ? d.schritte : [], defs.length);
  const kennzahlen = leseKennzahlen(ks.kennzahlen);
  const werte = leseWerte(begonnen ? d.werte : {}, kennzahlen);
  const ergebnis = begonnen ? d.ergebnis : null;
  const ergebnisKommentar = begonnen ? d.ergebnisKommentar : null;
  const durchgefuehrtVon = begonnen || vorStand(z.eingereichtAm, ende) ? z.durchgefuehrtVon : null;

  // Entfallen: Freigabe (alle) bzw. offener Antrag (nur Kanzlei), zum Stichtag.
  const entfallen = ((): { begruendung: string | null; von: string | null } => {
    const keiner = { begruendung: null, von: null };
    if (historisch) {
      const e = imStand.find((x) => ENTFALLEN_AKTIONEN.has(x.aktion));
      if (e?.aktion === 'tcms.durchfuehrung.entfallen')
        return { begruendung: d.entfallenBegruendung, von: d.entfallenVon };
      if (e?.aktion === 'tcms.durchfuehrung.entfallen_beantragt' && kanzlei)
        return { begruendung: detailText(e.detail, 'begruendung'), von: e.actorId };
      return keiner;
    }
    if (d.status === 'ENTFALLEN')
      return { begruendung: d.entfallenBegruendung, von: d.entfallenVon };
    if (kanzlei && !ABGESCHLOSSEN.includes(d.status))
      return { begruendung: d.entfallenBegruendung, von: d.entfallenVon };
    return keiner;
  })();
  const toleranzEur = ks.toleranzEur == null ? null : Number(ks.toleranzEur);
  const nachweiseImStand = d.nachweise.filter((n) => n.hochgeladenAm.getTime() <= ende.getTime());
  const original = d.nachtragZuId
    ? await ctx.tx.durchfuehrung.findFirst({
        where: { id: d.nachtragZuId, kontrolleId: d.kontrolleId },
        select: { id: true, periodeLabel: true },
      })
    : null;

  const felder: Gemeinsam['felder'] = {
    id: d.id,
    mandantId: lage.mandantId,
    periodeLabel: d.periodeLabel,
    periodeVon: isoDatum(d.periodeVon),
    periodeBis: isoDatum(d.periodeBis),
    faelligAm: isoDatum(d.faelligAm),
    status: d.status,
    anzeige,
    ausserplanmaessig: d.ausserplanmaessig,
    inhalt: inhaltMerkmal(d),
    fassung: fassungMerkmal(d),
    schritte: defs.map((s, i) => ({
      titel: s.titel,
      hinweis: s.hinweis,
      erledigt: antworten[i]!.erledigt,
      kommentar: antworten[i]!.kommentar,
    })),
    werte: kennzahlen
      .filter((k) => werte[k.key] !== undefined)
      .map((k) => ({ key: k.key, ...werte[k.key]! })),
    ergebnis,
    ergebnisKommentar,
    durchgefuehrtVon,
    begonnenAm: isoN(historisch ? vorStand(d.begonnenAm, ende) : d.begonnenAm),
    eingereichtAm: isoN(historisch ? vorStand(z.eingereichtAm, ende) : d.eingereichtAm),
    mandantBestaetigtVon:
      !historisch || vorStand(z.eingereichtAm, ende) ? z.mandantBestaetigtVon : null,
    mandantBestaetigtAm: isoN(bestaetigt?.at),
    gegengezeichnetVon:
      historisch && !vorStand(d.abgeschlossenAm, ende) ? null : d.gegengezeichnetVon,
    abgeschlossenAm: isoN(historisch ? vorStand(d.abgeschlossenAm, ende) : d.abgeschlossenAm),
    zurueckgewiesenVon: historisch ? (zurueck?.actorId ?? null) : d.zurueckgewiesenVon,
    // Zum Stichtag die letzte Zurückweisung davor aus dem Audit; sonst die gespeicherte
    // Spalte (fachliche Zeit wie `eingereichtAm`), ältere Zeilen ohne Spalte: Audit.
    zurueckgewiesenAm: isoN(historisch ? zurueck?.at : (d.zurueckgewiesenAm ?? zurueck?.at)),
    zurueckweisungsgrund: historisch
      ? zurueck
        ? detailText(zurueck.detail, 'begruendung')
        : null
      : d.zurueckweisungsgrund,
    entfallenBegruendung: entfallen.begruendung,
    entfallenAm: isoN(historisch ? vorStand(d.entfallenAm, ende) : d.entfallenAm),
    createdAt: iso(d.createdAt),
    vorhandenZumStand: gabEs(d),
    nachweise: nachweiseImStand.map((n) => ({
      ...nachweisAntwort(n),
      gesperrt: historisch ? NACHWEISE_GESPERRT.has(anzeige) : n.gesperrt,
    })),
    nachweiseAusgeblendet: d.nachweise.length - nachweiseImStand.length,
    original: original ?? null,
    pruefung: pruefeEinreichung({
      schritte: antworten,
      kennzahlen,
      werte,
      toleranzEur,
      nachweise: nachweiseImStand.length,
      mindestNachweise: ks.mindestNachweise,
      ergebnis,
      ergebnisKommentar,
    }),
    heute: isoDatum(heute),
    stand: isoDatum(stand),
    historisch,
  };
  const kontrolle: Kontrollaufgabe['kontrolle'] = {
    id: d.kontrolle.id,
    code: d.kontrolle.code,
    standId: ks.id,
    version: ks.version,
    gueltigAb: iso(ks.gueltigAb),
    titel: ks.titel,
    ziel: ks.ziel,
    art: ks.art,
    ausfuehrung: ks.ausfuehrung,
    partei: zk.partei,
    schluessel: ks.schluessel,
    nachweis: ks.nachweis,
    mindestNachweise: ks.mindestNachweise,
    toleranzEur,
    faelligNachTagen: ks.faelligNachTagen,
    // Zuständigkeit zum Stichtag (offen: aktuell gültiger Stand der Kontrolle).
    durchfuehrendId: zk.durchfuehrendId,
    vertretungId: zk.vertretungId,
    gegenzeichnerId: zk.gegenzeichnerId,
    gegenzeichnungMandant: zk.gegenzeichnungMandant,
    kennzahlen,
  };
  const personen = new Set<string>();
  for (const id of [
    zk.durchfuehrendId,
    zk.vertretungId,
    zk.gegenzeichnerId,
    felder.durchgefuehrtVon,
    felder.mandantBestaetigtVon,
    felder.gegengezeichnetVon,
    felder.zurueckgewiesenVon,
    ...felder.nachweise.map((n) => n.hochgeladenVon),
  ]) {
    if (id) personen.add(id);
  }
  return {
    felder,
    kontrolle,
    audit: imStand,
    ende,
    gabEs,
    entfernte,
    personen,
    entfallenVon: entfallen.von,
    zustaendig: zk,
  };
}

async function namenAufloesen(
  ctx: DienstKontext,
  ids: Set<string>,
): Promise<{ liste: { id: string; name: string }[]; name: (id: string | null) => string | null }> {
  const sortiert = [...ids].sort();
  const karte =
    sortiert.length > 0 ? await ctx.personen.namen(sortiert) : new Map<string, string>();
  const liste = sortiert.filter((id) => karte.has(id)).map((id) => ({ id, name: karte.get(id)! }));
  return { liste, name: (id) => (id ? (karte.get(id) ?? null) : null) };
}

function rechteZumStand(
  lage: Lage,
  historisch: boolean,
  name: (id: string | null) => string | null,
) {
  return rechteFlags(durchfuehrungsRechte({ ...lage.rechteLage, historisch, name }));
}

/** Felder einer verwandten Durchführung: Status zum Stichtag und ob es sie damals schon gab. */
const KURZFELDER = {
  id: true,
  periodeLabel: true,
  anlass: true,
  periodeVon: true,
  periodeBis: true,
  faelligAm: true,
  status: true,
  ausserplanmaessig: true,
  begonnenAm: true,
  eingereichtAm: true,
  zurueckgewiesenAm: true,
  abgeschlossenAm: true,
  entfallenAm: true,
  durchgefuehrtVon: true,
  mandantBestaetigtVon: true,
  createdAt: true,
} as const;
type Kurzzeile = Prisma.DurchfuehrungGetPayload<{ select: typeof KURZFELDER }>;
/**
 * Kontrolldurchführung in der Kanzlei (S8): Detail inkl. Nachweise, Verlauf
 * (Audit), verknüpfter Feststellungen und Risiken, Rechte des Akteurs als
 * Flags. Nur für Kanzleipersonen mit `kannLesen`; sonst NICHT_GEFUNDEN.
 */
export async function ladeDurchfuehrung(
  ctx: DienstKontext,
  eingabe: DurchfuehrungLesenEingabe,
): Promise<DurchfuehrungDetail> {
  const e = pruefeEingabe(DurchfuehrungLesenEingabeSchema, eingabe);
  if (ctx.akteur.art !== 'KANZLEI') throw new DienstFehler('NICHT_GEFUNDEN');
  const lage = await ladeLage(ctx, e, { sperren: false });
  const { d, heute } = lage;
  const { stand, historisch } = leseStand(e.stand, heute);
  const g = await gemeinsam(ctx, lage, stand, historisch);
  const beurteilung = await beurteilungsStand(ctx, d, g.audit, stand, heute);
  const partei = g.zustaendig.partei;

  const verlauf: DurchfuehrungDetail['verlauf'] = g.audit.map((x) => ({
    pos: x.pos,
    at: iso(x.at),
    actorId: x.actorId,
    aktion: x.aktion,
    text: verlaufText(
      x.aktion,
      x.detail && typeof x.detail === 'object' ? (x.detail as Record<string, unknown>) : {},
      partei,
    ),
    system: false,
  }));
  // Abgeleitete Zustände (nicht gespeichert, daher „System").
  if (d.periodeBis.getTime() <= g.ende.getTime() && !d.ausserplanmaessig) {
    verlauf.push({
      pos: -1,
      at: iso(d.periodeBis),
      actorId: null,
      aktion: 'system.faellig',
      text: `fällig (Periodenende ${fmtDatum(d.periodeBis)})`,
      system: true,
    });
  }
  if (g.felder.anzeige === 'UEBERFAELLIG') {
    verlauf.push({
      pos: -2,
      at: iso(addTage(d.faelligAm, 1)),
      actorId: null,
      aktion: 'system.ueberfaellig',
      text: `überfällig (Fälligkeit ${fmtDatum(d.faelligAm)} überschritten)`,
      system: true,
    });
  }
  verlauf.sort((a, b) => b.at.localeCompare(a.at) || b.pos - a.pos);
  const entfallenFrei = g.audit.find((x) => x.aktion === 'tcms.durchfuehrung.entfallen') ?? null;

  // Nacheinander: eine Transaktion, eine Verbindung.
  const feststellungenRoh = await ctx.tx.feststellung.findMany({
    where: { durchfuehrungId: d.id, erfasstAm: { lte: g.ende } },
    select: {
      id: true,
      nummer: true,
      titel: true,
      status: true,
      schwere: true,
      auswirkung: true,
      ursache: true,
      geschlossenAm: true,
      vertraulich: true,
      erfasstVon: true,
      p153EntschiedenVon: true,
      verwerfenBeantragtVon: true,
      massnahmen: {
        select: { verantwortlich: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      },
    },
    orderBy: [{ nummer: 'asc' }, { id: 'asc' }],
  });
  const risikoLinks = await ctx.tx.risikoKontrolle.findMany({
    where: { kontrolleId: d.kontrolleId },
    include: {
      risiko: { include: { staende: { orderBy: [{ version: 'asc' }, { id: 'asc' }] } } },
    },
    orderBy: [{ kontrolleId: 'asc' }, { risikoId: 'asc' }],
  });
  const letzteRoh = await ctx.tx.durchfuehrung.findMany({
    where: {
      kontrolleId: d.kontrolleId,
      id: { not: d.id },
      periodeVon: { lt: d.periodeVon },
      nachtragZuId: null,
    },
    select: KURZFELDER,
    orderBy: [{ periodeVon: 'desc' }, { id: 'desc' }],
    // Historisch erst begrenzen, wenn später angelegte ausgeblendet und entfernte ergänzt sind.
    take: historisch ? undefined : 3,
  });
  const entfernt = g.entfernte.filter((x) => x.periodeVon.getTime() < d.periodeVon.getTime());
  const entfernteIds = new Set(entfernt.map((x) => x.id));
  const nachtraegeRoh = await ctx.tx.durchfuehrung.findMany({
    where: { nachtragZuId: d.id, kontrolleId: d.kontrolleId },
    select: KURZFELDER,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  const kurz = (x: Kurzzeile) => ({
    id: x.id,
    periodeLabel: periodeFuerKanzlei(x),
    anzeige: statusAm(x, stand) as AnzeigeStatus,
  });

  const spaetereFeststellungen = await ladeSpaetereEintraege(
    ctx.tx,
    [lage.programmId],
    { historisch, auditEnde: auditGrenze(stand, heute) },
    { typ: 'Feststellung', ids: feststellungenRoh.map((f) => f.id) },
  );
  const feststellungen = feststellungenRoh.map(
    (f): DurchfuehrungDetail['feststellungen'][number] => {
      const nachStand = spaetereFeststellungen.get(f.id) ?? [];
      const status = feststellungsStatusZumStand(f, nachStand, g.ende);
      if (
        vertraulichGeschuetzt(f, nachStand) &&
        !kannVertraulichLesen(ctx.akteur, lage.mandantId, beteiligteVon(f))
      ) {
        // Positivliste wie im dedizierten Lesepfad (Fachkonzept §13, RT-01).
        return { maskiert: true, id: f.id, nummer: f.nummer, status, vertraulich: true };
      }
      return {
        maskiert: false,
        id: f.id,
        nummer: f.nummer,
        titel: f.titel,
        status,
        schwere: wuerdigungZumStand(f, nachStand).schwere,
        vertraulich: vertraulichZumStand(f, nachStand),
      };
    },
  );

  // Nur zum Stichtag aufgenommene Risiken, wie im Kontext.
  const risiken = risikoLinks
    .map((rk) => rk.risiko)
    .filter(
      (r) =>
        entscheidungZumStand(r, g.ende) === 'UEBERNOMMEN' &&
        !(r.inaktivAb && r.inaktivAb.getTime() <= g.ende.getTime()),
    )
    .flatMap((r) => {
      const st = [...r.staende]
        .filter((s) => s.gueltigAb.getTime() <= g.ende.getTime())
        .sort((a, b) => b.gueltigAb.getTime() - a.gueltigAb.getTime())[0];
      return st ? [{ id: r.id, code: r.code, titel: st.titel }] : [];
    })
    .sort((a, b) => a.code.localeCompare(b.code));

  const personen = g.personen;
  for (const id of [
    beurteilung.designVon,
    g.entfallenVon,
    entfallenFrei?.actorId,
    ...lage.beteiligte,
    ...verlauf.map((v) => v.actorId),
  ]) {
    if (id) personen.add(id);
  }
  const namen = await namenAufloesen(ctx, personen);

  const kurzliste = async (liste: Kurzzeile[]) =>
    (await pruefrundenZumStand(ctx.tx, liste, { historisch, ende: g.ende })).map(kurz);
  const letzte = await kurzliste(
    [...letzteRoh.filter(g.gabEs), ...entfernt]
      .sort((a, b) => b.periodeVon.getTime() - a.periodeVon.getTime())
      .slice(0, 3),
  );

  return {
    ...g.felder,
    programmId: lage.programmId,
    kontrolle: {
      ...g.kontrolle,
      design: beurteilung.design,
      designVon: beurteilung.designVon,
      designAm: isoN(beurteilung.designAm),
    },
    anlass: d.anlass,
    entfallenVon: g.entfallenVon,
    // Merkmal nur für einen offenen Antrag im aktuellen Stand (Freigabe, TS-05).
    entfallenAntrag:
      !historisch && d.status !== 'ENTFALLEN' && g.felder.entfallenBegruendung
        ? antragMerkmal(d)
        : null,
    entfallenFreigegebenVon: entfallenFrei?.actorId ?? null,
    nachtragZuId: d.nachtragZuId,
    feststellungen,
    risiken,
    letzte: letzte.map((x) => ({ ...x, entfernt: entfernteIds.has(x.id) })),
    nachtraege: await kurzliste(nachtraegeRoh.filter(g.gabEs)),
    verlauf,
    beteiligte: lage.beteiligte,
    rechte: rechteZumStand(lage, historisch, namen.name),
    namen: namen.liste,
  };
}

/**
 * Kontrollaufgabe im Portal (P2) für einen Mandantenkontakt: ohne Verlauf,
 * Feststellungen und Risiken. Kanzleipersonen und nicht zugewiesene Kontakte
 * ohne GV/TCB-Rolle: NICHT_GEFUNDEN.
 */
export async function ladeKontrollaufgabe(
  ctx: DienstKontext,
  eingabe: DurchfuehrungLesenEingabe,
): Promise<Kontrollaufgabe> {
  const e = pruefeEingabe(DurchfuehrungLesenEingabeSchema, eingabe);
  if (ctx.akteur.art !== 'MANDANT') throw new DienstFehler('NICHT_GEFUNDEN');
  const lage = await ladeLage(ctx, e, { sperren: false });
  const { stand, historisch } = leseStand(e.stand, lage.heute);
  const g = await gemeinsam(ctx, lage, stand, historisch);
  const namen = await namenAufloesen(ctx, g.personen);
  const { original } = g.felder;
  return {
    ...g.felder,
    periodeLabel: periodeFuerPortal(g.felder.periodeLabel),
    original: original && { ...original, periodeLabel: periodeFuerPortal(original.periodeLabel) },
    kontrolle: g.kontrolle,
    rechte: rechteZumStand(lage, historisch, namen.name),
    namen: namen.liste,
  };
}

/**
 * Offene Kontrollaufgaben eines Mandantenkontakts (P2): Durchführungen der
 * Partei Mandant, die fällig, in Arbeit, zurückgegeben oder in 30 Tagen
 * fällig sind, und Bestätigungen durch eine zweite Person. Nur Aufgaben, die
 * der Kontakt öffnen darf (GV/TCB alle, sonst zugewiesene).
 */
export async function listeKontrollaufgaben(
  ctx: DienstKontext,
  eingabe: KontrollaufgabenEingabe,
): Promise<Kontrollaufgaben> {
  const { mandantId } = pruefeEingabe(KontrollaufgabenEingabeSchema, eingabe);
  const a = ctx.akteur;
  if (a.art !== 'MANDANT') throw new DienstFehler('NICHT_GEFUNDEN');
  const rollen = await pruefeLeserecht(ctx, mandantId);
  const heute = heuteDatum(ctx.uhr);
  const ende = tagesende(heute);
  const zeilen = await ctx.tx.durchfuehrung.findMany({
    where: {
      kontrolle: { programm: { mandantId } },
      status: { in: ['GEPLANT', 'IN_DURCHFUEHRUNG', 'ZURUECKGEWIESEN', 'ZUR_GEGENZEICHNUNG'] },
    },
    include: {
      kontrolleStand: true,
      kontrolle: {
        select: {
          code: true,
          aktivAb: true,
          entfallenAb: true,
          staende: { orderBy: [{ version: 'asc' }, { id: 'asc' }] },
        },
      },
    },
    orderBy: [{ faelligAm: 'asc' }, { id: 'asc' }],
  });
  const nachweiseJe = await zaehleNachweise(
    ctx.tx,
    zeilen.map((d) => d.id),
  );
  const aufgaben: Kontrollaufgaben['aufgaben'] = [];
  for (const d of zeilen) {
    const k = d.kontrolle;
    if (k.aktivAb.getTime() > ende.getTime()) continue;
    if (k.entfallenAb && k.entfallenAb.getTime() <= ende.getTime()) continue;
    const ks = zustaendigkeitsStand(d, d.kontrolleStand, k.staende, heute, heute);
    const anzeige = statusAm(d, heute);
    // Eine Regel für P1 und P2 (Sichtbarkeit, Art, eigene): `portalAufgabe`.
    const aufgabe = portalAufgabe(
      a,
      mandantId,
      rollen,
      {
        partei: ks.partei,
        durchfuehrendId: ks.durchfuehrendId,
        vertretungId: ks.vertretungId,
        gegenzeichnerId: ks.gegenzeichnerId,
        gegenzeichnungMandant: ks.gegenzeichnungMandant,
      },
      { ...d, anzeige },
      heute,
    );
    if (!aufgabe) continue;
    const { art, eigene } = aufgabe;
    aufgaben.push({
      id: d.id,
      kontrolleCode: k.code,
      titel: d.kontrolleStand.titel,
      periodeLabel: periodeFuerPortal(d.periodeLabel),
      periodeBis: isoDatum(d.periodeBis),
      faelligAm: isoDatum(d.faelligAm),
      status: d.status,
      anzeige,
      art,
      eigene,
      durchfuehrendId: ks.durchfuehrendId,
      nachweise: nachweiseJe.get(d.id) ?? 0,
      mindestNachweise: d.kontrolleStand.mindestNachweise,
    });
  }
  aufgaben.sort(
    (x, y) => aufgabenRang(x) - aufgabenRang(y) || x.faelligAm.localeCompare(y.faelligAm),
  );
  return { aufgaben, heute: isoDatum(heute) };
}

/**
 * Verweis eines Nachweises für einen Download (Demo-Route bzw. Pipeline der
 * kanzleikonsole), TS-03: Kanzleipersonen mit `kannLesen`, Mandantenkontakte
 * nur für Aufgaben, die sie öffnen dürfen. Sonst NICHT_GEFUNDEN.
 */
/**
 * Nachweise eines Mandanten zu einer Dokument-ID der kanzleikonsole, auch
 * entfernte (Abgleich offener Verknüpfungen, ADR 0001 §6). Nur
 * Kanzleipersonen mit Leserecht; Mandantenkontakte, fremde und unbekannte
 * Mandanten → NICHT_GEFUNDEN. Die Zugehörigkeit zum Mandanten prüft die
 * Abfrage selbst (Durchführung → Kontrolle → Programm des Mandanten; RLS
 * trennt nur Tenants): Eine Dokument-ID eines anderen Mandanten ergibt
 * dieselbe leere Liste wie eine unbekannte.
 */
export async function ladeNachweiseJeDokument(
  ctx: DienstKontext,
  eingabe: NachweiseJeDokumentEingabe,
): Promise<NachweiseJeDokument> {
  const { mandantId, dokumentId } = pruefeEingabe(NachweiseJeDokumentEingabeSchema, eingabe);
  if (ctx.akteur.art !== 'KANZLEI') throw new DienstFehler('NICHT_GEFUNDEN');
  await pruefeLeserecht(ctx, mandantId);
  const mandant = await ctx.tx.mandant.findFirst({
    where: { id: mandantId },
    select: { id: true },
  });
  if (!mandant) throw new DienstFehler('NICHT_GEFUNDEN');
  const liste = await ctx.tx.nachweis.findMany({
    where: { dokumentId, durchfuehrung: { kontrolle: { programm: { mandantId } } } },
    orderBy: [{ hochgeladenAm: 'asc' }, { id: 'asc' }],
    select: { id: true, durchfuehrungId: true, entferntAm: true },
  });
  return {
    dokumentId,
    nachweise: liste.map((n) => ({
      id: n.id,
      durchfuehrungId: n.durchfuehrungId,
      entfernt: n.entferntAm !== null,
    })),
  };
}

export async function ladeNachweis(
  ctx: DienstKontext,
  eingabe: NachweisLesenEingabe,
): Promise<NachweisErgebnis> {
  const { mandantId, nachweisId } = pruefeEingabe(NachweisLesenEingabeSchema, eingabe);
  const rollen = await pruefeLeserecht(ctx, mandantId);
  const n = await ctx.tx.nachweis.findFirst({
    where: {
      id: nachweisId,
      entferntAm: null,
      durchfuehrung: { kontrolle: { programm: { mandantId } } },
    },
    include: {
      durchfuehrung: {
        include: {
          kontrolleStand: true,
          kontrolle: { select: { staende: { orderBy: [{ version: 'asc' }, { id: 'asc' }] } } },
        },
      },
    },
  });
  if (!n) throw new DienstFehler('NICHT_GEFUNDEN');
  if (ctx.akteur.art === 'MANDANT') {
    // Sichtbarkeit wie die Aufgabe selbst (Zuständigkeit zum heutigen Tag).
    const d = n.durchfuehrung;
    const h = heuteDatum(ctx.uhr);
    const ks = zustaendigkeitsStand(d, d.kontrolleStand, d.kontrolle.staende, h, h);
    if (!darfPortalLesen(ctx.akteur, mandantId, rollen, ks))
      throw new DienstFehler('NICHT_GEFUNDEN');
  }
  return { durchfuehrungId: n.durchfuehrungId, nachweis: nachweisAntwort(n) };
}
