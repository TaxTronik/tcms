// =============================================================================
// Rohdaten des Kontexts (`berechne`, kern/tcms-kontext.ts) für viele Mandanten
// in einer Abfrage je Block. Bei 500 Mandanten entfielen zwei Drittel der Zeit
// darauf, rund 175 000 Zeilen in Objekte zu wandeln, nicht auf die Datenbank;
// deshalb kommt je Programm eine Zeile mit einem JSON-Text, die langen Listen
// darin spaltenweise (kürzer und in der Datenbank schneller als Objekte).
//
// Nicht gelesene Spalten bekommen Platzhalter (`OHNE_…`). Eine neue Spalte des
// Kontexts fehlt dort beim Übersetzen und verlangt die Entscheidung: hier lesen
// oder auslassen – dann darf kein Wert der Listen davon abhängen.
// =============================================================================

import type { Tx } from '@tcms/db';
import { addTage } from '@tcms/domain';
import { gruppiere } from './gruppen';
import type { ProgrammRoh } from './tcms-kontext';
import { tagesende } from './zeit';

/** Kennzahlen (alle Durchführungen, Profil) oder nur offene Vorgänge. */
export type Umfang = 'KENNZAHLEN' | 'AUFGABEN';

/** So viele Tage vor der Fälligkeit wird eine geplante Durchführung zur Aufgabe. */
export const VORLAUF_TAGE = 14;

export interface Rohdaten {
  mandanten: { id: string; name: string; rechtsform: string; datevNr: string | null }[];
  /** JSON-Text des Programms je Mandant (`leseProgramm`). */
  programme: ReadonlyMap<string, string>;
}

/**
 * Liest die Rohdaten eines Blocks zum Stand von `heute`. Ausgelassen werden nur
 * Zeilen, die in den Listen nicht vorkommen: abgelaufene Risiko- und
 * Profilstände, nicht mehr neue Ereignisse und (`AUFGABEN`) Durchführungen, die
 * bis heute abgeschlossen oder entfallen sind oder deren Periode noch läuft und
 * die erst nach dem Vorlauf fällig werden. Reihenfolgen wie im Kontext
 * (`PROGRAMM_INHALT`).
 */
