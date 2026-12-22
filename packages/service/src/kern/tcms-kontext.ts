// =============================================================================
// Tax-CMS-Kontext eines Mandanten zu einem Stichtag (bisher
// apps/web/src/server/kontext.ts). Alle Sichten im Mandantenkontext lesen aus
// dieser einen Quelle; Bewertungen, Frequenzen, Phasen und Lücken werden hier
// aus den Daten berechnet, nie gespeichert (AGENTS.md Regel 2).
//
// Rechte (TS-03, ADR 0001 §3.3/§5): Der Lader prüft selbst `kannLesen` für den
// Akteur des Dienstkontexts. Fremder Mandant, fremder Tenant, unbekannte ID:
// immer `NICHT_GEFUNDEN` (kein Existenz-Orakel). Vertrauliche Feststellungen
// sind für Nicht-Beteiligte bereits maskiert (`kannVertraulichLesen` mit
// `beteiligteVon` aus `rechte.ts`; die Kanzleileitung liest alle, tcms-s12):
// Sie enthalten nur, was auch der dedizierte Lesepfad zeigt (`maskiert: true`,
// Nummer, Status, Erfassung – RT-01), und Kennzahlen leiten aus ihnen keine
// Inhalte (Steuerwirkung, §-153, Schwere) ab.
//
// Personen: Das Ergebnis enthält nur IDs der kanzleikonsole; Anzeigenamen
// kommen über `ctx.personen` (im Dienst leer). Zuständigkeit (BT,
// Hauptbearbeitung) kennt das Tax-CMS nicht (ADR 0001 §5) – sie steht nur im
// Akteur (`cli.bt`/`cli.hb`).
//
// Das Ergebnis ist der interne Lesestand für Fachoperationen (mit `Date` und
// `Map`), keine HTTP-Antwort; der Endpunkt bildet ihn explizit ab.
// =============================================================================

import {
  DienstFehler,
  KontextEingabeSchema,
  type Akteur,
  type KontextEingabe,
  type PflichtattributLuecke,
} from '@tcms/contract';
import type { Prisma, Tx } from '@tcms/db';
import {
  abschnittHatText,
  addTage,
  betriebsStand,
  bewerte,
  bewerteGrundelemente,
  bewertePhasen,
  bewerteSchwelle,
  fernverkaeufeImJahr,
  GRUPPE_LABEL,
  hoeher,
  kalenderjahr,
  katalogRisiko,
  leiteFrequenzAb,
  monatSchluessel,
  p153Offen,
  pruflast,
  standNichtAktuell,
  statusAm,
  turnusVerstrichenSeit,
  ueber,
  type Abschnitt,
  type DurchfuehrungImBetrieb,
  type AnzeigeStatus,
  type BetriebsStand,
  type Design,
  type FrequenzAbleitung,
  type Frequenz,
  type Geschaeftsprofil,
  type GovernanceTyp,
  type GrundelementStatus,
  type Klasse,
  type Normanker,
  type PhasenInfo,
  type Pruflast,
  type RisikoBewertung,
  type RisikoGruppe,
  type SchwellenErgebnis,
  type Turnus,
  type Kennzahl,
} from '@tcms/domain';
import type { DienstKontext } from '../kontext';
import { beteiligteVon, kannLesen, kannVertraulichLesen, type MandantRolle } from '../rechte';
import { ladeKontaktRollen } from '../rollen';
import {
  ereignisZumStand,
  feststellungsStatusZumStand,
  folgeZumStand,
  KEINE_FRUEHEREN,
  KEINE_SPAETEREN,
  ladeFruehereEintraege,
  ladeSpaetereEintraege,
  massnahmenZumStand,
  massnahmenZurNachkontrolle,
  nachkontrolleZumStand,
  p153EntscheidungZumStand,
  vertraulichZumStand,
  wirksamBisZumStand,
  wuerdigungZumStand,
  zuweisungZumStand,
  type FruehereEintraege,
  type SpaetereEintraege,
} from './rueckrechnung';
import { planZumStand, vorhandenZumStand, type EntferntePeriode } from './rueckrechnung-plan';
import { beschreibungZumStand, zielFreigabeZumStand } from './rueckrechnung-programm';
import {
  risikoFreigabeZumStand,
  uebersteuerungZumStand,
  vorschlagsgrundZumStand,
} from './rueckrechnung-risiken';
import { pruefeEingabe as pruefeVertrag } from './eingabe';
import { offeneUndAbgelehnte, type KontextVorschlag } from './vorschlaege';
import { auditGrenze, heuteDatum, leseStand, tagesende } from './zeit';
import { gueltigerKontrollStand, zustaendigkeitsStand } from './zustaendigkeit';

export interface RisikoView {
  id: string;
  code: string;
  gruppe: RisikoGruppe;
  gruppeLabel: string;
  kern: boolean;
  herkunft: 'KATALOG' | 'BERATER';
  freigabe: 'IDENTIFIZIERT' | 'BEWERTET' | 'ZUR_FREIGABE' | 'FREIGEGEBEN';
  freigabeEingereichtVon: string | null;
  freigegebenVon: string | null;
  freigegebenAm: Date | null;
  ownerId: string | null;
  neuBewerten: boolean;
  vorschlagsgrund: string | null;
  standId: string;
  titel: string;
  fehlerquelle: string;
  folge: string;
  normanker: Normanker[];
  s: 'N' | 'M' | 'H';
  w: 'SELTEN' | 'MOEGLICH' | 'WAHRSCHEINLICH' | 'HAEUFIG';
  r: 1 | 2 | 3;
  gt: GovernanceTyp;
  gueltigAb: Date;
  kontrollIds: string[];
  bewertung: RisikoBewertung;
  /** Wirksame Nettoklasse für den Appetit (Betrieb ab Beginn des Wirksamkeitszeitraums). */
  netto: Klasse;
  ueberAppetit: boolean;
  uebersteuerungen: {
    id: string;
    sicht: 'DESIGN' | 'BETRIEB';
    klasse: Klasse;
    berechnet: Klasse;
    begruendung: string;
    status: 'BEANTRAGT' | 'FREIGEGEBEN' | 'ABGELEHNT' | 'AUFGEHOBEN';
    beantragtVon: string;
    beantragtAm: Date;
    entschiedenVon: string | null;
    entschiedenAm: Date | null;
    aufgehobenVon: string | null;
    aufgehobenAm: Date | null;
    /** Freigegeben gegen einen anderen als den heute berechneten Wert: nicht wirksam (Befund 4). */
    ueberholt: boolean;
  }[];
  offeneEreignisse: number;
  wirktAuf: string[];
}

export interface Schritt {
  titel: string;
  hinweis: string;
}

export type KennzahlDef = Kennzahl;

export interface KontrolleView {
  id: string;
  code: string;
  standId: string;
  version: number;
  titel: string;
  ziel: string;
  art: 'P' | 'D' | 'K';
  ausfuehrung: 'M' | 'IT' | 'A';
  vorlage: Frequenz;
  abweichung: {
    frequenz: Frequenz;
    begruendung: string | null;
    freigegebenVon: string | null;
  } | null;
  partei: 'KANZLEI' | 'MANDANT';
  schluessel: boolean;
  durchfuehrendId: string | null;
  vertretungId: string | null;
  gegenzeichnerId: string | null;
  gegenzeichnungMandant: boolean;
  nachweis: string;
  mindestNachweise: number;
  schritte: Schritt[];
  kennzahlen: KennzahlDef[];
  toleranzEur: number | null;
  faelligNachTagen: number;
  design: Design;
  designVon: string | null;
  designAm: Date | null;
  designBegruendung: string | null;
  risikoIds: string[];
  risikoCodes: string[];
  ableitung: FrequenzAbleitung;
  /** Effektive Frequenz nach freigegebener Abweichung. */
  frequenz: Frequenz;
  gt: GovernanceTyp | null;
  betrieb: BetriebsStand;
  /** Fälligkeit der ersten nicht geplanten Durchführung nach der letzten Periode (`turnusVerstrichenSeit`). */
  turnusVerstrichenSeit: Date | null;
  letzte: DurchfuehrungView | null;
  naechste: DurchfuehrungView | null;
  /** Nur im historischen Stand: eine spätere Neuplanung nennt ihre Perioden nicht lesbar. */
  planUnvollstaendig: boolean;
  pflichtattributeOk: boolean;
  /** Fehlende Pflichtattribute (`pflichtattributLuecken`); leer genau bei `pflichtattributeOk`. */
  pflichtattributeLuecken: PflichtattributLuecke[];
}

export interface DurchfuehrungView {
  id: string;
  kontrolleId: string;
  code: string;
  titel: string;
  periodeLabel: string;
  periodeVon: Date;
  periodeBis: Date;
  faelligAm: Date;
  status: string;
  anzeige: AnzeigeStatus;
  ausserplanmaessig: boolean;
  anlass: string | null;
  partei: 'KANZLEI' | 'MANDANT';
  durchfuehrendId: string | null;
  gegenzeichnerId: string | null;
  durchgefuehrtVon: string | null;
  gegengezeichnetVon: string | null;
  /** Bestätigung durch eine zweite Person beim Mandanten (nur bei Mandanten-Gegenzeichnung). */
  mandantBestaetigtVon: string | null;
  eingereichtAm: Date | null;
  abgeschlossenAm: Date | null;
  nachweise: number;
  mindestNachweise: number;
  gt: GovernanceTyp | null;
  schluessel: boolean;
  /**
   * Nur im historischen Stand: geplant am Stichtag, später durch eine Neuplanung entfernt
   * (kern/rueckrechnung-plan.ts). `id` ist keine Durchführungs-ID, ein Detail gibt es nicht.
   */
  entfernt: boolean;
}

