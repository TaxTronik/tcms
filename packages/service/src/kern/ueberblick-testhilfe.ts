// Testhilfe für die mandantenübergreifenden Listen (nur von Tests importiert): ein Tenant
// mit vielen verschiedenen Mandanten aus einer festen Saat – ohne Programm bis zum
// laufenden Betrieb, mit Zusatz- und Nachkontrollen, Nachträgen, verstrichenem Turnus,
// vertraulichen Feststellungen, offenen Vorschlägen und Anträgen und mit Zeitpunkten
// beiderseits der Tagesgrenze (Europe/Berlin).

import { randomUUID } from 'node:crypto';
import { mitTenant, type Prisma, type Tx } from '@tcms/db';
import {
  KATALOG_KONTROLLEN,
  KATALOG_RISIKEN,
  leeresProfil,
  perioden,
  tagesende,
} from '@tcms/domain';
import { nachkontrolleAnlass } from './nachkontrolle-label';

export const HEUTE = new Date('2026-10-16T00:00:00Z');
const TAG_MS = 86_400_000;

/** Gleichverteilte Zahlen in [0, 1) aus einer Saat (mulberry32). */
function zufall(saat: number): () => number {
  let a = saat;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

export interface ZufallsTenant {
  tenant: string;
  mandanten: string[];
  /** Personen, die in den Daten als Zuständige, Antragsteller und Erfasser vorkommen. */
  personen: string[];
}

export async function legeMandantenAn(anzahl: number, saat: number): Promise<ZufallsTenant> {
  const tenant = randomUUID();
  const personen = Array.from({ length: 5 }, () => randomUUID());
  const mandanten = Array.from({ length: anzahl }, () => randomUUID());
  const wuerfel = zufall(saat);
  for (const [i, id] of mandanten.entries())
    await mitTenant(tenant, (tx) => mandant(tx, id, i, personen, wuerfel));
  return { tenant, mandanten, personen };
}

async function mandant(
  tx: Tx,
  mandantId: string,
  nr: number,
  personen: readonly string[],
  wuerfel: () => number,
): Promise<void> {
  const p = (w: number) => wuerfel() < w;
  const zahl = (von: number, bis: number) => von + Math.floor(wuerfel() * (bis - von + 1));
  const aus = <T>(liste: readonly T[]) => liste[zahl(0, liste.length - 1)]!;
  const oder = <T>(w: number, wert: () => T): T | null => (p(w) ? wert() : null);
  const person = () => aus(personen);
  /** Kalendertag, `von` bis `bis` Tage nach heute. */
  const tag = (von: number, bis: number) => new Date(HEUTE.getTime() + zahl(von, bis) * TAG_MS);
  /** Zeitpunkt; jeder zehnte genau an der Grenze des heutigen Tages. */
  const zeit = (von: number, bis: number) =>
    p(0.1)
      ? new Date(tagesende(HEUTE).getTime() + zahl(0, 1))
      : new Date(tag(von, bis).getTime() + zahl(0, TAG_MS - 1));

  await tx.mandant.create({
    data: {
      id: mandantId,
      name: `Mandant ${aus(['A', 'B', 'Ä', 'a', 'b'])} ${nr % 7}`,
      rechtsform: 'KapG',
    },
  });
  if (nr % 10 === 0) return;
  const entwurf = nr % 10 === 1;
  // Jeder dritte Mandant hat alle Phasen bis zum Betrieb ohne Lücke durchlaufen.
  const reif = nr % 3 === 2;
  const wirksamAb = reif ? tag(-500, 60) : oder(0.85, () => tag(-500, 60));
  const programm = await tx.tcmsProgramm.create({
    data: {
      mandantId,
      paketId: 'ecommerce',
      paketVersion: '1.0',
      status: entwurf || p(0.1) ? 'ENTWURF' : 'AKTIV',
      erklaerungsTurnus: aus(['MONATLICH', 'QUARTALSWEISE', 'JAEHRLICH']),
      angemessenheitStichtag: oder(reif ? 0.8 : 0.5, () => tag(-300, reif ? 0 : 100)),
      wirksamAb,
      wirksamBis: wirksamAb && new Date(wirksamAb.getTime() + zahl(100, 700) * TAG_MS),
      version1Am: entwurf ? null : zeit(-500, -1),
    },
  });
  const programmId = programm.id;
  const id = () => randomUUID();

  // ---- Teilbereich, Ziele, Profil ----
  const teilbereiche = Array.from({ length: zahl(reif ? 1 : 0, 2) }, (_, i) => ({
    id: id(),
    programmId,
    name: `Bereich ${i}`,
    abgrenzung: reif ? 'Umsatzsteuer' : aus(['Umsatzsteuer', ' ', '']),
    einschluesse: [],
    ausschluesse: [],
    createdAt: zeit(-600, -400),
  }));
  await tx.teilbereich.createMany({ data: teilbereiche });
  await tx.complianceZiel.createMany({
    data: teilbereiche.flatMap((t) =>
      Array.from({ length: zahl(reif ? 1 : 0, 3) }, () => ({
        teilbereichId: t.id,
        text: 'Ziel',
        wesentlichkeitEur: 100,
        risikoappetit: aus(['GERING', 'MITTEL', 'HOCH'] as const),
        freigabe: reif ? 'FREIGEGEBEN' : aus(['ENTWURF', 'AUSSTEHEND', 'FREIGEGEBEN'] as const),
        freigegebenAm: oder(0.5, () => (reif ? tag(-300, -1) : zeit(-300, 5))),
        createdAt: tag(-400, reif ? -1 : 1),
      })),
    ),
  });
  const profil = {
    ...leeresProfil(),
    p1: { eigenerShop: p(0.7), shopSystem: 'Shop', marktplaetze: p(0.5) ? ['Amazon'] : [] },
    p7: { gutscheine: p(0.5), abos: p(0.5), bundles: p(0.5) },
  };
  const profilWechsel = zeit(-200, 1);
  if (reif || p(0.8))
    await tx.profilStand.createMany({
      data: [
        {
          programmId,
          version: 1,
          antworten: leeresProfil() as unknown as Prisma.InputJsonValue,
          gueltigAb: zeit(-500, -300),
          gueltigBis: profilWechsel,
        },
        {
          programmId,
          version: 2,
          antworten: profil as unknown as Prisma.InputJsonValue,
          gueltigAb: profilWechsel,
        },
      ],
    });

  // ---- Risiken, Stände, Übersteuerungen ----
  const risiken = KATALOG_RISIKEN.filter(() => reif || p(0.4)).map((r) => ({
    id: id(),
    programmId,
    code: r.code,
    entscheidung:
      reif || p(0.8) ? ('UEBERNOMMEN' as const) : aus(['VORGESCHLAGEN', 'ABGELEHNT'] as const),
    ablehnungsgrund: 'nicht einschlägig',
    freigabe: reif
      ? ('FREIGEGEBEN' as const)
      : aus(['IDENTIFIZIERT', 'BEWERTET', 'ZUR_FREIGABE', 'FREIGEGEBEN'] as const),
    freigabeEingereichtVon: person(),
    createdAt: reif ? tag(-500, -1) : zeit(-500, 1),
    aktivAb: zeit(-500, 1),
    inaktivAb: oder(0.1, () => zeit(-50, 10)),
  }));
  await tx.risiko.createMany({ data: risiken });
  await tx.risikoStand.createMany({
    data: risiken.flatMap((r) => {
      const grenzen = [zeit(-600, -500), ...(p(0.4) ? [zeit(-400, 1)] : [])];
      return grenzen.map((gueltigAb, i) => ({
        risikoId: r.id,
        version: i + 1,
        titel: `Risiko ${r.code} v${i + 1}`,
        fehlerquelle: 'Quelle',
        folge: 'Folge',
        normanker: [],
        s: aus(['N', 'M', 'H'] as const),
        w: aus(['SELTEN', 'MOEGLICH', 'WAHRSCHEINLICH', 'HAEUFIG'] as const),
        r: zahl(1, 3),
        gt: aus(['FP', 'FF', 'IN'] as const),
        modell: 'M1',
        gueltigAb,
        gueltigBis: grenzen[i + 1] ?? null,
      }));
    }),
  });
  const klassen = ['GERING', 'MITTEL', 'HOCH', 'KRITISCH'] as const;
  await tx.uebersteuerung.createMany({
    data: risiken.flatMap((r) =>
      (['DESIGN', 'BETRIEB'] as const).flatMap((sicht) =>
        (['BEANTRAGT', 'FREIGEGEBEN', 'FREIGEGEBEN', 'ABGELEHNT', 'AUFGEHOBEN'] as const)
          .filter(() => p(0.15))
          .map((status) => ({
            risikoId: r.id,
            sicht,
            klasse: aus(klassen),
            berechnet: aus(klassen),
            begruendung: 'Begründung der Übersteuerung im Einzelfall',
            status,
            beantragtVon: person(),
            beantragtAm: zeit(-300, 0),
            entschiedenVon: status === 'BEANTRAGT' ? null : person(),
            entschiedenAm: status === 'BEANTRAGT' ? null : zeit(-100, 1),
            aufgehobenVon: status === 'AUFGEHOBEN' ? person() : null,
            aufgehobenAm: status === 'AUFGEHOBEN' ? zeit(-50, 1) : null,
          })),
      ),
    ),
  });

  // ---- Kontrollen, Stände, Zuordnungen ----
  const kontrollen = KATALOG_KONTROLLEN.filter(() => p(reif ? 0.7 : 0.4)).map((k) => ({
    id: id(),
    programmId,
    code: k.code,
    aktivAb: zeit(-500, 1),
    entfallenAb: oder(0.1, () => zeit(-50, 10)),
  }));
  await tx.kontrolle.createMany({ data: kontrollen });
  const staende = kontrollen.flatMap((k) => {
    const grenzen = [zeit(-600, -500), ...(p(0.4) ? [zeit(-400, 1)] : [])];
    return grenzen.map((gueltigAb, i) => {
      const partei = aus(['KANZLEI', 'KANZLEI', 'MANDANT'] as const);
      const abweichung = p(0.25);
      const [erste, zweite] = [person(), person()];
      return {
        id: id(),
        kontrolleId: k.id,
        version: i + 1,
        titel: `Kontrolle ${k.code} v${i + 1}`,
        ziel: reif ? 'Ziel' : aus(['Ziel', 'Ziel', '']),
        art: aus(['P', 'D', 'K'] as const),
        ausfuehrung: 'M' as const,
        vorlageTurnus: aus(['MONATLICH', 'QUARTALSWEISE', 'JAEHRLICH', 'KEIN'] as const),
        vorlageAnlass: p(0.3),
        abweichungTurnus: abweichung ? aus(['MONATLICH', 'KEIN'] as const) : null,
        abweichungAnlass: abweichung ? p(0.5) : null,
        abweichungBegruendung: abweichung ? 'Abweichung im Einzelfall begründet' : null,
        abweichungFreigegebenVon: abweichung && p(0.5) ? person() : null,
        partei,
        schluessel: p(0.4),
        durchfuehrendId: reif ? personen[0]! : oder(0.9, () => erste),
        vertretungId: reif ? personen[1]! : oder(0.8, () => zweite),
        gegenzeichnerId: reif ? personen[2]! : oder(0.8, person),
        gegenzeichnungMandant: partei === 'MANDANT' && p(0.5),
        nachweis: reif ? 'Protokoll' : aus(['Protokoll', 'Protokoll', '']),
        mindestNachweise: zahl(0, 2),
        schritte: reif || p(0.8) ? [{ titel: 'Schritt', hinweis: '' }] : [],
        kennzahlen: [],
        faelligNachTagen: zahl(5, 40),
        design: reif
          ? ('ANGEMESSEN' as const)
          : aus(['ANGEMESSEN', 'NICHT_BEURTEILT', 'MANGEL'] as const),
        gueltigAb,
        gueltigBis: grenzen[i + 1] ?? null,
      };
    });
  });
  await tx.kontrolleStand.createMany({ data: staende });
  await tx.risikoKontrolle.createMany({
    data: risiken.flatMap((r) =>
      kontrollen
        .filter(() => p(reif ? 0.4 : 0.2))
        .map((k) => ({ risikoId: r.id, kontrolleId: k.id })),
    ),
  });

  // ---- Durchführungen ----
  type Durchfuehrung = Prisma.DurchfuehrungCreateManyInput & { id: string; status: string };
  const status = (faellig: Date) =>
    p(0.7)
      ? faellig < HEUTE
        ? aus(['OHNE_BEFUND', 'OHNE_BEFUND', 'OHNE_BEFUND', 'MIT_BEFUND'] as const)
        : ('GEPLANT' as const)
      : aus([
          'GEPLANT',
          'IN_DURCHFUEHRUNG',
          'ZUR_GEGENZEICHNUNG',
          'ZURUECKGEWIESEN',
          'OHNE_BEFUND',
          'MIT_BEFUND',
          'ENTFALLEN',
        ] as const);
  const durchfuehrungen: Durchfuehrung[] = [];
  for (const k of kontrollen) {
    const eigene = staende.filter((s) => s.kontrolleId === k.id);
    const neue = (
      felder: Pick<Durchfuehrung, 'periodeLabel' | 'periodeVon' | 'periodeBis' | 'faelligAm'> &
        Partial<Durchfuehrung>,
    ): Durchfuehrung => {
      const st = status(felder.faelligAm as Date);
      const begonnen = st !== 'GEPLANT' && st !== 'ENTFALLEN';
      const eingereicht = begonnen && st !== 'IN_DURCHFUEHRUNG';
      const abgeschlossen = st === 'OHNE_BEFUND' || st === 'MIT_BEFUND';
      const antrag = p(st === 'ENTFALLEN' ? 1 : 0.05);
      return {
        id: id(),
        kontrolleId: k.id,
        kontrolleStandId: aus(eigene).id,
        status: st,
        durchgefuehrtVon: begonnen ? person() : null,
        begonnenAm: begonnen ? zeit(-300, 0) : null,
        eingereichtAm: eingereicht ? zeit(-200, 1) : null,
        zurueckgewiesenAm:
          st === 'ZURUECKGEWIESEN' || (eingereicht && p(0.1)) ? zeit(-200, 1) : null,
        mandantBestaetigtVon: eingereicht ? oder(0.2, person) : null,
        gegengezeichnetVon: abgeschlossen ? oder(0.8, person) : null,
        abgeschlossenAm: abgeschlossen ? zeit(-150, 1) : null,
        entfallenBegruendung: antrag ? 'entfällt im Einzelfall' : null,
        entfallenVon: antrag ? person() : null,
        entfallenAm: st === 'ENTFALLEN' ? zeit(-100, 1) : null,
        createdAt: zeit(-500, 1),
        ...felder,
      };
    };
    // Reihe planmäßiger Perioden; endet sie früh, verstreicht der Turnus.
    const turnus = aus(['MONATLICH', 'QUARTALSWEISE', 'JAEHRLICH'] as const);
    if (p(0.8))
      for (const x of perioden(turnus, tag(-500, -200), tag(-120, 150)))
        durchfuehrungen.push(
          neue({
            periodeLabel: x.label,
            periodeVon: x.von,
            periodeBis: x.bis,
            faelligAm: new Date(x.bis.getTime() + zahl(0, 40) * TAG_MS),
          }),
        );
    for (let i = zahl(0, 2); i > 0; i--) {
      const am = tag(-200, 20);
      durchfuehrungen.push(
        neue({
          periodeLabel: `Zusatz ${i}`,
          periodeVon: am,
          periodeBis: am,
          faelligAm: tag(-100, 30),
          ausserplanmaessig: true,
          anlass: aus(['Zusatzkontrolle', nachkontrolleAnlass('2026-F-0001')]),
        }),
      );
    }
    const original = durchfuehrungen.find((d) => d.kontrolleId === k.id && p(0.1));
    if (original)
      durchfuehrungen.push(
        neue({
          periodeLabel: `${original.periodeLabel} (Nachtrag)`,
          periodeVon: original.periodeVon,
          periodeBis: original.periodeBis,
          faelligAm: tag(-30, 30),
          nachtragZuId: original.id,
        }),
      );
  }
  await tx.durchfuehrung.createMany({ data: durchfuehrungen });
  await tx.nachweis.createMany({
    data: durchfuehrungen
      .filter(() => p(0.1))
      .map((d) => ({
        durchfuehrungId: d.id,
        dokumentId: id(),
        dateiname: 'nachweis.pdf',
        mime: 'application/pdf',
        groesse: 1,
        sha256: '0'.repeat(64),
        hochgeladenVon: person(),
        entferntAm: oder(0.2, () => zeit(-10, 0)),
      })),
  });

  // ---- Feststellungen und Maßnahmen ----
  const feststellungen = Array.from({ length: zahl(0, 6) }, (_, i) => ({
    id: id(),
    programmId,
    nummer: `2026-F-${String(i + 1).padStart(4, '0')}`,
    titel: `Feststellung ${i}`,
    sachverhalt: 'Sachverhalt',
    quelle: 'KONTROLLE' as const,
    quelleText: 'Kontrolle',
    durchfuehrungId: aus([null, ...durchfuehrungen.filter((d) => d.status === 'MIT_BEFUND')])?.id,
    nachkontrolleId: aus([null, ...durchfuehrungen.filter((d) => d.ausserplanmaessig)])?.id,
    klasse: 'HINWEIS' as const,
    schwere: aus(klassen),
    auswirkung: aus(['JA', 'NEIN', 'UNKLAR'] as const),
    status: aus([
      'ERFASST',
      'IN_WUERDIGUNG',
      'MASSNAHMEN_OFFEN',
      'GESCHLOSSEN',
      'VERWORFEN',
    ] as const),
    vertraulich: p(0.4),
    p153Entscheidung: oder(0.4, () => aus(['KEINE_PFLICHT', 'WEITERE_KLAERUNG'] as const)),
    p153EntschiedenVon: oder(0.4, person),
    p153EntschiedenAm: oder(0.4, () => zeit(-50, 1)),
    verwerfenBeantragtVon: oder(0.2, person),
    erfasstVon: person(),
    erfasstAm: zeit(-200, 1),
    geschlossenAm: oder(0.3, () => zeit(-50, 1)),
  }));
  await tx.feststellung.createMany({ data: feststellungen });
  await tx.massnahme.createMany({
    data: feststellungen.flatMap((f, i) =>
      Array.from({ length: zahl(0, 2) }, (_, j) => ({
        feststellungId: f.id,
        wiedervorlageNr: nr * 100 + i * 10 + j,
        beschreibung: 'Maßnahme',
        verantwortlich: person(),
        frist: tag(-50, 50),
        status: aus(['OFFEN', 'ERLEDIGT'] as const),
        erledigtAm: oder(0.5, () => zeit(-40, 1)),
        createdAt: zeit(-100, 1),
      })),
    ),
  });

  // ---- Ereignisse und Beschreibungen ----
  await tx.ereignis.createMany({
    data: Array.from({ length: zahl(0, 4) }, (_, i) => ({
      programmId,
      nummer: `2026-T-${String(i + 1).padStart(4, '0')}`,
      typ: 'SONSTIGES',
      titel: `Ereignis ${i}`,
      beschreibung: 'Beschreibung',
      quelle: aus(['PORTAL', 'MANUELL'] as const),
      gemeldetVon: oder(0.5, person),
      gemeldetAm: zeit(-100, 1),
      ereignisDatum: tag(-100, 0),
      status: aus(['NEU', 'NEU', 'IN_TRIAGE', 'ERLEDIGT'] as const),
      triagiertAm: oder(0.5, () => zeit(-50, 1)),
    })),
  });
  // Freigegeben wird nur über „beim Mandanten" (Trigger, AGENTS.md H4).
  for (let i = zahl(reif ? 1 : 0, 2); i > 0; i--) {
    const { id: beschreibung } = await tx.beschreibungVersion.create({
      data: {
        programmId,
        nummer: `${i}.0`,
        abschnitte: [],
        createdAt: tag(-100, reif ? -1 : 1),
      },
    });
    const setze = (data: Prisma.BeschreibungVersionUpdateInput) =>
      tx.beschreibungVersion.update({ where: { id: beschreibung }, data });
    if (!reif && p(0.3)) continue;
    await setze({
      status: 'KANZLEI_REVIEW',
      reviewAngefordertVon: person(),
      reviewAngefordertAm: zeit(-50, 0),
    });
    if (p(reif ? 0.2 : 0.6)) continue;
    await setze({ status: 'BEIM_MANDANTEN', snapshot: {}, snapshotSha256: '0'.repeat(64) });
    await setze({ status: 'FREIGEGEBEN', freigegebenVon: person(), freigegebenAm: zeit(-20, 1) });
  }
}

/**
 * Lagen einer Nachkontrolle zu einem Befund mit der Folge für das Risiko: Nur eine geltende
 * Nachkontrolle hebt den Befund auf, sonst entfällt der Abschlag und das Risiko liegt über
 * dem Appetit. Je Lage ein Mandant mit einem Risiko, einer Schlüsselkontrolle und einem Befund.
 */
export const NACHKONTROLL_LAGEN = [
  { lage: 'ohne Nachkontrolle', ueberAppetit: true },
  { lage: 'ohne Befund und gegengezeichnet', ueberAppetit: false },
  { lage: 'nicht gegengezeichnet', ueberAppetit: true },
  { lage: 'Maßnahme danach angelegt', ueberAppetit: true },
  { lage: 'Maßnahme danach erledigt', ueberAppetit: true },
  { lage: 'offener Nachtrag', ueberAppetit: true },
  { lage: 'entfallener Nachtrag', ueberAppetit: false },
  { lage: 'mit Befund, Nachtrag ohne Befund', ueberAppetit: false },
  { lage: 'zweite Feststellung ohne Nachkontrolle', ueberAppetit: true },
  { lage: 'zweite Feststellung verworfen', ueberAppetit: false },
] as const;
type NachkontrollLage = (typeof NACHKONTROLL_LAGEN)[number]['lage'];

/** Legt je Eintrag aus `NACHKONTROLL_LAGEN` einen Mandanten an (gleiche Reihenfolge). */
export async function legeNachkontrollLagenAn(): Promise<Omit<ZufallsTenant, 'personen'>> {
  const tenant = randomUUID();
  const mandanten: string[] = [];
  for (const [i, { lage }] of NACHKONTROLL_LAGEN.entries()) {
    const mandantId = randomUUID();
    mandanten.push(mandantId);
    await mitTenant(tenant, (tx) => mandantMitNachkontrolle(tx, mandantId, lage, i * 10));
  }
  return { tenant, mandanten };
}

async function mandantMitNachkontrolle(
  tx: Tx,
  mandantId: string,
  lage: NachkontrollLage,
  /** Nummern der Wiedervorlagen ab hier (je Tenant eindeutig). */
  abNr: number,
): Promise<void> {
  const tag = (iso: string) => new Date(`${iso}T00:00:00Z`);
  const seit = tag('2026-01-01');
  const person = randomUUID();
  await tx.mandant.create({ data: { id: mandantId, name: lage, rechtsform: 'KapG' } });
  const { id: programmId } = await tx.tcmsProgramm.create({
    data: {
      mandantId,
      paketId: 'ecommerce',
      paketVersion: '1.0',
      status: 'AKTIV',
      erklaerungsTurnus: 'MONATLICH',
      version1Am: seit,
      wirksamAb: seit,
      wirksamBis: tag('2026-12-31'),
      teilbereiche: {
        create: {
          name: 'Umsatzsteuer',
          abgrenzung: 'Umsatzsteuer',
          einschluesse: [],
          ausschluesse: [],
          ziele: {
            create: {
              text: 'Ziel',
              wesentlichkeitEur: 100,
              risikoappetit: 'GERING',
              freigabe: 'FREIGEGEBEN',
              freigegebenAm: seit,
              createdAt: seit,
            },
          },
        },
      },
    },
  });
  const { id: risikoId } = await tx.risiko.create({
    data: {
      programmId,
      code: 'R-UST-01',
      entscheidung: 'UEBERNOMMEN',
      freigabe: 'FREIGEGEBEN',
      aktivAb: seit,
      createdAt: seit,
      staende: {
        create: {
          version: 1,
          titel: 'Risiko',
          fehlerquelle: 'Quelle',
          folge: 'Folge',
          normanker: [],
          s: 'M',
          w: 'MOEGLICH',
          r: 1,
          gt: 'FP',
          modell: 'M1',
          gueltigAb: seit,
        },
      },
    },
  });
  const { id: kontrolleId, staende } = await tx.kontrolle.create({
    data: {
      programmId,
      code: 'K-UST-01',
      aktivAb: seit,
      staende: {
        create: {
          version: 1,
          titel: 'Kontrolle',
          ziel: 'Ziel',
          art: 'P',
          ausfuehrung: 'M',
          vorlageTurnus: 'MONATLICH',
          vorlageAnlass: false,
          partei: 'KANZLEI',
          schluessel: true,
          nachweis: 'Protokoll',
          mindestNachweise: 0,
          schritte: [{ titel: 'Schritt', hinweis: '' }],
          kennzahlen: [],
          faelligNachTagen: 10,
          design: 'ANGEMESSEN',
          gueltigAb: seit,
        },
      },
    },
    select: { id: true, staende: { select: { id: true }, orderBy: { id: 'asc' } } },
  });
  await tx.risikoKontrolle.create({ data: { risikoId, kontrolleId } });

  const durchfuehrung = async (
    felder: Pick<
      Prisma.DurchfuehrungUncheckedCreateInput,
      'periodeLabel' | 'periodeVon' | 'periodeBis' | 'status' | 'eingereichtAm' | 'createdAt'
    > &
      Partial<Prisma.DurchfuehrungUncheckedCreateInput>,
  ) => {
    const fertig = felder.status === 'OHNE_BEFUND' || felder.status === 'MIT_BEFUND';
    const { id } = await tx.durchfuehrung.create({
      data: {
        kontrolleId,
        kontrolleStandId: staende[0]!.id,
        faelligAm: tag('2026-10-20'),
        durchgefuehrtVon: person,
        abgeschlossenAm: fertig ? (felder.eingereichtAm ?? null) : null,
        gegengezeichnetVon: fertig ? randomUUID() : null,
        ...felder,
      },
      select: { id: true },
    });
    return id;
  };
  const befund = await durchfuehrung({
    periodeLabel: 'September 2026',
    periodeVon: tag('2026-09-01'),
    periodeBis: tag('2026-09-30'),
    status: 'MIT_BEFUND',
    eingereichtAm: tag('2026-10-02'),
    createdAt: seit,
  });
  const zusatz = {
    periodeVon: tag('2026-10-08'),
    periodeBis: tag('2026-10-08'),
    ausserplanmaessig: true,
    anlass: nachkontrolleAnlass('2026-F-0001'),
  };
  const nachkontrolleId =
    lage === 'ohne Nachkontrolle'
      ? null
      : await durchfuehrung({
          ...zusatz,
          periodeLabel: 'Nachkontrolle',
          status: lage === 'mit Befund, Nachtrag ohne Befund' ? 'MIT_BEFUND' : 'OHNE_BEFUND',
          eingereichtAm: tag('2026-10-08'),
          createdAt: tag('2026-10-06'),
          ...(lage === 'nicht gegengezeichnet' ? { gegengezeichnetVon: null } : {}),
        });
  const nachtrag = {
    'offener Nachtrag': 'IN_DURCHFUEHRUNG',
    'entfallener Nachtrag': 'ENTFALLEN',
    'mit Befund, Nachtrag ohne Befund': 'OHNE_BEFUND',
  } as const;
  if (lage in nachtrag)
    await durchfuehrung({
      ...zusatz,
      periodeLabel: 'Nachkontrolle (Nachtrag)',
      nachtragZuId: nachkontrolleId,
      status: nachtrag[lage as keyof typeof nachtrag],
      eingereichtAm: tag('2026-10-10'),
      createdAt: tag('2026-10-09'),
      entfallenAm: lage === 'entfallener Nachtrag' ? tag('2026-10-10') : null,
    });
  const zweite = lage.startsWith('zweite Feststellung');
  for (const nr of zweite ? [1, 2] : [1])
    await tx.feststellung.create({
      data: {
        programmId,
        nummer: `2026-F-000${nr}`,
        titel: 'Feststellung',
        sachverhalt: 'Sachverhalt',
        quelle: 'KONTROLLE',
        quelleText: 'Kontrolle',
        durchfuehrungId: befund,
        nachkontrolleId: nr === 1 ? nachkontrolleId : null,
        klasse: 'HINWEIS',
        schwere: 'MITTEL',
        auswirkung: 'NEIN',
        status:
          nr === 2 && lage === 'zweite Feststellung verworfen' ? 'VERWORFEN' : 'MASSNAHMEN_OFFEN',
        erfasstVon: person,
        erfasstAm: tag('2026-10-03'),
        massnahmen: {
          create: {
            wiedervorlageNr: abNr + nr,
            beschreibung: 'Maßnahme',
            verantwortlich: person,
            frist: tag('2026-10-31'),
            status: 'ERLEDIGT',
            createdAt: tag(lage === 'Maßnahme danach angelegt' ? '2026-10-12' : '2026-10-03'),
            erledigtAm:
              lage === 'Maßnahme danach angelegt'
                ? null
                : tag(lage === 'Maßnahme danach erledigt' ? '2026-10-12' : '2026-10-05'),
          },
        },
      },
    });
}