export async function ladeRohdaten(
  tx: Tx,
  mandantIds: readonly string[],
  umfang: Umfang,
  heute: Date,
): Promise<Rohdaten> {
  const mandanten = await tx.mandant.findMany({
    where: { id: { in: [...mandantIds] } },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: { id: true, name: true, rechtsform: true, datevNr: true },
  });
  if (mandanten.length === 0) return { mandanten, programme: new Map() };
  const nurOffene = umfang === 'AUFGABEN';
  const ende = tagesende(heute);
  const zeilen = await tx.$queryRaw<{ mandantId: string; inhalt: string }[]>`
    SELECT p."mandantId"::text AS "mandantId", to_json(inhalt)::text AS inhalt
      FROM "TcmsProgramm" p
     CROSS JOIN LATERAL (
       SELECT p.id, p.status, p."paketVersion", p."erklaerungsTurnus", p."angemessenheitStichtag",
              p."wirksamAb", p."wirksamBis", p."version1Am", p."createdAt",
              (SELECT to_json(zeile) FROM (
                 SELECT b.id, b.name, b.abgrenzung
                   FROM "Teilbereich" b
                  WHERE b.tenant_id = p.tenant_id AND b."programmId" = p.id
                  ORDER BY b."createdAt", b.id LIMIT 1) zeile) AS teilbereich,
              (SELECT json_agg(zeile) FROM (
                 SELECT z."teilbereichId", z.id, z.risikoappetit, z.freigabe, z."freigegebenAm",
                        z."createdAt"
                   FROM "Teilbereich" b
                   JOIN "ComplianceZiel" z
                     ON z.tenant_id = b.tenant_id AND z."teilbereichId" = b.id
                  WHERE b.tenant_id = p.tenant_id AND b."programmId" = p.id
                  ORDER BY z."createdAt", z.id) zeile) AS ziele,
              (SELECT json_agg(zeile) FROM (
                 SELECT s."gueltigAb", s."gueltigBis",
                        CASE WHEN ${nurOffene}::boolean THEN NULL ELSE s.antworten END AS antworten
                   FROM "ProfilStand" s
                  WHERE s.tenant_id = p.tenant_id AND s."programmId" = p.id
                    AND (s."gueltigBis" IS NULL OR s."gueltigBis" > ${ende}::timestamp)
                  ORDER BY s.version, s.id) zeile) AS profile,
              (SELECT json_build_object(
                        'id', json_agg(r.id), 'code', json_agg(r.code),
                        'entscheidung', json_agg(r.entscheidung),
                        'ablehnungsgrund', json_agg(r.ablehnungsgrund),
                        'freigabe', json_agg(r.freigabe),
                        'freigabeEingereichtVon', json_agg(r."freigabeEingereichtVon"),
                        'aktivAb', json_agg(date_part('epoch', r."aktivAb") * 1000),
                        'inaktivAb', json_agg(date_part('epoch', r."inaktivAb") * 1000),
                        'createdAt', json_agg(date_part('epoch', r."createdAt") * 1000))
                 FROM (
                   SELECT r.*
                     FROM "Risiko" r
                    WHERE r.tenant_id = p.tenant_id AND r."programmId" = p.id
                    ORDER BY r.code, r.id) r) AS risiken,
              (SELECT json_build_object(
                        'risikoId', json_agg(s."risikoId"), 'id', json_agg(s.id),
                        'titel', json_agg(s.titel), 's', json_agg(s.s), 'w', json_agg(s.w),
                        'r', json_agg(s.r), 'gt', json_agg(s.gt),
                        'gueltigAb', json_agg(date_part('epoch', s."gueltigAb") * 1000),
                        'gueltigBis', json_agg(date_part('epoch', s."gueltigBis") * 1000))
                 FROM (
                   SELECT s.*
                     FROM "Risiko" r
                     JOIN "RisikoStand" s ON s.tenant_id = r.tenant_id AND s."risikoId" = r.id
                    WHERE r.tenant_id = p.tenant_id AND r."programmId" = p.id
                      AND (s."gueltigBis" IS NULL OR s."gueltigBis" > ${ende}::timestamp)
                    ORDER BY s.version, s.id) s) AS "risikoStaende",
              (SELECT json_build_object(
                        'risikoId', json_agg(v."risikoId"),
                        'kontrolleId', json_agg(v."kontrolleId"))
                 FROM (
                   SELECT v.*
                     FROM "Risiko" r
                     JOIN "RisikoKontrolle" v ON v.tenant_id = r.tenant_id AND v."risikoId" = r.id
                    WHERE r.tenant_id = p.tenant_id AND r."programmId" = p.id
                    ORDER BY v."risikoId", v."kontrolleId") v) AS zuordnungen,
              (SELECT json_agg(zeile) FROM (
                 SELECT u."risikoId", u.id, u.sicht, u.klasse, u.berechnet, u.begruendung, u.status,
                        u."beantragtVon", u."beantragtAm", u."entschiedenVon", u."entschiedenAm",
                        u."aufgehobenVon", u."aufgehobenAm"
                   FROM "Risiko" r
                   JOIN "Uebersteuerung" u ON u.tenant_id = r.tenant_id AND u."risikoId" = r.id
                  WHERE r.tenant_id = p.tenant_id AND r."programmId" = p.id
                  ORDER BY u."beantragtAm" DESC, u.id DESC) zeile) AS uebersteuerungen,
              (SELECT json_build_object(
                        'id', json_agg(k.id), 'code', json_agg(k.code),
                        'aktivAb', json_agg(date_part('epoch', k."aktivAb") * 1000),
                        'entfallenAb', json_agg(date_part('epoch', k."entfallenAb") * 1000))
                 FROM (
                   SELECT k.*
                     FROM "Kontrolle" k
                    WHERE k.tenant_id = p.tenant_id AND k."programmId" = p.id
                    ORDER BY k.code, k.id) k) AS kontrollen,
              (SELECT json_build_object(
                        'kontrolleId', json_agg(s."kontrolleId"), 'id', json_agg(s.id),
                        'version', json_agg(s.version), 'titel', json_agg(s.titel),
                        'ziel', json_agg(left(s.ziel, 1)), 'art', json_agg(s.art),
                        'vorlageTurnus', json_agg(s."vorlageTurnus"),
                        'vorlageAnlass', json_agg(s."vorlageAnlass"),
                        'abweichungTurnus', json_agg(s."abweichungTurnus"),
                        'abweichungAnlass', json_agg(s."abweichungAnlass"),
                        'abweichungBegruendung', json_agg(s."abweichungBegruendung"),
                        'abweichungFreigegebenVon', json_agg(s."abweichungFreigegebenVon"),
                        'partei', json_agg(s.partei), 'schluessel', json_agg(s.schluessel),
                        'durchfuehrendId', json_agg(s."durchfuehrendId"),
                        'vertretungId', json_agg(s."vertretungId"),
                        'gegenzeichnerId', json_agg(s."gegenzeichnerId"),
                        'gegenzeichnungMandant', json_agg(s."gegenzeichnungMandant"),
                        'nachweis', json_agg(left(s.nachweis, 1)),
                        'mindestNachweise', json_agg(s."mindestNachweise"),
                        'ohneSchritte', json_agg(s.schritte = '[]'::jsonb),
                        'faelligNachTagen', json_agg(s."faelligNachTagen"),
                        'design', json_agg(s.design),
                        'gueltigAb', json_agg(date_part('epoch', s."gueltigAb") * 1000),
                        'gueltigBis', json_agg(date_part('epoch', s."gueltigBis") * 1000))
                 FROM (
                   SELECT s.*
                     FROM "Kontrolle" k
                     JOIN "KontrolleStand" s
                       ON s.tenant_id = k.tenant_id AND s."kontrolleId" = k.id
                    WHERE k.tenant_id = p.tenant_id AND k."programmId" = p.id
                    ORDER BY s.version, s.id) s) AS "kontrollStaende",
              (SELECT json_build_object(
                        'kontrolleId', json_agg(d."kontrolleId"), 'id', json_agg(d.id),
                        'kontrolleStandId', json_agg(d."kontrolleStandId"),
                        'periodeLabel', json_agg(d."periodeLabel"),
                        'periodeVon', json_agg(d."periodeVon" - DATE '1970-01-01'),
                        'periodeBis', json_agg(d."periodeBis" - DATE '1970-01-01'),
                        'faelligAm', json_agg(d."faelligAm" - DATE '1970-01-01'),
                        'status', json_agg(d.status),
                        'ausserplanmaessig', json_agg(d.ausserplanmaessig),
                        'anlass', json_agg(d.anlass),
                        'durchgefuehrtVon', json_agg(d."durchgefuehrtVon"),
                        'begonnenAm', json_agg(date_part('epoch', d."begonnenAm") * 1000),
                        'eingereichtAm', json_agg(date_part('epoch', d."eingereichtAm") * 1000),
                        'zurueckgewiesenAm', json_agg(date_part('epoch', d."zurueckgewiesenAm") * 1000),
                        'nachtragZuId', json_agg(d."nachtragZuId"),
                        'mandantBestaetigtVon', json_agg(d."mandantBestaetigtVon"),
                        'gegengezeichnetVon', json_agg(d."gegengezeichnetVon"),
                        'abgeschlossenAm', json_agg(date_part('epoch', d."abgeschlossenAm") * 1000),
                        'entfallenAm', json_agg(date_part('epoch', d."entfallenAm") * 1000),
                        'createdAt', json_agg(date_part('epoch', d."createdAt") * 1000))
                 FROM (
                   SELECT d.*
                     FROM "Kontrolle" k
                     JOIN "Durchfuehrung" d
                       ON d.tenant_id = k.tenant_id AND d."kontrolleId" = k.id
                    WHERE k.tenant_id = p.tenant_id AND k."programmId" = p.id
                      AND NOT (${nurOffene}::boolean AND coalesce(
                            CASE d.status
                              WHEN 'OHNE_BEFUND' THEN d."abgeschlossenAm" <= ${ende}::timestamp
                              WHEN 'MIT_BEFUND' THEN d."abgeschlossenAm" <= ${ende}::timestamp
                              WHEN 'ENTFALLEN' THEN d."entfallenAm" <= ${ende}::timestamp
                              WHEN 'GEPLANT' THEN d."periodeBis" > ${heute}::date
                                AND d."faelligAm" > ${addTage(heute, VORLAUF_TAGE)}::date
                            END, false))
                    ORDER BY d."periodeVon", d."createdAt", d.id) d) AS durchfuehrungen,
              (SELECT json_agg(zeile) FROM (
                 SELECT f.id, f.nummer, f.titel, f."durchfuehrungId", f."nachkontrolleId",
                        f.schwere, f.auswirkung, f.status, f.vertraulich, f."p153Entscheidung",
                        f."p153EntschiedenVon", f."p153EntschiedenAm", f."verwerfenBeantragtVon",
                        f."erfasstVon", f."erfasstAm", f."geschlossenAm"
                   FROM "Feststellung" f
                  WHERE f.tenant_id = p.tenant_id AND f."programmId" = p.id
                  ORDER BY f.nummer, f.id) zeile) AS feststellungen,
              (SELECT json_agg(zeile) FROM (
                 SELECT m."feststellungId", m.verantwortlich, m.frist, m.status, m."erledigtAm",
                        m."createdAt"
                   FROM "Feststellung" f
                   JOIN "Massnahme" m ON m.tenant_id = f.tenant_id AND m."feststellungId" = f.id
                  WHERE f.tenant_id = p.tenant_id AND f."programmId" = p.id
                  ORDER BY m."wiedervorlageNr", m.id) zeile) AS massnahmen,
              (SELECT json_agg(zeile) FROM (
                 SELECT e.id, e.nummer, e.typ, e.titel, e.quelle, e."gemeldetVon", e."gemeldetAm",
                        e.status, e."triagiertAm"
                   FROM "Ereignis" e
                  WHERE e.tenant_id = p.tenant_id AND e."programmId" = p.id
                    AND (e.status = 'NEU' OR e."triagiertAm" > ${ende}::timestamp)
                  ORDER BY e."gemeldetAm" DESC, e.id DESC) zeile) AS ereignisse,
              (SELECT json_agg(zeile) FROM (
                 SELECT b.id, b.nummer, b.status, b."createdAt", b."reviewAngefordertVon",
                        b."reviewAngefordertAm", b."freigegebenAm"
                   FROM "BeschreibungVersion" b
                  WHERE b.tenant_id = p.tenant_id AND b."programmId" = p.id
                  ORDER BY b."createdAt", b.id) zeile) AS beschreibungen
     ) inhalt
     WHERE p."mandantId" = ANY(${mandanten.map((m) => m.id)}::uuid[])`;
  return { mandanten, programme: new Map(zeilen.map((z) => [z.mandantId, z.inhalt])) };
}

