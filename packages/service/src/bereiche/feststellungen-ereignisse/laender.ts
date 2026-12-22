// =============================================================================
// Länder-Monitor (Fachkonzept S12): Länderstände lesen und manuell erfassen.
// Jede Erfassung legt einen neuen LandStand an; frühere Stände bleiben
// unverändert (AGENTS.md Regel 3). Ein neues Lagerland (T-02) und ein
// Schwellenwechsel der EU-Fernverkäufe (T-04) lösen Ereignisse aus.
// Schreibende Operationen sperren das Programm (TS-05: keine doppelte
// Aufnahme eines Landes, keine Stände auf veralteter Grundlage).
// =============================================================================

import {
  DienstFehler,
  nichtBerechtigt,
  LaenderLesenSchema,
  LandHinzufuegenSchema,
  LandStaendeSchema,
  type LaenderLesen,
  type Laender,
  type LandEingabe,
  type LandHinzufuegenEingabe,
  type LandStaendeEingabe,
  type LandStaendeErgebnis,
  type LandStand,
} from '@tcms/contract';
import type { Tx } from '@tcms/db';
import {
  bewerteSchwelle,
  EU_LAENDER,
  EU_LIEFERSCHWELLE_EUR,
  fernverkaeufeImJahr,
  fmtEurGanz,
  fmtMonatJahr,
  istEuAusland,
  kalenderjahr,
  LAND_NAME,
  landCode,
  standNichtAktuell,
} from '@tcms/domain';
import type { Protokoll } from '../../audit';
import { ladeKontext, type EreignisView, type TcmsKontext } from '../../kern/tcms-kontext';
import { spaeterErklaerteIds } from '../../kern/rueckrechnung';
import { auditGrenze, heuteDatum, leseStand, tagesende } from '../../kern/zeit';
import type { DienstKontext } from '../../kontext';
import { kannBearbeiten, liestAlleVertraulichen } from '../../rechte';
import { legeEreignisAn } from './ereignisse';
import {
  alsTag,
  isoTag,
  isoTagOderNull,
  isoZeit,
  KEIN_RECHT,
  namenListe,
  programmVon,
  pruefe,
  pruefeKanzleiZugriff,
  pruefeMandant,
  sperreProgramm,
  aendere,
} from './gemeinsam';

type Registrierung = LandStand['registrierung'];

/** Lager ohne lokale USt-Nr. → fehlt; ohne Satzprüfung → prüfen (wie im Tax-CMS-Kontext). */
export function registrierungVon(l: {
  lagerSeit: string | null;
  lokaleUstNr: boolean;
  steuersaetzeGeprueftAm: Date | null;
}): Registrierung {
  if (l.lagerSeit && !l.lokaleUstNr) return 'FEHLT';
  if (!l.steuersaetzeGeprueftAm) return 'PRUEFEN';
  return 'VOLLSTAENDIG';
}

function datumDe(d: Date): string {
  return isoTag(d).split('-').reverse().join('.');
}

// ---------------------------------------------------------------------------
// Länderbezüge (bisher in der Demo, `apps/web/src/server/laender-daten.ts`):
// deterministisch aus den Merkmalen des jüngsten Länderstands und dem
// Tax-CMS-Kontext zum Stichtag, jeder Risikobezug mit Grund (AGENTS.md Regel 7).
// ---------------------------------------------------------------------------

/** Merkmale eines Länderstands, aus denen die Bezüge folgen. */
export interface LandMerkmale {
  land: string;
  lagerSeit: string | null;
  oss: boolean;
  zmRelevant: boolean;
}

/**
 * Katalogrisiken mit Bezug zu einem Land und Grund (Fachkonzept §5
 * EC-UST-01…-06, EC-ERT): Fernverkäufe ins EU-Ausland, Steuersätze, OSS,
 * Lager (Abgrenzung OSS/Lagerland, Registrierung, Bestände, Betriebsstätte),
 * ZM-relevante Bewegungen. Nur die Kandidaten; aktiv sind sie erst im Inventar.
 */