/** Feststellung, die der Akteur lesen darf (nicht vertraulich oder beteiligt). */
export interface FeststellungView {
  maskiert: false;
  id: string;
  nummer: string;
  titel: string;
  sachverhalt: string;
  quelle: 'KONTROLLE' | 'EREIGNIS' | 'STICHPROBE' | 'HINWEIS' | 'AUSSENPRUEFUNG';
  quelleText: string;
  klasse: 'DESIGNMANGEL' | 'DURCHFUEHRUNGSMANGEL' | 'STEUERLICHER_FEHLER' | 'HINWEIS';
  schwere: Klasse;
  auswirkung: 'JA' | 'NEIN' | 'UNKLAR';
  status:
    | 'ERFASST'
    | 'IN_WUERDIGUNG'
    | 'MASSNAHMEN_OFFEN'
    | 'NACHKONTROLLE'
    | 'GESCHLOSSEN'
    | 'VERWORFEN';
  /** Vertraulich zum Stichtag. */
  vertraulich: boolean;
  /** Vertraulich heute; geschützt ist, was heute oder zum Stichtag vertraulich ist. */
  vertraulichAktuell: boolean;
  /**
   * Beteiligte Personen (`beteiligteVon`); eine vertrauliche Feststellung sehen
   * außerdem Kanzleileitung, zuständige BT und Hauptbearbeitung.
   */
  beteiligte: string[];
  p153Entscheidung: 'BERICHTIGUNG' | 'KEINE_PFLICHT' | 'WEITERE_KLAERUNG' | 'UEBERGABE' | null;
  p153Offen: boolean;
  massnahmenOffen: number;
  massnahmen: number;
  aeltesteFrist: Date | null;
  erfasstAm: Date;
  risikoCodes: string[];
}

/**
 * Vertrauliche Feststellung für Nicht-Beteiligte (Fachkonzept §13, RT-01):
 * dieselbe Information wie der dedizierte Lesepfad (`ladeFeststellungen`,
 * `maskiert: true`) – Nummer, Status und Erfassungszeitpunkt. Kein Titel,
 * keine Steuerwirkung, keine §-153-Angaben, keine Schwere oder Klasse, keine
 * Maßnahmen-Zähler oder Fristen, keine Risikocodes und keine Beteiligten.
 */
export interface FeststellungMaskiert {
  maskiert: true;
  id: string;
  nummer: string;
  vertraulich: true;
  status: FeststellungView['status'];
  erfasstAm: Date;
}

/** Feststellung im Kontext: lesbar oder maskiert (diskriminiert über `maskiert`). */
export type FeststellungSicht = FeststellungView | FeststellungMaskiert;

export interface EreignisView {
  id: string;
  nummer: string;
  typ: string;
  titel: string;
  beschreibung: string;
  quelle: 'PORTAL' | 'KONTROLLE' | 'STAMMDATEN' | 'RSS' | 'MANUELL';
  gemeldetVon: string | null;
  gemeldetAm: Date;
  ereignisDatum: Date;
  status: 'NEU' | 'IN_TRIAGE' | 'ERLEDIGT' | 'VERWORFEN';
  verwerfenBegruendung: string | null;
  triagiertVon: string | null;
  triagiertAm: Date | null;
  folgen: {
    id: string;
    art: string;
    ziel: string | null;
    text: string;
    zustaendig: string | null;
    frist: Date | null;
    status: 'VORGESCHLAGEN' | 'ANGELEGT' | 'ERLEDIGT' | 'VERWORFEN';
    objektId: string | null;
  }[];
}

export interface LandView {
  id: string;
  land: string;
  fernverkaeufeLfdEur: number;
  fernverkaeufeVorjahrEur: number;
  lagerSeit: string | null;
  oss: boolean;
  lokaleUstNr: boolean;
  zmRelevant: boolean;
  steuersaetzeGeprueftAm: Date | null;
  stand: Date;
  quelle: 'MANUELL' | 'CSV';
  erfasstVon: string | null;
  registrierung: 'VOLLSTAENDIG' | 'FEHLT' | 'PRUEFEN';
  /**
   * Kein Stand im Kalenderjahr des Stichtags: „laufendes Jahr“ und „Vorjahr“
   * meinen das Jahr von `stand`; die Summen rechnen sie um (`fernverkaeufeImJahr`).
   */
  nichtAktuell: boolean;
}

export interface BeschreibungView {
  id: string;
  nummer: string;
  status: 'ENTWURF' | 'KANZLEI_REVIEW' | 'BEIM_MANDANTEN' | 'FREIGEGEBEN' | 'ABGELOEST';
  abschnitte: Abschnitt[];
  createdAt: Date;
  erstelltVon: string | null;
  reviewAngefordertVon: string | null;
  reviewAngefordertAm: Date | null;
  reviewVon: string | null;
  reviewAm: Date | null;
  freigabeAngefordertAm: Date | null;
  freigegebenVon: string | null;
  freigegebenAm: Date | null;
  snapshotSha256: string | null;
}

/** Aktive Rolle eines Mandantenkontakts beim Mandanten (Zeile aus MandantKontaktRolle). */
export interface KontaktRolleView {
  kontaktId: string;
  rolle: MandantRolle;
  funktion: string | null;
}

export interface TcmsKontext {
  heute: Date;
  stand: Date;
  historisch: boolean;
  /** Mandantenanker (Stammdaten der kanzleikonsole, ADR 0001 §5). */
  mandant: {
    id: string;
    name: string;
    rechtsform: string;
    datevNr: string | null;
  };
  /**
   * Aktive Rollen der Mandantenseite (MandantKontaktRolle), nach Anlage
   * sortiert; ein Kontakt mit mehreren Rollen erscheint mehrfach.
   */
  kontaktRollen: KontaktRolleView[];
  /**
   * Anzeigenamen der im Kontext genannten Personen-IDs über `ctx.personen`
   * (im Dienst leer: die kanzleikonsole löst Namen auf).
   */
  namen: Map<string, string>;
  programm: {
    id: string;
    status: 'ENTWURF' | 'AKTIV';
    paketVersion: string;
    erklaerungsTurnus: Turnus;
    angemessenheitStichtag: Date | null;
    wirksamAb: Date | null;
    wirksamBis: Date | null;
    version1Am: Date | null;
    createdAt: Date;
  } | null;
  teilbereich: {
    id: string;
    name: string;
    abgrenzung: string;
    einschluesse: string[];
    ausschluesse: string[];
  } | null;
  ziele: {
    id: string;
    text: string;
    wesentlichkeitEur: number;
    risikoappetit: Klasse;
    freigabe: 'ENTWURF' | 'AUSSTEHEND' | 'FREIGEGEBEN';
    freigegebenAm: Date | null;
    freigegebenVon: string | null;
  }[];
  appetit: Klasse;
  profil: Geschaeftsprofil | null;
  profilGueltigAb: Date | null;
  risiken: RisikoView[];
  vorschlaege: KontextVorschlag[];
  kontrollen: KontrolleView[];
  durchfuehrungen: DurchfuehrungView[];
  /** Vertrauliche Feststellungen für Nicht-Beteiligte maskiert (RT-01). */
  feststellungen: FeststellungSicht[];
  ereignisse: EreignisView[];
  laender: LandView[];
  schwelle: SchwellenErgebnis;
  fernverkaeufeLfd: number;
  fernverkaeufeVorjahr: number;
  laenderStand: Date | null;
  laenderQuelle: 'MANUELL' | 'CSV' | null;
  beschreibungen: BeschreibungView[];
  phasen: PhasenInfo[];
  aktivePhase: number;
  grundelemente: GrundelementStatus[];
  prueflast: Pruflast[];
  zeitraum: {
    monat: number;
    monate: number;
    relevante: number;
    ohneBefund: number;
    mitBefund: number;
    offen: number;
    ohneGegenzeichnung: number;
    ueberfaellig: number;
    fehlendeNachweise: number;
    /**
     * Codes wiederkehrender Kontrollen (Turnus ≠ KEIN) ohne jede – auch
     * geplante – nicht entfallene Durchführung mit Fälligkeit im Zeitraum
     * (+ 60 Tage Nachlauf) oder darin endender Periode; leer, solange der Zeitraum
     * zum Stand nicht begonnen hat.
     */
    ohneDurchfuehrung: string[];
    /** Summe der Nachweise abgeschlossener Durchführungen (ohne/mit Befund) im Zeitraum. */
    nachweise: number;
    /** Entfallene Durchführungen im Zeitraum (zählen nicht als „ohne Befund"). */
    entfallen: number;
  } | null;
  /** Objekte, die wegen des Stichtags ausgeblendet sind. */
  ausgeblendet: number;
}

function gueltig<T extends { gueltigAb: Date; gueltigBis: Date | null }>(
  liste: T[],
  ende: Date,
): T | undefined {
  return liste
    .filter(
      (s) =>
        s.gueltigAb.getTime() <= ende.getTime() &&
        (s.gueltigBis == null || s.gueltigBis.getTime() > ende.getTime()),
    )
    .sort((a, b) => b.gueltigAb.getTime() - a.gueltigAb.getTime())[0];
}