// ---------------------------------------------------------------------------
// Form des JSON-Texts
// ---------------------------------------------------------------------------

/** Einzelwerte und kurze Listen: Kalendertage und Zeitpunkte als ISO-Text (UTC, ohne Zone). */
type AlsText<T> = T extends Date ? string : T;
type Zeile<T, K extends keyof T> = { [F in K]: AlsText<T[F]> };
/** Leere Listen liefert `json_agg` als `null`. */
type Liste<T> = T[] | null;
/**
 * Lange Listen: eine Liste je Spalte, alle gleich lang; Zeitpunkte in
 * Millisekunden, Kalendertage in Tagen seit 1970 (UTC).
 */
type AlsZahl<T> = T extends Date ? number : T;
type Spalten<T, K extends keyof T = keyof T> = { [F in K]: Liste<AlsZahl<T[F]>> };

type TeilbereichRoh = ProgrammRoh['teilbereiche'][number];
type ZielRoh = TeilbereichRoh['ziele'][number];
type RisikoRoh = ProgrammRoh['risiken'][number];
type RisikoStandRoh = RisikoRoh['staende'][number];
type KontrolleRoh = ProgrammRoh['kontrollen'][number];
type KontrolleStandRoh = KontrolleRoh['staende'][number];
type DurchfuehrungRoh = KontrolleRoh['durchfuehrungen'][number];
type FeststellungRoh = ProgrammRoh['feststellungen'][number];
type MassnahmeRoh = FeststellungRoh['massnahmen'][number];