export function risikoBezuegeZumLand(l: LandMerkmale): { code: string; grund: string }[] {
  const name = LAND_NAME[l.land] ?? l.land;
  const lager = l.lagerSeit ? `Lager in ${l.land} seit ${fmtMonatJahr(l.lagerSeit)}` : null;
  const kandidaten: [string, string | null][] = [
    ['EC-UST-01', istEuAusland(l.land) ? `EU-Fernverkäufe nach ${name}` : null],
    ['EC-UST-02', `Steuersätze in ${name}`],
    ['EC-UST-03', l.oss ? `Umsätze in ${l.land} über OSS` : null],
    ['EC-UST-04', lager && l.oss ? `${lager}: Abgrenzung OSS / Lagerland` : null],
    ['EC-UST-05', lager],
    ['EC-UST-06', l.zmRelevant ? `ZM-relevante Bewegungen mit ${l.land}` : null],
    ['EC-ERT-01', lager ? `Bestände im Lager ${l.land}` : null],
    [
      'EC-ERT-03',
      lager && l.lagerSeit
        ? `Betriebsstätte durch das Lager in ${l.land} seit ${fmtMonatJahr(l.lagerSeit)}`
        : null,
    ],
  ];
  return kandidaten.flatMap(([code, grund]) => (grund ? [{ code, grund }] : []));
}

/** Sonderzeichen eines Regex-Literals maskieren (Landesnamen kommen aus dem Katalog). */
function regexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Ereignisse, die ein Land nennen: deutscher Name des Landes als eigenes Wort
 * (Unicode-Wortgrenzen) in Titel oder Beschreibung. Der Ländercode allein
 * zählt nicht: Mehrere EU-Codes sind gängige Abkürzungen („IT“, „HR“, „NL“,
 * „AT“) und ordneten sonst Ereignisse fälschlich einem Land zu. Ereignisse des
 * Länder-Monitors nennen den Namen (T-02).
 */