/**
 * Fehlende Pflichtattribute eines Kontrollstands (Fachkonzept §6), in der
 * festen Reihenfolge des Vertrags: Ziel, Schritte, Nachweisanforderung,
 * durchführende Person, Vertretung (verschieden), bei Schlüsselkontrollen eine
 * Gegenzeichnung (andere Person oder beim Mandanten). Einzige Quelle für
 * `pflichtattributeOk` und die Liste.
 */
export function pflichtattributLuecken(ks: {
  ziel: string;
  schritte: readonly unknown[];
  nachweis: string;
  durchfuehrendId: string | null;
  vertretungId: string | null;
  gegenzeichnerId: string | null;
  gegenzeichnungMandant: boolean;
  schluessel: boolean;
}): PflichtattributLuecke[] {
  const luecken: PflichtattributLuecke[] = [];
  if (!ks.ziel) luecken.push('Ziel');
  if (ks.schritte.length === 0) luecken.push('Schritte');
  if (!ks.nachweis) luecken.push('Nachweisanforderung');
  if (!ks.durchfuehrendId) luecken.push('durchführende Person');
  if (!ks.vertretungId || ks.vertretungId === ks.durchfuehrendId)
    luecken.push('Vertretung (verschieden von der durchführenden Person)');
  if (
    ks.schluessel &&
    !ks.gegenzeichnungMandant &&
    (!ks.gegenzeichnerId || ks.gegenzeichnerId === ks.durchfuehrendId)
  )
    luecken.push('Gegenzeichnung (Pflicht bei Schlüsselkontrollen)');
  return luecken;
}

/** Nachlauf nach dem Wirksamkeitszeitraum: Fälligkeiten bis 60 Tage nach dessen Ende zählen mit. */
const NACHLAUF_MS = 60 * 86_400_000;

function monatePlus(d: Date, n: number): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
}

/** Prüft die Eingabe; Feldfehler als `UNGUELTIG` (wie der Dienst bei zod-Fehlern). */
function pruefeEingabe(eingabe: unknown): { mandantId: string; stand: string | undefined } {
  const { mandantId, stand } = pruefeVertrag(KontextEingabeSchema, eingabe, Infinity);
  return { mandantId: mandantId.toLowerCase(), stand };
}

/**
 * Was der Kontext je Programm aus der Datenbank braucht (eine Abfrage, auch für Blöcke);
 * große Spalten, die `berechne` nicht liest (`snapshot` der Beschreibungsversionen,
 * Schritte und Werte der Durchführungen), bleiben in der Datenbank.
 * Jede Liste in fester Reihenfolge mit der ID als letzter Stufe (Verknüpfungen: der
 * andere Schlüssel): Ohne ORDER BY hinge sie vom Abfrageplan ab, Einzel- und
 * Blockabfrage lieferten verschiedene Reihenfolgen, und Bausteine eingefrorener
 * Beschreibungen (SHA-256) hingen davon ab (tcms-s9, `__tests__/reihenfolge.test.ts`).
 */
const PROGRAMM_INHALT = {
  teilbereiche: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: { ziele: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
  },
  profile: { orderBy: [{ version: 'asc' }, { id: 'asc' }] },
  risiken: {
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
    include: {
      staende: { orderBy: [{ version: 'asc' }, { id: 'asc' }] },
      kontrollen: { orderBy: { kontrolleId: 'asc' } },
      uebersteuerungen: { orderBy: [{ beantragtAm: 'desc' }, { id: 'desc' }] },
    },
  },
  kontrollen: {
    orderBy: [{ code: 'asc' }, { id: 'asc' }],
    include: {
      staende: { orderBy: [{ version: 'asc' }, { id: 'asc' }] },
      risiken: { orderBy: { risikoId: 'asc' } },
      // Nur die Felder, die `berechne` liest – ohne Schritte, Werte und Texte der Durchführung.
      durchfuehrungen: {
        orderBy: [{ periodeVon: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          kontrolleStandId: true,
          periodeLabel: true,
          periodeVon: true,
          periodeBis: true,
          faelligAm: true,
          status: true,
          ausserplanmaessig: true,
          anlass: true,
          durchgefuehrtVon: true,
          begonnenAm: true,
          eingereichtAm: true,
          zurueckgewiesenAm: true,
          nachtragZuId: true,
          mandantBestaetigtVon: true,
          gegengezeichnetVon: true,
          abgeschlossenAm: true,
          entfallenAm: true,
          createdAt: true,
          _count: { select: { nachweise: { where: { entferntAm: null } } } },
        },
      },
    },
  },
  feststellungen: {
    orderBy: [{ nummer: 'asc' }, { id: 'asc' }],
    include: {
      massnahmen: { orderBy: [{ wiedervorlageNr: 'asc' }, { id: 'asc' }] },
      risiken: { orderBy: { risikoId: 'asc' }, include: { risiko: true } },
    },
  },
  ereignisse: {
    include: { folgen: { orderBy: { id: 'asc' } } },
    orderBy: [{ gemeldetAm: 'desc' }, { id: 'desc' }],
  },
  laender: { orderBy: [{ land: 'asc' }, { stand: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }] },
  // Ohne den eingefrorenen Inhalt (`snapshot`): Den liest nur der Lesepfad der Beschreibung.
  beschreibungen: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      nummer: true,
      status: true,
      abschnitte: true,
      createdAt: true,
      erstelltVon: true,
      reviewAngefordertVon: true,
      reviewAngefordertAm: true,
      reviewVon: true,
      reviewAm: true,
      freigabeAngefordertAm: true,
      freigegebenVon: true,
      freigegebenAm: true,
      snapshotSha256: true,
    },
  },
} as const satisfies Prisma.TcmsProgrammInclude;

type ProgrammRoh = Prisma.TcmsProgrammGetPayload<{ include: typeof PROGRAMM_INHALT }>;
type KontrolleRoh = ProgrammRoh['kontrollen'][number];

/**
 * Zeile einer später entfernten geplanten Durchführung (sie war unberührt): Periode und
 * Fälligkeit aus dem Audit der Neuplanung; nennt es keine Fälligkeit (Altbestand), wie bei der
 * Planung aus dem Kontrollstand.
 */
function entfernteDurchfuehrung(
  kontrolleId: string,
  stand: KontrolleRoh['staende'][number],
  p: EntferntePeriode,
): KontrolleRoh['durchfuehrungen'][number] {
  return {
    id: `${kontrolleId}:${p.label}`,
    kontrolleStandId: stand.id,
    periodeLabel: p.label,
    periodeVon: p.von,
    periodeBis: p.bis,
    faelligAm: p.faelligAm ?? addTage(p.bis, stand.faelligNachTagen),
    status: 'GEPLANT',
    ausserplanmaessig: false,
    anlass: null,
    durchgefuehrtVon: null,
    begonnenAm: null,
    eingereichtAm: null,
    zurueckgewiesenAm: null,
    nachtragZuId: null,
    mandantBestaetigtVon: null,
    gegengezeichnetVon: null,
    abgeschlossenAm: null,
    entfallenAm: null,
    createdAt: stand.gueltigAb,
    _count: { nachweise: 0 },
  };
}
type MandantRoh = { id: string; name: string; rechtsform: string; datevNr: string | null };
type KontaktRoh = { kontaktId: string; rolle: MandantRolle; funktion: string | null };

/**
 * Lädt den Tax-CMS-Kontext eines Mandanten zum Stichtag `stand` (Standard:
 * heute laut `ctx.uhr`; ein Stand ab heute ist der aktuelle Stand). Nur mit
 * `kannLesen` des Akteurs; sonst – wie bei unbekanntem Mandanten –
 * `DienstFehler('NICHT_GEFUNDEN')`. Ein Mandant ohne Programm liefert einen
 * leeren Kontext (`programm: null`).
 */