type KontrollStandSpalten = Spalten<
  KontrolleStandRoh,
  | 'kontrolleId'
  | 'id'
  | 'version'
  | 'titel'
  | 'ziel'
  | 'art'
  | 'vorlageTurnus'
  | 'vorlageAnlass'
  | 'abweichungTurnus'
  | 'abweichungAnlass'
  | 'abweichungBegruendung'
  | 'abweichungFreigegebenVon'
  | 'partei'
  | 'schluessel'
  | 'durchfuehrendId'
  | 'vertretungId'
  | 'gegenzeichnerId'
  | 'gegenzeichnungMandant'
  | 'nachweis'
  | 'mindestNachweise'
  | 'faelligNachTagen'
  | 'design'
  | 'gueltigAb'
  | 'gueltigBis'
> &
  Spalten<{ ohneSchritte: boolean }>;
type DurchfuehrungSpalten = Spalten<DurchfuehrungRoh> & Spalten<{ kontrolleId: string }>;

interface ProgrammJson
  extends Zeile<
    ProgrammRoh,
    | 'id'
    | 'status'
    | 'paketVersion'
    | 'erklaerungsTurnus'
    | 'angemessenheitStichtag'
    | 'wirksamAb'
    | 'wirksamBis'
    | 'version1Am'
    | 'createdAt'
  > {
  teilbereich: Zeile<TeilbereichRoh, 'id' | 'name' | 'abgrenzung'> | null;
  ziele: Liste<
    Zeile<
      ZielRoh,
      'teilbereichId' | 'id' | 'risikoappetit' | 'freigabe' | 'freigegebenAm' | 'createdAt'
    >
  >;
  profile: Liste<Zeile<ProgrammRoh['profile'][number], 'antworten' | 'gueltigAb' | 'gueltigBis'>>;
  risiken: Spalten<
    RisikoRoh,
    | 'id'
    | 'code'
    | 'entscheidung'
    | 'ablehnungsgrund'
    | 'freigabe'
    | 'freigabeEingereichtVon'
    | 'aktivAb'
    | 'inaktivAb'
    | 'createdAt'
  >;
  risikoStaende: Spalten<
    RisikoStandRoh,
    'risikoId' | 'id' | 'titel' | 's' | 'w' | 'r' | 'gt' | 'gueltigAb' | 'gueltigBis'
  >;
  zuordnungen: Spalten<{ risikoId: string; kontrolleId: string }>;
  uebersteuerungen: Liste<
    Zeile<
      RisikoRoh['uebersteuerungen'][number],
      Exclude<keyof RisikoRoh['uebersteuerungen'][number], 'tenantId'>
    >
  >;
  kontrollen: Spalten<KontrolleRoh, 'id' | 'code' | 'aktivAb' | 'entfallenAb'>;
  kontrollStaende: KontrollStandSpalten;
  durchfuehrungen: DurchfuehrungSpalten;
  feststellungen: Liste<
    Zeile<
      FeststellungRoh,
      | 'id'
      | 'nummer'
      | 'titel'
      | 'durchfuehrungId'
      | 'nachkontrolleId'
      | 'schwere'
      | 'auswirkung'
      | 'status'
      | 'vertraulich'
      | 'p153Entscheidung'
      | 'p153EntschiedenVon'
      | 'p153EntschiedenAm'
      | 'verwerfenBeantragtVon'
      | 'erfasstVon'
      | 'erfasstAm'
      | 'geschlossenAm'
    >
  >;
  massnahmen: Liste<
    Zeile<
      MassnahmeRoh,
      'feststellungId' | 'verantwortlich' | 'frist' | 'status' | 'erledigtAm' | 'createdAt'
    >
  >;
  ereignisse: Liste<
    Zeile<
      ProgrammRoh['ereignisse'][number],
      | 'id'
      | 'nummer'
      | 'typ'
      | 'titel'
      | 'quelle'
      | 'gemeldetVon'
      | 'gemeldetAm'
      | 'status'
      | 'triagiertAm'
    >
  >;
  beschreibungen: Liste<
    Zeile<
      ProgrammRoh['beschreibungen'][number],
      | 'id'
      | 'nummer'
      | 'status'
      | 'createdAt'
      | 'reviewAngefordertVon'
      | 'reviewAngefordertAm'
      | 'freigegebenAm'
    >
  >;
}