export function ereignisseZumLand(
  ereignisse: readonly Pick<EreignisView, 'id' | 'titel' | 'beschreibung'>[],
  land: string,
): string[] {
  const name = /^[A-Z]{2}$/.test(land) ? LAND_NAME[land] : undefined;
  if (!name) return [];
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${regexLiteral(name)}(?![\\p{L}\\p{N}])`, 'u');
  return ereignisse.filter((e) => re.test(e.titel) || re.test(e.beschreibung)).map((e) => e.id);
}

/**
 * Bezüge je Land aus dem Kontext zum Stichtag: aktive Risiken (Code und
 * Grund), Codes der aktiven Kontrollen an diesen Risiken, IDs der Ereignisse
 * bis zum Stichtag. Feststellungen gehen nicht ein (sie stehen in
 * `feststellungen`, vertrauliche nur für die Kanzleileitung – RT-01, tcms-s12).
 */
export function laenderBezuege(
  k: Pick<TcmsKontext, 'risiken' | 'kontrollen' | 'ereignisse'>,
  laender: readonly LandMerkmale[],
): Laender['bezuege'] {
  const risikoJe = new Map(k.risiken.map((r) => [r.code, r]));
  return laender.map((l) => {
    const risiken = risikoBezuegeZumLand(l).filter((r) => risikoJe.has(r.code));
    const ids = new Set(risiken.map((r) => risikoJe.get(r.code)!.id));
    return {
      land: l.land,
      risiken,
      kontrollen: k.kontrollen
        .filter((x) => x.risikoIds.some((id) => ids.has(id)))
        .map((x) => x.code),
      ereignisse: ereignisseZumLand(k.ereignisse, l.land),
    };
  });
}

// ---------------------------------------------------------------------------
// Lesen
// ---------------------------------------------------------------------------

/**
 * Alle Länderstände bis zum Stichtag (je Land neueste zuerst) und
 * Feststellungen mit Länderbezug (Land einer betroffenen Erklärung; kein
 * Abgleich des Titels, Ländercodes sind oft gängige Abkürzungen).
 * Vertrauliche Feststellungen erscheinen hier nur für die Kanzleileitung
 * (`liestAlleVertraulichen`, tcms-s12); für alle anderen nie – auch nicht für
 * Beteiligte, denn die Einträge haben keine maskierte Variante und schon der
 * Länderbezug ist Inhalt (RT-01, unverändert).
 */
export async function ladeLaender(ctx: DienstKontext, eingabe: LaenderLesen): Promise<Laender> {
  const x = pruefe(LaenderLesenSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  pruefeKanzleiZugriff(ctx, mandantId);
  await pruefeMandant(ctx.tx, mandantId);
  const heute = heuteDatum(ctx.uhr);
  const { stand, historisch } = leseStand(x.stand, heute);
  const ende = tagesende(stand);
  const programm = await programmVon(ctx.tx, mandantId);
  // Wie die Schreiboperationen (`sperreZumErfassen`: `kannBearbeiten`); im
  // historischen Stand und ohne Programm `false`.
  const rechte = { bearbeiten: !historisch && !!programm && darfLaenderErfassen(ctx, mandantId) };
  const kopf = { stand: isoTag(stand), historisch, rechte };
  if (!programm)
    return { ...kopf, programmId: null, historie: [], feststellungen: [], bezuege: [], namen: [] };

  // Nacheinander: Eine Transaktion hat genau eine Verbindung (keine parallelen Abfragen).
  const staende = await ctx.tx.landStand.findMany({
    where: { programmId: programm.id },
    orderBy: [{ stand: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
  });
  const feststellungen = await ctx.tx.feststellung.findMany({
    where: { programmId: programm.id },
    select: {
      id: true,
      erklaerungen: { select: { id: true, land: true }, orderBy: { id: 'asc' } },
    },
    orderBy: [{ nummer: 'desc' }, { id: 'desc' }],
  });
  const historie = new Map<string, LandStand[]>();
  for (const s of staende) {
    if (s.stand.getTime() > ende.getTime() || s.createdAt.getTime() > ende.getTime()) continue;
    historie.set(s.land, [
      ...(historie.get(s.land) ?? []),
      {
        id: s.id,
        land: s.land,
        fernverkaeufeLfdEur: Number(s.fernverkaeufeLfdEur),
        fernverkaeufeVorjahrEur: Number(s.fernverkaeufeVorjahrEur),
        lagerSeit: s.lagerSeit,
        oss: s.oss,
        lokaleUstNr: s.lokaleUstNr,
        zmRelevant: s.zmRelevant,
        steuersaetzeGeprueftAm: isoTagOderNull(s.steuersaetzeGeprueftAm),
        stand: isoTag(s.stand),
        quelle: s.quelle,
        erfasstVon: s.erfasstVon,
        createdAt: isoZeit(s.createdAt),
        registrierung: registrierungVon(s),
      },
    ]);
  }
  const fJe = new Map<string, Laender['feststellungen'][number]['eintraege']>();
  // Status und offene Würdigung kommen aus demselben historischen Kontext wie das Portfolio.
  const k = await ladeKontext(ctx, { mandantId, ...(x.stand ? { stand: x.stand } : {}) });
  const feststellungJe = new Map(k.feststellungen.map((f) => [f.id, f]));
  const spaetereErklaerungen = historisch
    ? spaeterErklaerteIds(
        await ctx.tx.auditEvent.findMany({
          where: {
            programmId: programm.id,
            objektTyp: 'Feststellung',
            aktion: 'tcms.feststellung.erklaerung',
            at: { gt: auditGrenze(stand, heute) },
          },
          select: { aktion: true, detail: true },
          orderBy: { pos: 'asc' },
        }),
      )
    : new Set<string>();
  const alle = liestAlleVertraulichen(ctx.akteur);
  for (const f of feststellungen) {
    const zumStand = feststellungJe.get(f.id);
    if (!zumStand || zumStand.maskiert || zumStand.status === 'VERWORFEN') continue;
    if (!alle && (zumStand.vertraulich || zumStand.vertraulichAktuell)) continue;
    const laender = new Set(
      f.erklaerungen
        .filter((e) => !spaetereErklaerungen.has(e.id))
        // Altbestand nennt das Land teils ausgeschrieben.
        .map((e) => landCode(e.land))
        .filter((l) => l && l !== 'DE'),
    );
    for (const code of laender) {
      fJe.set(code, [
        ...(fJe.get(code) ?? []),
        {
          id: f.id,
          nummer: zumStand.nummer,
          titel: zumStand.titel,
          status: zumStand.status,
          p153Offen: zumStand.p153Offen,
        },
      ]);
    }
  }
  return {
    ...kopf,
    programmId: programm.id,
    historie: [...historie].map(([land, liste]) => ({
      land,
      nichtAktuell: standNichtAktuell(alsTag(liste[0]!.stand), kalenderjahr(stand)),
      staende: liste,
    })),
    feststellungen: [...fJe].map(([land, eintraege]) => ({ land, eintraege })),
    // Jüngster Stand je Land (Historie: neueste zuerst).
    bezuege: laenderBezuege(
      k,
      [...historie.values()].map((liste) => liste[0]!),
    ),
    namen: await namenListe(
      ctx,
      [...historie.values()].flat().map((s) => s.erfasstVon),
    ),
  };
}

// ---------------------------------------------------------------------------
// Erfassen
// ---------------------------------------------------------------------------

function ungueltig(text: string, feld = 'laender'): never {
  throw new DienstFehler('UNGUELTIG', text, { [feld]: [text] });
}

/** Fachliche Prüfung einer Landeseingabe gegen den Datenstand (vor der Transaktion). */
function pruefeLand(l: LandEingabe, datenstand: Date): void {
  if (l.lagerSeit && l.lagerSeit > isoTag(datenstand).slice(0, 7)) {
    ungueltig(`${l.land}: „Lager seit“ liegt nach dem Stand.`);
  }
  if (
    l.steuersaetzeGeprueftAm &&
    alsTag(l.steuersaetzeGeprueftAm).getTime() > datenstand.getTime()
  ) {
    ungueltig(`${l.land}: Die Prüfung der Steuersätze liegt nach dem Stand.`);
  }
}

/**
 * Titel des Ereignisses T-04 nach dem Auslöser: Überschreitet das laufende
 * Jahr die Schwelle, nennt er dessen Summe; sonst das Vorjahr (die Schwelle
 * gilt auch dann als überschritten, `bewerteSchwelle`).
 */
export function schwellenTitel(
  status: 'WARNUNG' | 'UEBERSCHRITTEN' | 'UNTERSCHRITTEN',
  b: { lfd: number; vj: number },
): string {
  if (status === 'UEBERSCHRITTEN') {
    return b.lfd > EU_LIEFERSCHWELLE_EUR
      ? `Lieferschwelle überschritten (${fmtEurGanz(b.lfd)} von 10.000 €)`
      : `Lieferschwelle im Vorjahr überschritten (${fmtEurGanz(b.vj)} von 10.000 €)`;
  }
  const pct = Math.round((b.lfd / EU_LIEFERSCHWELLE_EUR) * 100);
  return `Lieferschwelle ${pct} % erreicht (${fmtEurGanz(b.lfd)} von 10.000 €)`;
}

function betrag(n: number): number {
  return Math.round(n * 100) / 100;
}

type StandZeile = Awaited<ReturnType<Tx['landStand']['findMany']>>[number];

/**
 * Jüngster Stand je Land: größtes (Datenstand, createdAt, id) – dieselbe
 * Ordnung wie die Historie in `ladeLaender` (neueste zuerst) und der Kontext,
 * damit `gesehenerStandId` überall denselben Stand meint.
 */
function juengsteJeLand(staende: StandZeile[]): Map<string, StandZeile> {
  const m = new Map<string, StandZeile>();
  const wert = (s: StandZeile) => [s.stand.getTime(), s.createdAt.getTime()] as const;
  for (const s of staende) {
    const b = m.get(s.land);
    const [st, ca] = wert(s);
    const [bst, bca] = b ? wert(b) : [0, 0];
    if (!b || st > bst || (st === bst && (ca > bca || (ca === bca && s.id > b.id))))
      m.set(s.land, s);
  }
  return m;
}

type Umsatz = Pick<
  StandZeile,
  'land' | 'stand' | 'fernverkaeufeLfdEur' | 'fernverkaeufeVorjahrEur'
>;

/** Summen je Kalenderjahr (`fernverkaeufeImJahr`, dieselbe Regel wie im Kontext). */
function summen(jahr: number, m: Map<string, Umsatz>) {
  const s = fernverkaeufeImJahr(
    jahr,
    [...m.values()].map((x) => ({
      land: x.land,
      lfd: Number(x.fernverkaeufeLfdEur),
      vorjahr: Number(x.fernverkaeufeVorjahrEur),
      stand: x.stand,
    })),
  );
  return { lfd: s.lfd, vj: s.vorjahr };
}

/**
 * Legt die neuen Stände an (Prüfung gegen den jüngsten Stand je Land) und
 * erzeugt die ausgelösten Ereignisse. Läuft unter der Sperre des Programms.
 */
async function schreibeStaende(
  ctx: DienstKontext,
  zeitpunkt: Date,
  programmId: string,
  datenstand: Date,
  eingaben: (LandEingabe & { gesehenerStandId?: string })[],
  modus: 'neu' | 'aktualisieren',
): Promise<{ wert: LandStaendeErgebnis; protokoll: Protokoll[] }> {
  const tx = ctx.tx;
  // Zeitpunkt der Stände erst unter der Programmsperre: „jüngster Stand“ wird
  // über (Datenstand, createdAt) bestimmt und folgt so der Schreibreihenfolge.
  // Je Land streng nach dem bisher jüngsten Stand (+1 ms bei gleicher oder
  // zurückgestellter Uhr): Die ID entscheidet nie über die Reihenfolge, sie ist
  // zufällig (cuid2, ADR 0001 §10.2).
  const erfasstAm = ctx.uhr.jetzt();
  const alle = await tx.landStand.findMany({
    where: { programmId },
    orderBy: [{ stand: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  const vorher = juengsteJeLand(alle);
  const nachher = new Map<string, Umsatz>(vorher);
  const protokoll: Protokoll[] = [];
  const staende: LandStaendeErgebnis['staende'] = [];
  const ausgeloest: { typ: string; titel: string; beschreibung: string; datum: Date }[] = [];

  for (const e of eingaben) {
    const alt = vorher.get(e.land);
    if (modus === 'neu' && alt)
      throw new DienstFehler('KONFLIKT', `${e.land} ist bereits im Länder-Monitor.`);
    if (modus === 'aktualisieren' && !alt) {
      throw new DienstFehler('KONFLIKT', `${e.land} ist nicht im Länder-Monitor.`);
    }
    // Nur auf dem gesehenen Stand (TS-05): Ein inzwischen erfasster Stand wird
    // nicht ungesehen überschrieben.
    if (modus === 'aktualisieren' && alt && alt.id !== e.gesehenerStandId) {
      throw new DienstFehler(
        'KONFLIKT',
        `${e.land}: Der Stand wurde inzwischen geändert. Bitte neu laden.`,
      );
    }
    if (alt && datenstand.getTime() < alt.stand.getTime()) {
      ungueltig(
        `${e.land}: Es gibt bereits einen Stand zum ${datumDe(alt.stand)}. Neue Stände dürfen nicht davor liegen.`,
        'datenstand',
      );
    }
    const lfd = betrag(e.fernverkaeufeLfdEur);
    const vj = betrag(e.fernverkaeufeVorjahrEur);
    const geprueft = e.steuersaetzeGeprueftAm ? alsTag(e.steuersaetzeGeprueftAm) : null;
    const neu = await tx.landStand.create({
      data: {
        programmId,
        land: e.land,
        fernverkaeufeLfdEur: lfd,
        fernverkaeufeVorjahrEur: vj,
        lagerSeit: e.lagerSeit,
        oss: e.oss,
        lokaleUstNr: e.lokaleUstNr,
        zmRelevant: e.zmRelevant,
        steuersaetzeGeprueftAm: geprueft,
        stand: datenstand,
        quelle: 'MANUELL',
        erfasstVon: ctx.akteur.id,
        createdAt:
          alt && alt.createdAt.getTime() >= erfasstAm.getTime()
            ? new Date(alt.createdAt.getTime() + 1)
            : erfasstAm,
      },
      select: { id: true, fernverkaeufeLfdEur: true, fernverkaeufeVorjahrEur: true },
    });
    staende.push({ id: neu.id, land: e.land });
    nachher.set(e.land, {
      land: e.land,
      stand: datenstand,
      fernverkaeufeLfdEur: neu.fernverkaeufeLfdEur,
      fernverkaeufeVorjahrEur: neu.fernverkaeufeVorjahrEur,
    });
    const vergleich = alt
      ? {
          fernverkaeufeLfdEur: [Number(alt.fernverkaeufeLfdEur), lfd],
          fernverkaeufeVorjahrEur: [Number(alt.fernverkaeufeVorjahrEur), vj],
          lagerSeit: [alt.lagerSeit, e.lagerSeit],
          oss: [alt.oss, e.oss],
          lokaleUstNr: [alt.lokaleUstNr, e.lokaleUstNr],
          zmRelevant: [alt.zmRelevant, e.zmRelevant],
          steuersaetzeGeprueftAm: [
            alt.steuersaetzeGeprueftAm ? isoTag(alt.steuersaetzeGeprueftAm) : null,
            e.steuersaetzeGeprueftAm,
          ],
        }
      : null;
    const geaendert = vergleich
      ? Object.fromEntries(Object.entries(vergleich).filter(([, [a, b]]) => a !== b))
      : null;
    protokoll.push({
      aktion: modus === 'neu' ? 'tcms.laender.land_hinzugefuegt' : 'tcms.laender.stand_erfasst',
      objektTyp: 'LandStand',
      objektId: neu.id,
      programmId,
      detail: {
        land: e.land,
        stand: isoTag(datenstand),
        vorherigerStand: alt ? alt.id : null,
        geaendert,
        quelle: 'manuell',
      },
    });
    if (e.lagerSeit && (!alt || !alt.lagerSeit) && e.land !== 'DE') {
      const name = LAND_NAME[e.land] ?? e.land;
      ausgeloest.push({
        typ: 'T-02',
        titel: `Neues Lagerland ${name} (${e.land}) seit ${fmtMonatJahr(e.lagerSeit)} (Länder-Monitor)`,
        beschreibung: `Im Länder-Monitor wurde für ${name} erstmals ein Lager erfasst (seit ${fmtMonatJahr(e.lagerSeit)}, Stand ${datumDe(datenstand)}). Lokale USt-Registrierung: ${e.lokaleUstNr ? 'erfasst' : 'nicht erfasst'}.`,
        datum: new Date(`${e.lagerSeit}-01T00:00:00Z`),
      });
    }
  }

  // Schwellenwechsel der EU-Fernverkäufe (K-EC-01): Warnstufe oder Überschreitung neu erreicht.
  // Beide Seiten beziehen sich auf das heutige Kalenderjahr; der Jahreswechsel
  // allein ist damit kein Wechsel, den diese Erfassung ausgelöst hätte.
  const jahr = kalenderjahr(heuteDatum(ctx.uhr));
  const a = summen(jahr, vorher);
  const b = summen(jahr, nachher);
  const sa = bewerteSchwelle(a.lfd, a.vj).status;
  const sb = bewerteSchwelle(b.lfd, b.vj).status;
  if (sa !== sb && (sb === 'UEBERSCHRITTEN' || (sb === 'WARNUNG' && sa === 'UNTERSCHRITTEN'))) {
    ausgeloest.push({
      typ: 'T-04',
      titel: schwellenTitel(sb, b),
      beschreibung: `Die im Länder-Monitor erfassten kumulierten EU-Fernverkäufe liegen bei ${fmtEurGanz(b.lfd)} (Vorjahr ${fmtEurGanz(b.vj)}).`,
      datum: datenstand,
    });
  }

  const nummern: string[] = [];
  for (const ev of ausgeloest) {
    const neu = await legeEreignisAn(tx, {
      programmId,
      typ: ev.typ,
      titel: ev.titel,
      beschreibung: ev.beschreibung,
      quelle: 'MANUELL',
      gemeldetVon: ctx.akteur.id,
      ereignisDatum: ev.datum,
      zeitpunkt,
    });
    nummern.push(neu.nummer);
    protokoll.push({
      aktion: 'tcms.ereignis.gemeldet',
      objektTyp: 'Ereignis',
      objektId: neu.id,
      programmId,
      detail: { nummer: neu.nummer, typ: ev.typ, quelle: 'Länder-Monitor' },
    });
  }
  return { wert: { staende, ereignisse: nummern }, protokoll };
}

function vorpruefung(ctx: DienstKontext, mandantId: string, datenstandIso: string): Date {
  pruefeKanzleiZugriff(ctx, mandantId);
  const datenstand = alsTag(datenstandIso);
  if (datenstand.getTime() > heuteDatum(ctx.uhr).getTime()) {
    ungueltig('Der Stand darf nicht in der Zukunft liegen.', 'datenstand');
  }
  return datenstand;
}

/** Recht zum Erfassen: einzige Quelle für die Schreiboperationen und `rechte.bearbeiten`. */
function darfLaenderErfassen(ctx: DienstKontext, mandantId: string): boolean {
  return kannBearbeiten(ctx.akteur, mandantId);
}

/** In der Transaktion: Mandant sichtbar, Bearbeitungsrecht, Programm gesperrt (TS-05). */
async function sperreZumErfassen(ctx: DienstKontext, mandantId: string): Promise<string> {
  await pruefeMandant(ctx.tx, mandantId);
  if (!darfLaenderErfassen(ctx, mandantId)) throw nichtBerechtigt('BEARBEITEN', KEIN_RECHT);
  return sperreProgramm(ctx.tx, mandantId);
}

/** Neue Stände für Länder, die im Monitor sind (Einzel- und Sammelerfassung). */
export async function speichereLandStaende(
  ctx: DienstKontext,
  eingabe: LandStaendeEingabe,
): Promise<LandStaendeErgebnis> {
  const x = pruefe(LandStaendeSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  const datenstand = vorpruefung(ctx, mandantId, x.datenstand);
  for (const l of x.laender) pruefeLand(l, datenstand);
  return aendere(ctx, async (_tx, zeitpunkt) => {
    const programmId = await sperreZumErfassen(ctx, mandantId);
    return schreibeStaende(ctx, zeitpunkt, programmId, datenstand, x.laender, 'aktualisieren');
  });
}

/** Nimmt ein EU-Land (außer Deutschland) mit erstem Stand in den Monitor auf. */
export async function fuegeLandHinzu(
  ctx: DienstKontext,
  eingabe: LandHinzufuegenEingabe,
): Promise<LandStaendeErgebnis> {
  const x = pruefe(LandHinzufuegenSchema, eingabe);
  const mandantId = x.mandantId.toLowerCase();
  const datenstand = vorpruefung(ctx, mandantId, x.datenstand);
  if (!EU_LAENDER.includes(x.land.land) || x.land.land === 'DE') {
    ungueltig('Bitte ein EU-Land außer Deutschland wählen.', 'land');
  }
  pruefeLand(x.land, datenstand);
  return aendere(ctx, async (_tx, zeitpunkt) => {
    const programmId = await sperreZumErfassen(ctx, mandantId);
    return schreibeStaende(ctx, zeitpunkt, programmId, datenstand, [x.land], 'neu');
  });
}