export async function ladeKontext(
  ctx: DienstKontext,
  eingabe: KontextEingabe,
): Promise<TcmsKontext> {
  const { mandantId, stand: standIso } = pruefeEingabe(eingabe);
  const tx = ctx.tx;
  // Rechte vor dem ersten Lesezugriff auf Daten des Mandanten (TS-03).
  const rollen = await ladeKontaktRollen(tx, ctx.akteur);
  if (!kannLesen(ctx.akteur, mandantId, rollen)) throw new DienstFehler('NICHT_GEFUNDEN');

  const heute = heuteDatum(ctx.uhr);
  const { stand, historisch } = leseStand(standIso, heute);
  // RLS beschränkt auf den Tenant des Akteurs: ein Mandant eines anderen Tenants ist hier unsichtbar.
  const mandant = await tx.mandant.findFirst({ where: { id: mandantId } });
  if (!mandant) throw new DienstFehler('NICHT_GEFUNDEN');
  const kontakte = await tx.mandantKontaktRolle.findMany({
    where: { mandantId, aktiv: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { kontaktId: true, rolle: true, funktion: true },
  });
  const programm = await tx.tcmsProgramm.findFirst({
    where: { mandantId },
    orderBy: { createdAt: 'desc' },
    include: PROGRAMM_INHALT,
  });
  // Historischer Stand: Zustände, die die Zeilen nur heute tragen, aus späteren
  // Audit-Einträgen zurückrechnen (kern/rueckrechnung.ts); im aktuellen Stand ohne Abfrage.
  const auditZeit = { historisch, auditEnde: auditGrenze(stand, heute) };
  const spaeter = programm
    ? await ladeSpaetereEintraege(tx, [programm.id], auditZeit)
    : KEINE_SPAETEREN;
  const frueher = programm
    ? await ladeFruehereEintraege(tx, [programm.id], auditZeit, spaeter)
    : KEINE_FRUEHEREN;
  const k = berechne(
    { heute, stand, historisch },
    ctx.akteur,
    mandant,
    kontakte,
    programm,
    spaeter,
    frueher,
    programm && historisch
      ? await spaetereNachweise(tx, programm.id, tagesende(stand))
      : KEINE_NACHWEISE,
  );
  return vollende(ctx, k, true);
}

const KEINE_NACHWEISE: ReadonlyMap<string, number> = new Map();

/** Erst nach dem Stichtag angehängte Nachweise je Durchführung (eine Abfrage je Programm). */
async function spaetereNachweise(
  tx: Tx,
  programmId: string,
  ende: Date,
): Promise<ReadonlyMap<string, number>> {
  const zeilen = await tx.nachweis.groupBy({
    by: ['durchfuehrungId'],
    where: {
      entferntAm: null,
      hochgeladenAm: { gt: ende },
      durchfuehrung: { kontrolle: { programmId } },
    },
    _count: { _all: true },
  });
  return new Map(zeilen.map((z) => [z.durchfuehrungId, z._count._all]));
}

/** Zugang zu einem Mandanten in einem mandantenübergreifenden Lesepfad. */
export interface KontextZugang {
  mandantId: string;
  /** Akteur mit Bezug auf genau diesen Mandanten (Rechte und Maskierung). */
  akteur: Akteur;
}

/** Mandanten je Block in `jeAktuellerKontext` (Abfragen und Speicher je Block begrenzt). */
export const KONTEXT_BLOCK = 50;

/**
 * Lädt die aktuellen Kontexte (Stand heute) mehrerer Mandanten in Blöcken zu
 * `KONTEXT_BLOCK` Mandanten – je Block eine feste Zahl Abfragen statt einer je
 * Mandant – und ruft `fn` je Kontext auf; die Rohdaten eines Blocks werden
 * danach verworfen. Rechte je Mandant wie `ladeKontext` (`kannLesen` und
 * Maskierung mit dem Akteur des Zugangs); Mandanten ohne Leserecht, unbekannte
 * oder doppelte werden ausgelassen, ohne das zu verraten. `Mandant.aktiv` wirkt
 * hier wie überall nicht: Welche Mandanten eine Person betreut, bestimmt allein
 * die kanzleikonsole (Liste und `cli`, ADR 0001 §5). Namen werden hier nicht
 * aufgelöst (`namen` bleibt leer).
 */
export async function jeAktuellerKontext(
  ctx: DienstKontext,
  zugaenge: readonly KontextZugang[],
  fn: (k: TcmsKontext, akteur: Akteur) => void,
  opts: { blockGroesse?: number } = {},
): Promise<void> {
  const groesse = Math.max(1, Math.min(opts.blockGroesse ?? KONTEXT_BLOCK, KONTEXT_BLOCK));
  const tx = ctx.tx;
  const rollen = await ladeKontaktRollen(tx, ctx.akteur);
  const zugangJe = new Map<string, Akteur>();
  for (const z of zugaenge) {
    const id = z.mandantId.toLowerCase();
    if (!zugangJe.has(id) && kannLesen(z.akteur, id, rollen)) zugangJe.set(id, z.akteur);
  }
  const heute = heuteDatum(ctx.uhr);
  const ids = [...zugangJe.keys()];
  for (let i = 0; i < ids.length; i += groesse) {
    const block = ids.slice(i, i + groesse);
    const mandanten = await tx.mandant.findMany({
      where: { id: { in: block } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, name: true, rechtsform: true, datevNr: true },
    });
    if (mandanten.length === 0) continue;
    const vorhanden = mandanten.map((m) => m.id);
    const kontakte = await tx.mandantKontaktRolle.findMany({
      where: { mandantId: { in: vorhanden }, aktiv: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { mandantId: true, kontaktId: true, rolle: true, funktion: true },
    });
    const programme = await tx.tcmsProgramm.findMany({
      where: { mandantId: { in: vorhanden } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: PROGRAMM_INHALT,
    });
    const programmJe = new Map<string, ProgrammRoh>();
    for (const p of programme) if (!programmJe.has(p.mandantId)) programmJe.set(p.mandantId, p);
    for (const m of mandanten) {
      const akteur = zugangJe.get(m.id)!;
      const k = berechne(
        { heute, stand: heute, historisch: false },
        akteur,
        m,
        kontakte.filter((x) => x.mandantId === m.id),
        programmJe.get(m.id) ?? null,
        KEINE_SPAETEREN,
        KEINE_FRUEHEREN,
        KEINE_NACHWEISE,
      );
      fn(await vollende(ctx, k, false), akteur);
    }
  }
}

/**
 * Berechnet den Kontext aus den Rohdaten (rein, ohne Datenbank). `akteur`
 * bestimmt nur die Sicht auf vertrauliche Feststellungen (Maskierung und die
 * daraus abgeleiteten Kennzahlen), nie Rechte zum Laden. `spaeter` sind die
 * Audit-Einträge nach dem Stichtag, `frueher` die Belege davor (beide nur im
 * historischen Stand, sonst leer), `nachweiseDanach` die Zahl der erst danach
 * angehängten Nachweise je Durchführung.
 */
function berechne(
  zeit: { heute: Date; stand: Date; historisch: boolean },
  akteur: Akteur,
  mandant: MandantRoh,
  kontakte: readonly KontaktRoh[],
  programm: ProgrammRoh | null,
  spaeter: SpaetereEintraege,
  frueher: FruehereEintraege,
  nachweiseDanach: ReadonlyMap<string, number>,
): TcmsKontext {
  const { heute, stand, historisch } = zeit;
  const ende = tagesende(stand);
  const leer: TcmsKontext = {
    heute,
    stand,
    historisch,
    mandant: {
      id: mandant.id,
      name: mandant.name,
      rechtsform: mandant.rechtsform,
      datevNr: mandant.datevNr,
    },
    kontaktRollen: kontakte.map((k) => ({
      kontaktId: k.kontaktId,
      rolle: k.rolle,
      funktion: k.funktion,
    })),
    namen: new Map(),
    programm: null,
    teilbereich: null,
    ziele: [],
    appetit: 'MITTEL',
    profil: null,
    profilGueltigAb: null,
    risiken: [],
    vorschlaege: [],
    kontrollen: [],
    durchfuehrungen: [],
    feststellungen: [],
    ereignisse: [],
    laender: [],
    schwelle: bewerteSchwelle(0, 0),
    fernverkaeufeLfd: 0,
    fernverkaeufeVorjahr: 0,
    laenderStand: null,
    laenderQuelle: null,
    beschreibungen: [],
    phasen: [],
    aktivePhase: 1,
    grundelemente: [],
    prueflast: [],
    zeitraum: null,
    ausgeblendet: 0,
  };
  if (!programm) return leer;

  const nachStand = (id: string) => spaeter.get(id) ?? [];
  const bisStand = (id: string) => frueher.get(id) ?? [];
  let ausgeblendet = 0;
  const tb = programm.teilbereiche[0] ?? null;
  // Freigabe zum Stichtag: Anzeige, Phase und Grundelement rechnen mit derselben.
  const ziele = (tb?.ziele ?? [])
    .filter((z) => z.createdAt.getTime() <= ende.getTime())
    .map((z) => ({ ...z, ...zielFreigabeZumStand(z, nachStand(z.teilbereichId), ende) }));
  const appetit = ziele.reduce<Klasse>((a, z) => hoeher(a, z.risikoappetit), 'GERING');
  const profilStand = gueltig(programm.profile, ende);
  const betriebAktiv = programm.wirksamAb != null && programm.wirksamAb.getTime() <= ende.getTime();
  // Damaliges Ende, falls der Zeitraum nach dem Stichtag fortgesetzt wurde.
  const wirksamBis = wirksamBisZumStand(programm.wirksamBis, nachStand(programm.id));

  // ---- Durchführungen (Status zum Stichtag) ----
  const kontrollStandJe = new Map<
    string,
    (typeof programm.kontrollen)[number]['staende'][number]
  >();
  for (const k of programm.kontrollen) {
    // Wie die Operationen: aktuell der offene Stand, historisch der zum Stichtag gültige.
    const s = gueltigerKontrollStand(k.staende, stand, heute);
    if (s) kontrollStandJe.set(k.id, s);
  }

  // Nachkontrollen der Feststellungen je Durchführung zum Stichtag (gefüllt, sobald alle bekannt sind).
  const nachkontrollenJe = new Map<string, DurchfuehrungImBetrieb['nachkontrollen'][number][]>();
  const planUnvollstaendig = new Set<string>();
  const alleDurchf: (DurchfuehrungView & {
    periodeVonRaw: Date;
    zeit: DurchfuehrungImBetrieb;
  })[] = [];
  for (const k of programm.kontrollen) {
    const aktuell = kontrollStandJe.get(k.id);
    if (!aktuell) continue;
    const standJe = new Map(k.staende.map((s) => [s.id, s]));
    // Plan zum Stichtag: Eine spätere Neuplanung oder Fortsetzung des Zeitraums nimmt weder
    // geplante Perioden weg noch fügt sie neue hinzu. Entfernte Zeilen entstehen neu aus dem
    // zum Stichtag gültigen Kontrollstand (Inhalt, Fälligkeit).
    const plan = planZumStand(nachStand(k.id));
    if (plan.unvollstaendig) planUnvollstaendig.add(k.id);
    const entfernte = plan.entfernt.map((p) => entfernteDurchfuehrung(k.id, aktuell, p));
    const entfernteIds = new Set(entfernte.map((d) => d.id));
    const zeilen = entfernte.length
      ? [...k.durchfuehrungen, ...entfernte].sort(
          (a, b) => a.periodeVon.getTime() - b.periodeVon.getTime(),
        )
      : k.durchfuehrungen;
    for (const d of zeilen) {
      if (!vorhandenZumStand(d, ende, plan.spaeterAngelegt)) {
        ausgeblendet++;
        continue;
      }
      const nachkontrollen: DurchfuehrungImBetrieb['nachkontrollen'][number][] = [];
      nachkontrollenJe.set(d.id, nachkontrollen);
      const zeit: DurchfuehrungImBetrieb = {
        id: d.id,
        nachtragZuId: d.nachtragZuId,
        angelegtAm: d.createdAt,
        ausserplanmaessig: d.ausserplanmaessig,
        gegengezeichnetVon: d.gegengezeichnetVon,
        nachkontrollen,
        periodeVon: d.periodeVon,
        status: d.status,
        periodeBis: d.periodeBis,
        faelligAm: d.faelligAm,
        begonnenAm: d.begonnenAm,
        eingereichtAm: d.eingereichtAm,
        zurueckgewiesenAm: d.zurueckgewiesenAm,
        abgeschlossenAm: d.abgeschlossenAm,
        entfallenAm: d.entfallenAm,
      };
      // Inhalt (Titel, Mindestnachweise) aus dem geplanten Stand der Durchführung,
      // Zuständigkeit offener Durchführungen aus dem zum Stichtag gültigen Stand,
      // abgeschlossener aus ihrem eigenen – dieselbe Regel wie die Operationen
      // (`kern/zustaendigkeit.ts`).
      const eigener = standJe.get(d.kontrolleStandId) ?? aktuell;
      const ks = zustaendigkeitsStand(zeit, eigener, k.staende, stand, heute);
      const vor = (x: Date | null) => (x && x.getTime() <= ende.getTime() ? x : null);
      alleDurchf.push({
        id: d.id,
        kontrolleId: k.id,
        code: k.code,
        titel: eigener.titel,
        periodeLabel: d.periodeLabel,
        periodeVon: d.periodeVon,
        periodeBis: d.periodeBis,
        faelligAm: d.faelligAm,
        status: d.status,
        anzeige: statusAm(zeit, stand),
        ausserplanmaessig: d.ausserplanmaessig,
        anlass: d.anlass,
        partei: ks.partei,
        durchfuehrendId: ks.durchfuehrendId,
        gegenzeichnerId: ks.gegenzeichnungMandant ? ks.vertretungId : ks.gegenzeichnerId,
        // Im historischen Stand Personen nur, soweit ihr Schritt zum Stichtag geschehen war.
        durchgefuehrtVon:
          !historisch || vor(d.begonnenAm) || vor(d.eingereichtAm) ? d.durchgefuehrtVon : null,
        gegengezeichnetVon: !historisch || vor(d.abgeschlossenAm) ? d.gegengezeichnetVon : null,
        mandantBestaetigtVon: !historisch || vor(d.abgeschlossenAm) ? d.mandantBestaetigtVon : null,
        eingereichtAm: vor(d.eingereichtAm),
        abgeschlossenAm: vor(d.abgeschlossenAm),
        nachweise: d._count.nachweise - (nachweiseDanach.get(d.id) ?? 0),
        mindestNachweise: eigener.mindestNachweise,
        gt: null,
        schluessel: aktuell.schluessel,
        entfernt: entfernteIds.has(d.id),
        periodeVonRaw: d.periodeVon,
        zeit,
      });
    }
  }

  for (const f of programm.feststellungen) {
    const liste = f.durchfuehrungId && nachkontrollenJe.get(f.durchfuehrungId);
    if (!liste || f.erfasstAm.getTime() > ende.getTime()) continue;
    const spaetere = nachStand(f.id);
    if (feststellungsStatusZumStand(f, spaetere, ende) === 'VERWORFEN') continue;
    liste.push({
      id: nachkontrolleZumStand(f, [...bisStand(f.id), ...spaetere], (id) =>
        nachkontrollenJe.has(id),
      ),
      massnahmen: massnahmenZurNachkontrolle(f.massnahmen, ende),
    });
  }

  // ---- Risiken (Stand) ----
  type RoherStand = (typeof programm.risiken)[number]['staende'][number];
  const risikoStaende = new Map<string, RoherStand>();
  const aktiveRisiken = programm.risiken.filter((r) => {
    if (r.entscheidung !== 'UEBERNOMMEN') return false;
    if (r.aktivAb.getTime() > ende.getTime()) {
      ausgeblendet++;
      return false;
    }
    if (r.inaktivAb && r.inaktivAb.getTime() <= ende.getTime()) return false;
    const s = gueltig(r.staende, ende);
    if (!s) return false;
    risikoStaende.set(r.id, s);
    return true;
  });
  const bruttoJe = new Map<string, { code: string; gt: GovernanceTyp; brutto: Klasse }>();
  for (const r of aktiveRisiken) {
    const s = risikoStaende.get(r.id)!;
    const b = bewerte(s.s, s.w, s.r as 1 | 2 | 3, []);
    bruttoJe.set(r.id, { code: r.code, gt: s.gt, brutto: b.brutto.klasse });
  }

  // ---- Kontrollen ----
  const periodeTurnus = programm.erklaerungsTurnus;
  const alleZeiten = alleDurchf.map((d) => d.zeit);
  const kontrollen: KontrolleView[] = [];
  for (const k of programm.kontrollen) {
    const ks = kontrollStandJe.get(k.id);
    if (
      !ks ||
      k.aktivAb.getTime() > ende.getTime() ||
      (k.entfallenAb && k.entfallenAb.getTime() <= ende.getTime())
    ) {
      if (k.aktivAb.getTime() > ende.getTime()) ausgeblendet++;
      continue;
    }
    const risikoIds = k.risiken.map((x) => x.risikoId).filter((id) => bruttoJe.has(id));
    const vorlage: Frequenz = { turnus: ks.vorlageTurnus, anlass: ks.vorlageAnlass };
    const ableitung = leiteFrequenzAb(
      vorlage,
      risikoIds.map((id) => bruttoJe.get(id)!),
      periodeTurnus,
    );
    const abweichung =
      ks.abweichungTurnus != null
        ? {
            frequenz: { turnus: ks.abweichungTurnus, anlass: ks.abweichungAnlass ?? false },
            begruendung: ks.abweichungBegruendung,
            freigegebenVon: ks.abweichungFreigegebenVon,
          }
        : null;
    const frequenz = abweichung?.freigegebenVon ? abweichung.frequenz : ableitung.effektiv;
    const eigene = alleDurchf.filter((d) => d.kontrolleId === k.id);
    for (const d of eigene) d.gt = ableitung.gt;
    const verstrichenSeit = turnusVerstrichenSeit(
      eigene.filter((d) => !d.ausserplanmaessig),
      { turnus: frequenz.turnus, faelligNachTagen: ks.faelligNachTagen },
      stand,
    );
    // Reihenfolge und Einordnung legt die Domain fest (planmäßig, Zusatz- und Nachkontrolle).
    const betrieb = betriebsStand(
      eigene.map((d) => d.zeit),
      stand,
      alleZeiten,
      verstrichenSeit != null,
    );
    const sortiert = [...eigene].sort((a, b) => a.faelligAm.getTime() - b.faelligAm.getTime());
    const letzte =
      [...sortiert]
        .reverse()
        .find(
          (d) =>
            d.anzeige === 'OHNE_BEFUND' ||
            d.anzeige === 'MIT_BEFUND' ||
            d.anzeige === 'ZUR_GEGENZEICHNUNG',
        ) ?? null;
    const naechste =
      sortiert.find(
        (d) =>
          d.anzeige === 'FAELLIG' ||
          d.anzeige === 'UEBERFAELLIG' ||
          d.anzeige === 'IN_DURCHFUEHRUNG' ||
          d.anzeige === 'ZURUECKGEWIESEN',
      ) ??
      sortiert.find((d) => d.anzeige === 'GEPLANT') ??
      null;
    const schritte = (ks.schritte as unknown as Schritt[]) ?? [];
    const luecken = pflichtattributLuecken({ ...ks, schritte });
    kontrollen.push({
      id: k.id,
      code: k.code,
      standId: ks.id,
      version: ks.version,
      titel: ks.titel,
      ziel: ks.ziel,
      art: ks.art,
      ausfuehrung: ks.ausfuehrung,
      vorlage,
      abweichung,
      partei: ks.partei,
      schluessel: ks.schluessel,
      durchfuehrendId: ks.durchfuehrendId,
      vertretungId: ks.vertretungId,
      gegenzeichnerId: ks.gegenzeichnerId,
      gegenzeichnungMandant: ks.gegenzeichnungMandant,
      nachweis: ks.nachweis,
      mindestNachweise: ks.mindestNachweise,
      schritte,
      kennzahlen: (ks.kennzahlen as unknown as KennzahlDef[]) ?? [],
      toleranzEur: ks.toleranzEur == null ? null : Number(ks.toleranzEur),
      faelligNachTagen: ks.faelligNachTagen,
      design: ks.design,
      designVon: ks.designVon,
      designAm: ks.designAm,
      designBegruendung: ks.designBegruendung,
      risikoIds,
      risikoCodes: risikoIds.map((id) => bruttoJe.get(id)!.code).sort(),
      ableitung,
      frequenz,
      gt: ableitung.gt,
      betrieb,
      turnusVerstrichenSeit: verstrichenSeit,
      letzte: letzte ? stripD(letzte) : null,
      naechste: naechste ? stripD(naechste) : null,
      planUnvollstaendig: planUnvollstaendig.has(k.id),
      pflichtattributeOk: luecken.length === 0,
      pflichtattributeLuecken: luecken,
    });
  }
  kontrollen.sort((a, b) => a.code.localeCompare(b.code));
  const kontrolleJe = new Map(kontrollen.map((k) => [k.id, k]));

  // ---- Ereignisse (Stand zum Stichtag, kern/rueckrechnung.ts) ----
  const ereignisse: EreignisView[] = programm.ereignisse
    .filter((e) => {
      if (e.gemeldetAm.getTime() > ende.getTime()) {
        ausgeblendet++;
        return false;
      }
      return true;
    })
    .map((e) => ({
      id: e.id,
      nummer: e.nummer,
      typ: e.typ,
      titel: e.titel,
      beschreibung: e.beschreibung,
      quelle: e.quelle,
      gemeldetVon: e.gemeldetVon,
      gemeldetAm: e.gemeldetAm,
      ereignisDatum: e.ereignisDatum,
      ...ereignisZumStand(e, nachStand(e.id), ende, bisStand(e.id)),
      folgen: e.folgen.flatMap((f) => {
        const amStand = folgeZumStand(f, nachStand(f.id), ende, {
          ereignis: nachStand(e.id),
          frueher: bisStand(f.id),
        });
        if (!amStand) return [];
        return [
          {
            id: f.id,
            art: f.art,
            ziel: f.ziel,
            text: f.text,
            ...zuweisungZumStand(amStand.status, f),
            ...amStand,
          },
        ];
      }),
    }));

  // ---- Bewertungen ----
  const offeneEreignisseJe = new Map<string, number>();
  for (const e of ereignisse) {
    if (e.status === 'ERLEDIGT' || e.status === 'VERWORFEN') continue;
    for (const f of e.folgen) {
      if (f.ziel && f.status !== 'ERLEDIGT' && f.status !== 'VERWORFEN')
        offeneEreignisseJe.set(f.ziel, (offeneEreignisseJe.get(f.ziel) ?? 0) + 1);
    }
  }

  const risiken: RisikoView[] = aktiveRisiken.map((r) => {
    const s = risikoStaende.get(r.id)!;
    const kat = katalogRisiko(r.code);
    const ks = r.kontrollen
      .map((x) => kontrolleJe.get(x.kontrolleId))
      .filter((x): x is KontrolleView => !!x);
    // Anträge und Entscheidungen zum Stichtag (Liste: jüngster Antrag zuerst).
    const uebers = r.uebersteuerungen
      .filter((u) => u.beantragtAm.getTime() <= ende.getTime())
      .map((u) => ({ ...u, ...uebersteuerungZumStand(u, ende) }));
    const fuerNetto = ks.map((k) => ({
      code: k.code,
      art: k.art,
      design: k.design,
      schluessel: k.schluessel,
      betrieb: k.betrieb,
    }));
    // Berechnete Nettoklassen ohne Übersteuerung (Regel 2).
    const basis = bewerte(s.s, s.w, s.r as 1 | 2 | 3, fuerNetto);
    const berechnetJe = { DESIGN: basis.nettoDesign.klasse, BETRIEB: basis.nettoBetrieb.klasse };
    // Eine Übersteuerung ist gegen genau einen berechneten Wert freigegeben
    // (`berechnet`). Ändert er sich (Neubewertung, Designbeurteilung, Betrieb
    // der Kontrollen), ist sie überholt: Es gilt der berechnete Wert, bis eine
    // neue Übersteuerung freigegeben ist (Befund 4). Eine ältere Freigabe lebt
    // dadurch nicht wieder auf.
    const geltend = (sicht: 'DESIGN' | 'BETRIEB') =>
      uebers.find((u) => u.sicht === sicht && u.status === 'FREIGEGEBEN') ?? null;
    const wirksamU = (sicht: 'DESIGN' | 'BETRIEB') => {
      const u = geltend(sicht);
      return u && u.berechnet === berechnetJe[sicht] ? u.klasse : null;
    };
    const ueberholt = (u: (typeof uebers)[number]) =>
      u.status === 'FREIGEGEBEN' && u.berechnet !== berechnetJe[u.sicht];
    const bewertung = bewerte(s.s, s.w, s.r as 1 | 2 | 3, fuerNetto, {
      design: wirksamU('DESIGN'),
      betrieb: wirksamU('BETRIEB'),
    });
    const netto = betriebAktiv ? bewertung.wirksamBetrieb : bewertung.wirksamDesign;
    const gruppe = (kat?.gruppe ?? (r.code.split('-')[1] as RisikoGruppe)) || 'UST';
    return {
      id: r.id,
      code: r.code,
      gruppe,
      gruppeLabel: GRUPPE_LABEL[gruppe] ?? gruppe,
      kern: r.kern,
      herkunft: r.herkunft,
      ...risikoFreigabeZumStand(r, nachStand(r.id), bisStand(r.id)),
      ownerId: r.ownerId,
      neuBewerten: r.neuBewerten,
      vorschlagsgrund: r.vorschlagsgrund,
      standId: s.id,
      titel: s.titel,
      fehlerquelle: s.fehlerquelle,
      folge: s.folge,
      normanker: (s.normanker as unknown as Normanker[]) ?? [],
      s: s.s,
      w: s.w,
      r: s.r as 1 | 2 | 3,
      gt: s.gt,
      gueltigAb: s.gueltigAb,
      kontrollIds: ks.map((k) => k.id),
      bewertung,
      netto,
      ueberAppetit: ueber(netto, appetit),
      uebersteuerungen: uebers.map((u) => ({
        id: u.id,
        sicht: u.sicht,
        klasse: u.klasse,
        berechnet: u.berechnet,
        begruendung: u.begruendung,
        beantragtVon: u.beantragtVon,
        beantragtAm: u.beantragtAm,
        entschiedenVon: u.entschiedenVon,
        entschiedenAm: u.entschiedenAm,
        status: u.status,
        aufgehobenVon: u.aufgehobenVon,
        aufgehobenAm: u.aufgehobenAm,
        ueberholt: ueberholt(u),
      })),
      offeneEreignisse: offeneEreignisseJe.get(r.code) ?? 0,
      wirktAuf: kat?.wirktAuf ?? [],
    };
  });
  risiken.sort((a, b) => a.code.localeCompare(b.code));

  const vorschlaege = offeneUndAbgelehnte(
    profilStand?.antworten,
    programm.risiken.map((r) => ({
      ...r,
      vorschlagsgrund: vorschlagsgrundZumStand(r, nachStand(r.id), bisStand(r.id)),
    })),
    ende,
  );

  // ---- Feststellungen ----
  const alleFeststellungen: FeststellungView[] = programm.feststellungen
    .filter((f) => {
      if (f.erfasstAm.getTime() > ende.getTime()) {
        ausgeblendet++;
        return false;
      }
      return true;
    })
    .map((f) => {
      // Stand zum Stichtag (kern/rueckrechnung.ts, wie Liste und Detail der Feststellungen).
      const spaetere = nachStand(f.id);
      const wuerdigung = wuerdigungZumStand(f, spaetere);
      const p153Entscheidung = p153EntscheidungZumStand(f, spaetere, ende);
      const massnahmen = massnahmenZumStand(f.massnahmen, ende);
      const statusAmStand = feststellungsStatusZumStand(f, spaetere, ende);
      // Maßnahmen einer zum Stichtag verworfenen Feststellung sind nicht mehr zu erledigen.
      const verworfen = statusAmStand === 'VERWORFEN';
      return {
        maskiert: false as const,
        id: f.id,
        nummer: f.nummer,
        titel: f.titel,
        sachverhalt: f.sachverhalt,
        quelle: f.quelle,
        quelleText: f.quelleText,
        klasse: f.klasse,
        schwere: wuerdigung.schwere,
        auswirkung: wuerdigung.auswirkung,
        status: statusAmStand,
        vertraulich: vertraulichZumStand(f, spaetere),
        vertraulichAktuell: f.vertraulich,
        beteiligte: beteiligteVon(f),
        p153Entscheidung,
        // „Weitere Klärung“ lässt die Würdigung offen (eine Regel, @tcms/domain).
        p153Offen: p153Offen(
          { ...f, auswirkung: wuerdigung.auswirkung, status: statusAmStand },
          ende,
        ),
        massnahmenOffen: verworfen ? 0 : massnahmen.offen.length,
        massnahmen: massnahmen.bestand.length,
        aeltesteFrist: verworfen ? null : massnahmen.aeltesteFrist,
        erfasstAm: f.erfasstAm,
        risikoCodes: f.risiken.map((x) => x.risiko.code).sort(),
      };
    })
    .sort((a, b) => b.nummer.localeCompare(a.nummer));
  // Vertraulichkeit (Fachkonzept §13, RT-01): Nicht-Beteiligte sehen nur, was
  // der dedizierte Lesepfad zeigt. Maskiert wird hier im Service, bevor eine
  // Sicht oder Kennzahl entsteht – nicht erst in der Oberfläche.
  const feststellungen: FeststellungSicht[] = alleFeststellungen.map((f) =>
    (f.vertraulich || f.vertraulichAktuell) &&
    !kannVertraulichLesen(akteur, mandant.id, f.beteiligte)
      ? maskiereFeststellung(f)
      : f,
  );
  const lesbareFeststellungen = feststellungen.filter((f): f is FeststellungView => !f.maskiert);

  // ---- Länder (jüngster Stand je Land bis zum Stichtag) ----
  // Jüngster = größtes (Datenstand, createdAt, id) wie im Länder-Monitor
  // (`ladeLaender`, Schreibprüfung `gesehenerStandId`); die Liste ist danach
  // aufsteigend sortiert, bei Gleichstand gewinnt also die spätere Zeile.
  const laenderJe = new Map<string, (typeof programm.laender)[number]>();
  for (const l of programm.laender) {
    if (l.stand.getTime() > ende.getTime() || l.createdAt.getTime() > ende.getTime()) continue;
    const bisher = laenderJe.get(l.land);
    if (
      !bisher ||
      l.stand.getTime() > bisher.stand.getTime() ||
      (l.stand.getTime() === bisher.stand.getTime() && l.createdAt >= bisher.createdAt)
    )
      laenderJe.set(l.land, l);
  }
  const jahr = kalenderjahr(stand);
  const laender: LandView[] = [...laenderJe.values()]
    .map((l) => ({
      id: l.id,
      land: l.land,
      fernverkaeufeLfdEur: Number(l.fernverkaeufeLfdEur),
      fernverkaeufeVorjahrEur: Number(l.fernverkaeufeVorjahrEur),
      lagerSeit: l.lagerSeit,
      oss: l.oss,
      lokaleUstNr: l.lokaleUstNr,
      zmRelevant: l.zmRelevant,
      steuersaetzeGeprueftAm: l.steuersaetzeGeprueftAm,
      stand: l.stand,
      quelle: l.quelle,
      erfasstVon: l.erfasstVon,
      registrierung: (l.lagerSeit && !l.lokaleUstNr
        ? 'FEHLT'
        : !l.steuersaetzeGeprueftAm
          ? 'PRUEFEN'
          : 'VOLLSTAENDIG') as LandView['registrierung'],
      nichtAktuell: standNichtAktuell(l.stand, jahr),
    }))
    .sort((a, b) => b.fernverkaeufeLfdEur - a.fernverkaeufeLfdEur);
  const { lfd: fernverkaeufeLfd, vorjahr: fernverkaeufeVorjahr } = fernverkaeufeImJahr(
    jahr,
    laender.map((l) => ({
      land: l.land,
      lfd: l.fernverkaeufeLfdEur,
      vorjahr: l.fernverkaeufeVorjahrEur,
      stand: l.stand,
    })),
  );
  const laenderStand = laender.reduce<Date | null>(
    (m, l) => (!m || l.stand > m ? l.stand : m),
    null,
  );

  // ---- Beschreibungen ----
  const beschreibungen: BeschreibungView[] = programm.beschreibungen
    .filter((b) => b.createdAt.getTime() <= ende.getTime())
    .map((b, _i, alle) => {
      const z = historisch
        ? beschreibungZumStand(b, alle, nachStand(b.id), bisStand(b.id), ende)
        : b;
      return {
        id: b.id,
        nummer: b.nummer,
        status: z.status,
        abschnitte: (b.abschnitte as unknown as Abschnitt[]) ?? [],
        createdAt: b.createdAt,
        erstelltVon: b.erstelltVon,
        reviewAngefordertVon: z.reviewAngefordertVon,
        reviewAngefordertAm: z.reviewAngefordertAm,
        reviewVon: z.reviewVon,
        reviewAm: z.reviewAm,
        freigabeAngefordertAm: z.freigabeAngefordertAm,
        freigegebenVon: z.freigegebenVon,
        freigegebenAm: z.freigegebenAm,
        // Eingefroren wird erst mit der Anforderung der Freigabe.
        snapshotSha256: historisch && !z.freigabeAngefordertAm ? null : b.snapshotSha256,
      };
    });
  const freigegebene = beschreibungen.filter((b) => b.freigegebenAm);
  const letzteFreigabe = freigegebene[freigegebene.length - 1] ?? null;
  const aktuelleBeschreibung = beschreibungen[beschreibungen.length - 1] ?? null;

  // ---- Zeitraum und Lücken ----
  // Regeln der Prüfungsvorbereitung (bisher in der Demo-Seite): Durchführungen
  // zählen, wenn ihre Fälligkeit im Wirksamkeitszeitraum liegt, mit 60 Tagen
  // Nachlauf für Fälligkeiten nach Periodenende, oder ihre Periode darin endet:
  // Eine nachgeplante wird erst ab dem Tag der Planung fällig, das kann nach
  // dem Nachlauf sein (`geplanteDurchfuehrung`). Feststellungen gehen nicht
  // ein; die Zahlen verraten daher nichts Vertrauliches (RT-01).
  const durchfuehrungen = alleDurchf.map(stripD);
  const ueberfaellig = durchfuehrungen.filter((d) => d.anzeige === 'UEBERFAELLIG').length;
  let zeitraum: TcmsKontext['zeitraum'] = null;
  if (programm.wirksamAb && wirksamBis) {
    const ab = programm.wirksamAb;
    const bis = wirksamBis;
    const imFenster = (d: DurchfuehrungView) =>
      (d.faelligAm >= ab && d.faelligAm.getTime() <= bis.getTime() + NACHLAUF_MS) ||
      (d.periodeBis >= ab && d.periodeBis <= bis);
    const begonnen = ab.getTime() <= ende.getTime();
    const mitDurchfuehrung = new Set(
      durchfuehrungen
        .filter((d) => imFenster(d) && d.anzeige !== 'ENTFALLEN')
        .map((d) => d.kontrolleId),
    );
    const faelligGeworden = durchfuehrungen.filter((d) => imFenster(d) && d.anzeige !== 'GEPLANT');
    const abgeschlossen = faelligGeworden.filter(
      (d) => d.anzeige === 'OHNE_BEFUND' || d.anzeige === 'MIT_BEFUND',
    );
    const monate =
      (bis.getUTCFullYear() - ab.getUTCFullYear()) * 12 + bis.getUTCMonth() - ab.getUTCMonth() + 1;
    const monat = Math.max(
      0,
      Math.min(
        monate,
        (stand.getUTCFullYear() - ab.getUTCFullYear()) * 12 +
          stand.getUTCMonth() -
          ab.getUTCMonth() +
          1,
      ),
    );
    const imZeitraum = faelligGeworden.filter((d) => d.anzeige !== 'ENTFALLEN');
    zeitraum = {
      monat,
      monate,
      relevante: imZeitraum.length,
      ohneBefund: imZeitraum.filter((d) => d.anzeige === 'OHNE_BEFUND').length,
      mitBefund: imZeitraum.filter((d) => d.anzeige === 'MIT_BEFUND').length,
      offen: imZeitraum.filter((d) => d.anzeige !== 'OHNE_BEFUND' && d.anzeige !== 'MIT_BEFUND')
        .length,
      ohneGegenzeichnung: imZeitraum.filter((d) => d.anzeige === 'ZUR_GEGENZEICHNUNG').length,
      ueberfaellig: imZeitraum.filter((d) => d.anzeige === 'UEBERFAELLIG').length,
      fehlendeNachweise: imZeitraum.filter(
        (d) =>
          (d.anzeige === 'OHNE_BEFUND' ||
            d.anzeige === 'MIT_BEFUND' ||
            d.anzeige === 'ZUR_GEGENZEICHNUNG') &&
          d.nachweise < d.mindestNachweise,
      ).length,
      ohneDurchfuehrung: begonnen
        ? kontrollen
            .filter((k) => k.frequenz.turnus !== 'KEIN' && !mitDurchfuehrung.has(k.id))
            .map((k) => k.code)
        : [],
      nachweise: abgeschlossen.reduce((summe, d) => summe + d.nachweise, 0),
      entfallen: faelligGeworden.filter((d) => d.anzeige === 'ENTFALLEN').length,
    };
  }

  // ---- Phasen ----
  const ueberAppetitOhneKontrolle = risiken.filter((r) => {
    if (!ueber(r.bewertung.brutto.klasse, appetit)) return false;
    return !r.kontrollIds.some((id) => {
      const k = kontrolleJe.get(id);
      return k && k.pflichtattributeOk && k.design !== 'NICHT_BEURTEILT';
    });
  }).length;
  const { phasen, aktiv } = bewertePhasen({
    teilbereichAbgegrenzt: !!tb && tb.abgrenzung.trim().length > 0,
    profilErfasst: !!profilStand,
    zieleGesamt: ziele.length,
    zieleFreigegeben: ziele.filter((z) => z.freigabe === 'FREIGEGEBEN').length,
    vorschlaegeOffen: vorschlaege.filter((v) => v.entscheidung === 'VORGESCHLAGEN').length,
    risikenAktiv: risiken.length,
    risikenOhneBewertung: 0,
    risikenNichtFreigegeben: risiken.filter((r) => r.freigabe !== 'FREIGEGEBEN').length,
    risikenUeberAppetitOhneKontrolle: ueberAppetitOhneKontrolle,
    kontrollenOhnePflichtattribute: kontrollen.filter((k) => !k.pflichtattributeOk).length,
    beschreibungFreigegeben: !!letzteFreigabe,
    beschreibungVersion: letzteFreigabe?.nummer ?? null,
    angemessenheitStichtag:
      programm.angemessenheitStichtag && programm.angemessenheitStichtag.getTime() <= ende.getTime()
        ? programm.angemessenheitStichtag
        : null,
    wirksamAb: programm.wirksamAb,
    wirksamBis,
    durchfuehrungenImZeitraum: zeitraum?.relevante ?? 0,
    heute: stand,
  });

  // ---- Grundelemente ----
  const abs = new Map((aktuelleBeschreibung?.abschnitte ?? []).map((a) => [a.key, a]));
  const kultur = kontrollen.find((k) => k.code === 'K-EC-22');
  const verstrichen = kontrollen.filter((k) => k.turnusVerstrichenSeit != null).length;
  const grundelemente = bewerteGrundelemente({
    abschnittGefuellt: {
      kultur: abschnittHatText(abs.get('kultur')),
      ziele: abschnittHatText(abs.get('ziele')),
      risiken: abschnittHatText(abs.get('risiken')),
      programm: abschnittHatText(abs.get('programm')),
      organisation: abschnittHatText(abs.get('organisation')),
      kommunikation: abschnittHatText(abs.get('kommunikation')),
      ueberwachung: abschnittHatText(abs.get('ueberwachung')),
    },
    zieleNichtFreigegeben: ziele.filter((z) => z.freigabe !== 'FREIGEGEBEN').length,
    risikenOhneBewertung: 0,
    risikenNichtFreigegeben: risiken.filter((r) => r.freigabe !== 'FREIGEGEBEN').length,
    kontrollenOhneDesign: kontrollen.filter(
      (k) => k.design === 'NICHT_BEURTEILT' && k.code !== 'K-EC-22',
    ).length,
    durchfuehrungenUeberfaellig: ueberfaellig,
    kontrollenOhneVertretung: kontrollen.filter(
      (k) => !k.vertretungId || k.vertretungId === k.durchfuehrendId,
    ).length,
    // Kennzahlen (RT-01): Status und Zahl der Maßnahmen zeigt auch der
    // dedizierte Lesepfad für maskierte Feststellungen (Status, Wiedervorlagen),
    // daher zählen hier alle. Die offene §-153-Würdigung verrät dagegen die
    // Steuerwirkung und zählt nur lesbare Feststellungen – sonst ergäbe die
    // Differenz zu den sichtbaren Einträgen den Inhalt einer vertraulichen.
    feststellungenOhneMassnahme: alleFeststellungen.filter(
      (f) => f.massnahmen === 0 && f.status !== 'VERWORFEN' && f.status !== 'GESCHLOSSEN',
    ).length,
    p153Offen: lesbareFeststellungen.filter((f) => f.p153Offen).length,
    zusatz: {
      ...(kultur && kultur.design === 'NICHT_BEURTEILT'
        ? { kultur: ['Kenntnisnahme Steuerrichtlinie (K-EC-22) ohne Designbeurteilung'] }
        : {}),
      ...(verstrichen > 0
        ? { programm: [`${verstrichen} Kontrolle(n) ohne weitere Planung, Turnus verstrichen`] }
        : {}),
    },
  });

  // ---- Prüflast (laufender Monat und die zwei folgenden) ----
  const last = durchfuehrungen.map((d) => ({
    faelligAm: d.faelligAm,
    gt: d.gt,
    ausserplanmaessig: d.ausserplanmaessig,
    entfallen: d.anzeige === 'ENTFALLEN',
  }));
  const prueflast = [0, 1, 2].map((i) => pruflast(last, monatSchluessel(monatePlus(stand, i))));

  return {
    ...leer,
    programm: {
      id: programm.id,
      status: programm.status,
      paketVersion: programm.paketVersion,
      erklaerungsTurnus: programm.erklaerungsTurnus,
      angemessenheitStichtag: programm.angemessenheitStichtag,
      wirksamAb: programm.wirksamAb,
      wirksamBis,
      version1Am: programm.version1Am,
      createdAt: programm.createdAt,
    },
    teilbereich: tb
      ? {
          id: tb.id,
          name: tb.name,
          abgrenzung: tb.abgrenzung,
          einschluesse: tb.einschluesse,
          ausschluesse: tb.ausschluesse,
        }
      : null,
    ziele: ziele.map((z) => ({
      id: z.id,
      text: z.text,
      wesentlichkeitEur: z.wesentlichkeitEur,
      risikoappetit: z.risikoappetit,
      freigabe: z.freigabe,
      freigegebenAm: z.freigegebenAm,
      freigegebenVon: z.freigegebenVon,
    })),
    appetit,
    profil: (profilStand?.antworten as unknown as Geschaeftsprofil) ?? null,
    profilGueltigAb: profilStand?.gueltigAb ?? null,
    risiken,
    vorschlaege,
    kontrollen,
    durchfuehrungen,
    feststellungen,
    ereignisse,
    laender,
    schwelle: bewerteSchwelle(fernverkaeufeLfd, fernverkaeufeVorjahr),
    fernverkaeufeLfd,
    fernverkaeufeVorjahr,
    laenderStand,
    laenderQuelle: laender[0]?.quelle ?? null,
    beschreibungen,
    phasen,
    aktivePhase: aktiv,
    grundelemente,
    prueflast,
    zeitraum,
    ausgeblendet,
  };
}

/**
 * Maskierte Sicht einer vertraulichen Feststellung (RT-01). Ausdrückliche
 * Positivliste der Felder des dedizierten Lesepfads: Ein neues Feld der
 * Feststellung gelangt so nie ungeplant in die maskierte Sicht.
 */
export function maskiereFeststellung(
  f: Pick<FeststellungView, 'id' | 'nummer' | 'status' | 'erfasstAm'>,
): FeststellungMaskiert {
  return {
    maskiert: true,
    id: f.id,
    nummer: f.nummer,
    vertraulich: true,
    status: f.status,
    erfasstAm: f.erfasstAm,
  };
}

/**
 * Letzter Schritt jedes Ladens: die Anzeigenamen der genannten Personen über
 * `ctx.personen` auflösen. Maskierte Feststellungen nennen keine Personen
 * (wer beteiligt ist, gehört selbst zum vertraulichen Inhalt).
 */
async function vollende(
  ctx: DienstKontext,
  k: TcmsKontext,
  mitNamen: boolean,
): Promise<TcmsKontext> {
  const ids = new Set<string>();
  const merke = (...liste: (string | null | undefined)[]) => {
    for (const id of liste) if (id) ids.add(id);
  };
  for (const f of k.feststellungen) if (!f.maskiert) merke(...f.beteiligte);
  merke(...k.kontaktRollen.map((r) => r.kontaktId));
  for (const z of k.ziele) merke(z.freigegebenVon);
  for (const r of k.risiken) {
    merke(r.freigabeEingereichtVon, r.freigegebenVon, r.ownerId);
    for (const u of r.uebersteuerungen) merke(u.beantragtVon, u.entschiedenVon);
  }
  for (const x of k.kontrollen) {
    merke(x.durchfuehrendId, x.vertretungId, x.gegenzeichnerId, x.designVon);
    merke(x.abweichung?.freigegebenVon);
  }
  for (const d of k.durchfuehrungen) {
    merke(d.durchfuehrendId, d.gegenzeichnerId, d.durchgefuehrtVon, d.gegengezeichnetVon);
    merke(d.mandantBestaetigtVon);
  }
  for (const e of k.ereignisse) {
    merke(e.gemeldetVon, e.triagiertVon, ...e.folgen.map((f) => f.zustaendig));
  }
  for (const l of k.laender) merke(l.erfasstVon);
  for (const b of k.beschreibungen) {
    merke(b.erstelltVon, b.reviewAngefordertVon, b.reviewVon, b.freigegebenVon);
  }
  const namen =
    mitNamen && ids.size > 0
      ? await ctx.personen.namen([...ids].sort())
      : new Map<string, string>();
  return { ...k, namen };
}

function stripD(
  d: DurchfuehrungView & { periodeVonRaw?: Date; zeit?: unknown },
): DurchfuehrungView {
  const {
    periodeVonRaw: _a,
    zeit: _b,
    ...rest
  } = d as DurchfuehrungView & { periodeVonRaw?: Date; zeit?: unknown };
  return rest;
}