// ---------------------------------------------------------------------------
// Platzhalter der nicht gelesenen Spalten
// ---------------------------------------------------------------------------

const EPOCHE = new Date(0);
const OHNE = { tenantId: '', programmId: '' };
const OHNE_PROGRAMM = { tenantId: '', mandantId: '', paketId: '', setupEntwurf: null, laender: [] };
const OHNE_TEILBEREICH = { ...OHNE, einschluesse: [], ausschluesse: [], createdAt: EPOCHE };
const OHNE_ZIEL = { tenantId: '', text: '', wesentlichkeitEur: 0, freigegebenVon: null };
const OHNE_PROFIL = { ...OHNE, id: '', version: 0, erstelltVon: null, createdAt: EPOCHE };
const OHNE_RISIKO = {
  ...OHNE,
  herkunft: 'KATALOG',
  kern: false,
  vorschlagsgrund: null,
  freigegebenVon: null,
  freigegebenAm: null,
  ownerId: null,
  neuBewerten: false,
  neuBewertenProfilStandId: null,
} as const;
const OHNE_RISIKOSTAND = {
  tenantId: '',
  version: 0,
  fehlerquelle: '',
  folge: '',
  normanker: null,
  modell: '',
  erstelltVon: null,
  createdAt: EPOCHE,
};
const OHNE_KONTROLLE = { ...OHNE, herkunft: 'KATALOG', createdAt: EPOCHE } as const;
const OHNE_KONTROLLSTAND = {
  tenantId: '',
  ausfuehrung: 'M',
  kennzahlen: null,
  toleranzEur: null,
  designVon: null,
  designAm: null,
  designBegruendung: null,
  erstelltVon: null,
  createdAt: EPOCHE,
} as const;
/** Statt der Schritte nur, ob es welche gibt (`pflichtattributLuecken`). */
const EIN_SCHRITT = [{ titel: '', hinweis: '' }];
const OHNE_FESTSTELLUNG = {
  ...OHNE,
  sachverhalt: '',
  quelle: 'KONTROLLE',
  quelleText: '',
  ereignisId: null,
  klasse: 'HINWEIS',
  ursache: null,
  p153Begruendung: null,
  p153Frist: null,
  verwerfenBegruendung: null,
  verwerfenBestaetigtVon: null,
  verwerfenAntragId: '',
} as const;
const OHNE_MASSNAHME = {
  id: '',
  tenantId: '',
  wiedervorlageNr: 0,
  beschreibung: '',
  erledigtVon: null,
};
const OHNE_EREIGNIS = {
  ...OHNE,
  beschreibung: '',
  ereignisDatum: EPOCHE,
  verwerfenBegruendung: null,
  verwerfenBeantragtVon: null,
  verwerfenAntragId: '',
  triagiertVon: null,
  folgen: [],
};
const OHNE_BESCHREIBUNG = {
  abschnitte: null,
  erstelltVon: null,
  reviewVon: null,
  reviewAm: null,
  freigabeAngefordertAm: null,
  freigegebenVon: null,
  snapshotSha256: null,
};

// ---------------------------------------------------------------------------
// JSON-Text → Rohdaten
// ---------------------------------------------------------------------------

const TAG_MS = 86_400_000;
const ausTagen = (tage: number) => new Date(tage * TAG_MS);
const ausMs = (ms: number) => new Date(Math.round(ms));
const ausMsOder = (ms: number | null | undefined) => (ms == null ? null : ausMs(ms));
const zeitpunkt = (s: string) => new Date(`${s}Z`);
const zeitpunktOder = (s: string | null) => (s === null ? null : zeitpunkt(s));
const kalendertag = (s: string) => new Date(`${s}T00:00:00Z`);
const kalendertagOder = (s: string | null) => (s === null ? null : kalendertag(s));

/** Zeilen aus den Spalten einer Liste. */
function zeilenAus<T extends object>(spalten: { [F in keyof T]: Liste<T[F]> }): T[] {
  const felder = Object.keys(spalten) as (keyof T)[];
  const laenge = spalten[felder[0]!]?.length ?? 0;
  return Array.from({ length: laenge }, (_, i) => {
    const zeile = {} as T;
    for (const f of felder) zeile[f] = spalten[f]![i]!;
    return zeile;
  });
}

/** Rohdaten eines Programms aus seinem JSON-Text, Listen in der Reihenfolge der Abfrage. */
export function leseProgramm(text: string): ProgrammRoh {
  const {
    teilbereich,
    ziele,
    risikoStaende,
    zuordnungen,
    uebersteuerungen,
    kontrollStaende,
    durchfuehrungen,
    massnahmen,
    ...z
  } = JSON.parse(text) as ProgrammJson;
  const risikoStaendeJe = gruppiere(zeilenAus(risikoStaende), (s) => s.risikoId);
  const paare = zeilenAus(zuordnungen);
  const jeRisiko = gruppiere(paare, (v) => v.risikoId);
  const jeKontrolle = gruppiere(paare, (v) => v.kontrolleId);
  const uebersteuerungenJe = gruppiere(uebersteuerungen ?? [], (u) => u.risikoId);
  const kontrollStaendeJe = gruppiere(leseKontrollStaende(kontrollStaende), (s) => s.kontrolleId);
  const durchfuehrungenJe = leseDurchfuehrungen(durchfuehrungen);
  const massnahmenJe = gruppiere(massnahmen ?? [], (m) => m.feststellungId);
  return {
    ...OHNE_PROGRAMM,
    ...z,
    angemessenheitStichtag: kalendertagOder(z.angemessenheitStichtag),
    wirksamAb: kalendertagOder(z.wirksamAb),
    wirksamBis: kalendertagOder(z.wirksamBis),
    version1Am: zeitpunktOder(z.version1Am),
    createdAt: zeitpunkt(z.createdAt),
    teilbereiche: teilbereich
      ? [
          {
            ...OHNE_TEILBEREICH,
            ...teilbereich,
            ziele: (ziele ?? [])
              .filter((x) => x.teilbereichId === teilbereich.id)
              .map((x) => ({
                ...OHNE_ZIEL,
                ...x,
                freigegebenAm: zeitpunktOder(x.freigegebenAm),
                createdAt: zeitpunkt(x.createdAt),
              })),
          },
        ]
      : [],
    profile: (z.profile ?? []).map((p) => ({
      ...OHNE_PROFIL,
      ...p,
      gueltigAb: zeitpunkt(p.gueltigAb),
      gueltigBis: zeitpunktOder(p.gueltigBis),
    })),
    risiken: zeilenAus(z.risiken).map((r) => ({
      ...OHNE_RISIKO,
      ...r,
      aktivAb: ausMs(r.aktivAb),
      inaktivAb: ausMsOder(r.inaktivAb),
      createdAt: ausMs(r.createdAt),
      staende: (risikoStaendeJe.get(r.id) ?? []).map((s) => ({
        ...OHNE_RISIKOSTAND,
        ...s,
        ...gueltigkeit(s),
      })),
      kontrollen: (jeRisiko.get(r.id) ?? []).map((v) => ({ tenantId: '', ...v })),
      uebersteuerungen: (uebersteuerungenJe.get(r.id) ?? []).map((u) => ({
        tenantId: '',
        ...u,
        beantragtAm: zeitpunkt(u.beantragtAm),
        entschiedenAm: zeitpunktOder(u.entschiedenAm),
        aufgehobenAm: zeitpunktOder(u.aufgehobenAm),
      })),
    })),
    kontrollen: zeilenAus(z.kontrollen).map((k) => ({
      ...OHNE_KONTROLLE,
      ...k,
      aktivAb: ausMs(k.aktivAb),
      entfallenAb: ausMsOder(k.entfallenAb),
      staende: kontrollStaendeJe.get(k.id) ?? [],
      risiken: (jeKontrolle.get(k.id) ?? []).map((v) => ({ tenantId: '', ...v })),
      durchfuehrungen: durchfuehrungenJe.get(k.id) ?? [],
    })),
    feststellungen: (z.feststellungen ?? []).map((f) => ({
      ...OHNE_FESTSTELLUNG,
      ...f,
      p153EntschiedenAm: zeitpunktOder(f.p153EntschiedenAm),
      erfasstAm: zeitpunkt(f.erfasstAm),
      geschlossenAm: zeitpunktOder(f.geschlossenAm),
      risiken: [],
      massnahmen: (massnahmenJe.get(f.id) ?? []).map((m) => ({
        ...OHNE_MASSNAHME,
        ...m,
        frist: kalendertag(m.frist),
        erledigtAm: zeitpunktOder(m.erledigtAm),
        createdAt: zeitpunkt(m.createdAt),
      })),
    })),
    ereignisse: (z.ereignisse ?? []).map((e) => ({
      ...OHNE_EREIGNIS,
      ...e,
      gemeldetAm: zeitpunkt(e.gemeldetAm),
      triagiertAm: zeitpunktOder(e.triagiertAm),
    })),
    beschreibungen: (z.beschreibungen ?? []).map((b) => ({
      ...OHNE_BESCHREIBUNG,
      ...b,
      createdAt: zeitpunkt(b.createdAt),
      reviewAngefordertAm: zeitpunktOder(b.reviewAngefordertAm),
      freigegebenAm: zeitpunktOder(b.freigegebenAm),
    })),
  };
}

const gueltigkeit = (s: { gueltigAb: number; gueltigBis: number | null }) => ({
  gueltigAb: ausMs(s.gueltigAb),
  gueltigBis: ausMsOder(s.gueltigBis),
});

/**
 * Kontrollstände aus den Spalten. Die beiden längsten Listen werden Feld für
 * Feld gebaut: `zeilenAus` ist bei so vielen Feldern mehrfach langsamer.
 */
function leseKontrollStaende(s: KontrollStandSpalten): KontrolleStandRoh[] {
  return (s.id ?? []).map((id, i) => ({
    ...OHNE_KONTROLLSTAND,
    kontrolleId: s.kontrolleId![i]!,
    id,
    version: s.version![i]!,
    titel: s.titel![i]!,
    ziel: s.ziel![i]!,
    art: s.art![i]!,
    vorlageTurnus: s.vorlageTurnus![i]!,
    vorlageAnlass: s.vorlageAnlass![i]!,
    abweichungTurnus: s.abweichungTurnus![i]!,
    abweichungAnlass: s.abweichungAnlass![i]!,
    abweichungBegruendung: s.abweichungBegruendung![i]!,
    abweichungFreigegebenVon: s.abweichungFreigegebenVon![i]!,
    partei: s.partei![i]!,
    schluessel: s.schluessel![i]!,
    durchfuehrendId: s.durchfuehrendId![i]!,
    vertretungId: s.vertretungId![i]!,
    gegenzeichnerId: s.gegenzeichnerId![i]!,
    gegenzeichnungMandant: s.gegenzeichnungMandant![i]!,
    nachweis: s.nachweis![i]!,
    mindestNachweise: s.mindestNachweise![i]!,
    faelligNachTagen: s.faelligNachTagen![i]!,
    design: s.design![i]!,
    gueltigAb: ausMs(s.gueltigAb![i]!),
    gueltigBis: ausMsOder(s.gueltigBis![i]!),
    schritte: s.ohneSchritte![i]! ? [] : EIN_SCHRITT,
  }));
}

/** Durchführungen je Kontrolle aus den Spalten. */
function leseDurchfuehrungen(s: DurchfuehrungSpalten): Map<string, DurchfuehrungRoh[]> {
  const je = new Map<string, DurchfuehrungRoh[]>();
  s.kontrolleId?.forEach((kontrolleId, i) => {
    const d: DurchfuehrungRoh = {
      id: s.id![i]!,
      kontrolleStandId: s.kontrolleStandId![i]!,
      periodeLabel: s.periodeLabel![i]!,
      periodeVon: ausTagen(s.periodeVon![i]!),
      periodeBis: ausTagen(s.periodeBis![i]!),
      faelligAm: ausTagen(s.faelligAm![i]!),
      status: s.status![i]!,
      ausserplanmaessig: s.ausserplanmaessig![i]!,
      anlass: s.anlass![i]!,
      durchgefuehrtVon: s.durchgefuehrtVon![i]!,
      begonnenAm: ausMsOder(s.begonnenAm![i]),
      eingereichtAm: ausMsOder(s.eingereichtAm![i]),
      zurueckgewiesenAm: ausMsOder(s.zurueckgewiesenAm![i]),
      nachtragZuId: s.nachtragZuId![i]!,
      mandantBestaetigtVon: s.mandantBestaetigtVon![i]!,
      gegengezeichnetVon: s.gegengezeichnetVon![i]!,
      abgeschlossenAm: ausMsOder(s.abgeschlossenAm![i]),
      entfallenAm: ausMsOder(s.entfallenAm![i]),
      createdAt: ausMs(s.createdAt![i]!),
    };
    const liste = je.get(kontrolleId);
    if (liste) liste.push(d);
    else je.set(kontrolleId, [d]);
  });
  return je;
}
