// =============================================================================
// Kontrollstände und Planung künftiger Durchführungen (bisher
// apps/web/src/server/kontrollen-daten.ts). Alles läuft in der Transaktion der
// jeweiligen Operation (`tx` aus `mitAudit`).
//
// Fachkonzept §6: Ändern sich GT oder Bruttoklasse, werden künftige
// Durchführungen neu geplant; abgeschlossene bleiben unverändert. Entfernt
// werden nur geplante, unberührte Durchführungen – geprüft unter Zeilensperre
// und noch einmal als Bedingung des Löschens (TS-05).
// =============================================================================

import type { Prisma, Tx } from '@tcms/db';
import {
  addTage,
  brutto,
  frequenzLabel,
  gleicheFrequenz,
  isoDatum,
  leiteFrequenzAb,
  mindestensSoStreng,
  nachTag,
  type Frequenz,
  type FrequenzAbleitung,
  type GovernanceTyp,
  type Klasse,
  type Turnus,
} from '@tcms/domain';
import type { KontrollNeuplanung } from '@tcms/contract';
import type { Protokoll } from '../../audit';
import { antragDerAbweichung, gleicheAbweichung } from '../../kern/abweichung';
import { geplanteDurchfuehrung, gleichePlanAb } from '../../kern/planung';
import { gleicheId } from '../../rechte';
import { konflikt, sperreDurchfuehrungen } from './gemeinsam';

// Regel der Frequenzabweichung im Kern (eine Regel für Operation, Arbeitskorb und Historie).
export {
  abweichungOffen,
  antragAnzeige,
  antragDerAbweichung,
  type Antrag,
} from '../../kern/abweichung';

export type KontrolleStandRoh = Prisma.KontrolleStandGetPayload<object>;

export interface RisikoFuerPlanung {
  code: string;
  gt: GovernanceTyp;
  brutto: Klasse;
}

/** Kurzbeschreibung der Änderung des Stands `i` gegenüber seinem Vorgänger (nach Version). */
export function aenderungenGegen(staende: readonly KontrolleStandRoh[], i: number): string[] {
  const s = staende[i]!;
  const vorher = staende[i - 1];
  if (!vorher) return ['Kontrolle angelegt'];
  const out: string[] = [];
  if (vorher.design !== s.design || vorher.designAm?.getTime() !== s.designAm?.getTime())
    out.push('Designbeurteilung');
  if (
    vorher.durchfuehrendId !== s.durchfuehrendId ||
    vorher.vertretungId !== s.vertretungId ||
    vorher.gegenzeichnerId !== s.gegenzeichnerId ||
    vorher.gegenzeichnungMandant !== s.gegenzeichnungMandant
  )
    out.push('Zuständigkeiten');
  if (!gleicheAbweichung(vorher, s)) {
    if (s.abweichungTurnus == null) {
      // Der Stand trägt die entscheidende Person: Die beantragende zieht zurück.
      const selbst = gleicheId(antragDerAbweichung(staende, vorher).von, s.erstelltVon);
      out.push(
        vorher.abweichungFreigegebenVon
          ? 'Frequenzabweichung aufgehoben'
          : selbst
            ? 'Antrag auf Frequenzabweichung zurückgezogen'
            : 'Frequenzabweichung abgelehnt',
      );
    } else if (!s.abweichungFreigegebenVon) out.push('Frequenzabweichung beantragt');
    else out.push('Frequenzabweichung freigegeben');
  }
  if (
    vorher.titel !== s.titel ||
    vorher.ziel !== s.ziel ||
    JSON.stringify(vorher.schritte) !== JSON.stringify(s.schritte)
  )
    out.push('Beschreibung');
  return out.length ? out : ['Stand fortgeschrieben'];
}

/**
 * Aktuell gültige, verknüpfte Risiken einer Kontrolle mit GT und Bruttoklasse.
 * Unter der Sperre der Kontrolle zählt der festgeschriebene Stand (offener
 * Stand, Entscheidung), nie der Beginn gegen eine vor der Sperre gelesene Zeit.
 */
export async function aktuelleRisikenDerKontrolle(
  tx: Tx,
  kontrolleId: string,
  zeitpunkt: Date,
): Promise<RisikoFuerPlanung[]> {
  const links = await tx.risikoKontrolle.findMany({
    where: { kontrolleId },
    include: {
      risiko: {
        include: {
          staende: { where: { gueltigBis: null }, orderBy: [{ version: 'asc' }, { id: 'asc' }] },
        },
      },
    },
    orderBy: [{ kontrolleId: 'asc' }, { risikoId: 'asc' }],
  });
  return links.flatMap((l) => {
    const r = l.risiko;
    if (r.entscheidung !== 'UEBERNOMMEN') return [];
    if (r.inaktivAb && r.inaktivAb.getTime() <= zeitpunkt.getTime()) return [];
    const s = [...r.staende].sort((a, b) => b.gueltigAb.getTime() - a.gueltigAb.getTime())[0];
    return s ? [{ code: r.code, gt: s.gt, brutto: brutto(s.s, s.w, s.r as 1 | 2 | 3).klasse }] : [];
  });
}

export interface EffektiveFrequenz {
  ableitung: FrequenzAbleitung;
  frequenz: Frequenz;
}

/** Effektive Frequenz wie im Kontext: freigegebene Abweichung, sonst strengere aus Vorlage und Matrix. */
export function effektiveFrequenz(
  s: Pick<
    KontrolleStandRoh,
    | 'vorlageTurnus'
    | 'vorlageAnlass'
    | 'abweichungTurnus'
    | 'abweichungAnlass'
    | 'abweichungFreigegebenVon'
  >,
  risiken: readonly RisikoFuerPlanung[],
  programmTurnus: Turnus,
): EffektiveFrequenz {
  const ableitung = leiteFrequenzAb(
    { turnus: s.vorlageTurnus, anlass: s.vorlageAnlass },
    risiken,
    programmTurnus,
  );
  const frequenz =
    s.abweichungTurnus != null && s.abweichungFreigegebenVon
      ? { turnus: s.abweichungTurnus, anlass: s.abweichungAnlass ?? false }
      : ableitung.effektiv;
  return { ableitung, frequenz };
}

/** Felder eines Kontrollstands ohne Frequenzabweichung. */
export const OHNE_ABWEICHUNG = {
  abweichungTurnus: null,
  abweichungAnlass: null,
  abweichungBegruendung: null,
  abweichungFreigegebenVon: null,
} as const;

/** Daten für einen neuen Kontrollstand als Fortschreibung des bisherigen (Regel 3). */
export function fortschreibung(
  alt: KontrolleStandRoh,
  aenderung: Partial<Prisma.KontrolleStandUncheckedCreateInput>,
  zeitpunkt: Date,
  personId: string,
): Prisma.KontrolleStandUncheckedCreateInput {
  const {
    id: _id,
    tenantId: _t,
    createdAt: _c,
    gueltigBis: _gb,
    schritte,
    kennzahlen,
    ...rest
  } = alt;
  return {
    ...rest,
    schritte: schritte as Prisma.InputJsonValue,
    kennzahlen: kennzahlen as Prisma.InputJsonValue,
    version: alt.version + 1,
    gueltigAb: zeitpunkt,
    gueltigBis: null,
    erstelltVon: personId,
    createdAt: zeitpunkt,
    ...aenderung,
  };
}

/** Offener Stand einer (gesperrten) Kontrolle, sonst KONFLIKT. */
export async function offenerKontrollStand(
  tx: Tx,
  kontrolleId: string,
): Promise<KontrolleStandRoh> {
  const s = await tx.kontrolleStand.findFirst({
    where: { kontrolleId, gueltigBis: null },
    orderBy: [{ version: 'desc' }, { id: 'desc' }],
  });
  if (!s) throw konflikt('Kein gültiger Kontrollstand vorhanden.');
  return s;
}

/**
 * Schließt den aktuellen Stand und legt den neuen an (AGENTS.md Regel 3).
 * TS-05: nur den noch offenen Stand schließen (bedingtes Update mit
 * count-Prüfung); die eindeutigen Schlüssel (kontrolleId, version) und „ein
 * offener Stand je Kontrolle" verhindern zusätzlich eine Gabelung.
 */
export async function neuerKontrollStand(
  tx: Tx,
  alt: KontrolleStandRoh,
  aenderung: Partial<Prisma.KontrolleStandUncheckedCreateInput>,
  zeitpunkt: Date,
  personId: string,
): Promise<KontrolleStandRoh> {
  const zu = await tx.kontrolleStand.updateMany({
    where: { id: alt.id, gueltigBis: null },
    data: { gueltigBis: zeitpunkt },
  });
  if (zu.count !== 1) throw konflikt('Die Kontrolle wurde inzwischen geändert. Bitte neu laden.');
  return tx.kontrolleStand.create({ data: fortschreibung(alt, aenderung, zeitpunkt, personId) });
}

/**
 * Bedingung „unberührt": nur geplante, nicht begonnene, nicht eingereichte,
 * nicht abgeschlossene Durchführungen ohne offenen Entfallen-Antrag (der
 * Vier-Augen-Vorgang bleibt bis zur Entscheidung), ohne Nachweise (auch ohne
 * entfernte) und ohne Bezug zu Feststellungen. Gilt bei der Auswahl
 * (`planeDurchfuehrungenNeu`) und noch einmal beim Löschen.
 */
export const UNBERUEHRT = {
  status: 'GEPLANT',
  ausserplanmaessig: false,
  begonnenAm: null,
  durchgefuehrtVon: null,
  eingereichtAm: null,
  abgeschlossenAm: null,
  entfallenBegruendung: null,
  entfallenVon: null,
  nachweise: { none: {} },
  feststellungen: { none: {} },
  nachkontrolleFuer: { none: {} },
} as const satisfies Prisma.DurchfuehrungWhereInput;

/**
 * Löscht geplante, unberührte Durchführungen; jede andere ID (inzwischen
 * begonnen, abgeschlossen, mit Nachweis) bricht mit KONFLIKT ab, statt sie zu
 * löschen.
 */
export async function loescheUnberuehrte(tx: Tx, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const r = await tx.durchfuehrung.deleteMany({ where: { id: { in: [...ids] }, ...UNBERUEHRT } });
  if (r.count !== ids.length) {
    throw konflikt('Eine geplante Durchführung wurde inzwischen bearbeitet. Bitte neu laden.');
  }
}

/**
 * Planungshorizont eines Programms: Ende des Wirksamkeitszeitraums bzw. der
 * spätesten planmäßigen Durchführung.
 */
export async function planungshorizont(
  tx: Tx,
  programm: { id: string; wirksamBis: Date | null },
): Promise<Date | null> {
  const spaeteste = await tx.durchfuehrung.aggregate({
    where: { kontrolle: { programmId: programm.id }, ausserplanmaessig: false },
    _max: { periodeBis: true },
  });
  const max = spaeteste._max.periodeBis;
  const bis = programm.wirksamBis;
  return max && (!bis || max.getTime() > bis.getTime()) ? max : bis;
}

/**
 * Plant die Durchführungen einer Kontrolle nach neuem Turnus. Ersetzt werden nur
 * unberührte Durchführungen, deren Periode nach heute endet, und nachgeplante
 * (nach Periodenende angelegte), die noch nicht überfällig sind – eine
 * zurückgenommene Änderung stellt so den früheren Plan wieder her. Der neue
 * Plan beginnt mit der frühesten ersetzten Periode, damit auch ihr schon
 * verstrichener Teil geprüft wird (`gleichePlanAb`), und reicht bis zum
 * Planungshorizont. Ohne Wirksamkeitszeitraum wird nichts geplant (wie im Seed).
 * `abschnittAb` ist der erste Tag eines fortgesetzten Abschnitts: Liegt er vor
 * morgen, entstehen auch dessen schon verstrichene Perioden.
 *
 * Den Eintrag `tcms.kontrolle.neu_geplant` protokolliert die aufrufende Operation. Er
 * nennt, was der Rückblick braucht (`planZumStand`): die entfernten Perioden mit ihrer
 * Fälligkeit und die angelegten.
 */
export async function planeDurchfuehrungenNeu(
  tx: Tx,
  a: {
    programmId: string;
    kontrolleId: string;
    code: string;
    standId: string;
    faelligNachTagen: number;
    turnusVorher: Turnus;
    turnusNachher: Turnus;
    heute: Date;
    zeitpunkt: Date;
    /** Grund der Neuplanung für das Protokoll. */
    anlass: string;
    abschnittAb?: Date;
  },
): Promise<{ neuplanung: KontrollNeuplanung; protokoll: Protokoll } | null> {
  const programm = await tx.tcmsProgramm.findUnique({
    where: { id: a.programmId },
    select: { id: true, wirksamAb: true, wirksamBis: true },
  });
  if (!programm?.wirksamAb) return null;
  const horizont = await planungshorizont(tx, programm);
  const morgen = addTage(a.heute, 1);
  const ab = a.abschnittAb && a.abschnittAb < morgen ? a.abschnittAb : morgen;
  if (!horizont || horizont < ab) return null;

  // TS-05: Durchführungen dieser Kontrolle sperren, bevor über sie entschieden wird.
  await sperreDurchfuehrungen(tx, a.kontrolleId);
  const alle = await tx.durchfuehrung.findMany({
    where: { kontrolleId: a.kontrolleId, ausserplanmaessig: false },
    select: {
      id: true,
      periodeLabel: true,
      periodeVon: true,
      periodeBis: true,
      faelligAm: true,
      status: true,
      createdAt: true,
    },
    orderBy: [{ periodeVon: 'asc' }, { id: 'asc' }],
  });
  const unberuehrt = new Set(
    (
      await tx.durchfuehrung.findMany({
        where: { kontrolleId: a.kontrolleId, ...UNBERUEHRT },
        select: { id: true },
        orderBy: { id: 'asc' },
      })
    ).map((d) => d.id),
  );
  const istKandidat = (d: (typeof alle)[number]) =>
    unberuehrt.has(d.id) &&
    (d.periodeBis.getTime() > a.heute.getTime() ||
      (nachTag(d.createdAt, d.periodeBis) && d.faelligAm.getTime() >= a.heute.getTime()));
  const { neu, behalten, weg } = gleichePlanAb({
    turnus: a.turnusNachher,
    wirksamAb: programm.wirksamAb,
    ab,
    bis: horizont,
    ersetzbar: alle.filter(istKandidat),
    feste: alle
      .filter((d) => !istKandidat(d))
      .map((d) => ({ ...d, entfallen: d.status === 'ENTFALLEN' })),
  });
  await loescheUnberuehrte(
    tx,
    weg.map((d) => d.id),
  );
  if (neu.length) {
    await tx.durchfuehrung.createMany({
      data: neu.map((p) => geplanteDurchfuehrung(a, p, { heute: a.heute, zeitpunkt: a.zeitpunkt })),
    });
  }
  if (weg.length === 0 && neu.length === 0) return null;
  const neuplanung: KontrollNeuplanung = {
    kontrolleId: a.kontrolleId,
    code: a.code,
    turnusVorher: a.turnusVorher,
    turnusNachher: a.turnusNachher,
    entfernt: weg.map((d) => d.periodeLabel),
    angelegt: neu.map((p) => p.label),
    behalten: behalten.map((d) => d.periodeLabel),
    bis: isoDatum(horizont),
  };
  return {
    neuplanung,
    protokoll: {
      aktion: 'tcms.kontrolle.neu_geplant',
      objektTyp: 'Kontrolle',
      objektId: a.kontrolleId,
      programmId: a.programmId,
      detail: {
        ...neuplanung,
        faelligkeiten: Object.fromEntries(weg.map((d) => [d.periodeLabel, isoDatum(d.faelligAm)])),
        anlass: a.anlass,
      },
    },
  };
}

/**
 * Folgen geänderter Risiken für die Frequenz einer (gesperrten) Kontrolle: eine Regel für
 * Neubewertung und Aufnahme eines Risikos. `vorher` ist die effektive Frequenz vor der
 * Änderung, `risiken` sind die aktiven Risiken danach.
 *
 * Eine freigegebene Abweichung unter der Matrixfrequenz wurde gegen die bisherige
 * Mindestfrequenz freigegeben. Ändert sich diese und deckt die Abweichung sie nicht mehr,
 * endet sie (neuer Stand). Ändert sich der Turnus, werden die Durchführungen neu geplant.
 */
export async function wendeFrequenzAn(
  tx: Tx,
  a: {
    programm: { id: string; erklaerungsTurnus: Turnus };
    kontrolle: { id: string; code: string };
    stand: KontrolleStandRoh;
    vorher: EffektiveFrequenz;
    risiken: readonly RisikoFuerPlanung[];
    anlass: string;
    heute: Date;
    zeitpunkt: Date;
    personId: string;
  },
): Promise<{
  nachher: EffektiveFrequenz;
  aufgehoben: boolean;
  neuplanung: KontrollNeuplanung | null;
  protokolle: Protokoll[];
}> {
  const { programm, kontrolle, vorher, anlass } = a;
  const eintrag = (aktion: string, detail: Protokoll['detail']): Protokoll => ({
    aktion,
    objektTyp: 'Kontrolle',
    objektId: kontrolle.id,
    programmId: programm.id,
    detail: { code: kontrolle.code, ...detail },
  });
  const protokolle: Protokoll[] = [];
  let stand = a.stand;
  let nachher = effektiveFrequenz(stand, a.risiken, programm.erklaerungsTurnus);
  const mindest = nachher.ableitung.mindest;
  const abweichung =
    stand.abweichungTurnus != null && stand.abweichungFreigegebenVon
      ? { turnus: stand.abweichungTurnus, anlass: stand.abweichungAnlass ?? false }
      : null;
  const aufgehoben =
    abweichung != null &&
    !gleicheFrequenz(vorher.ableitung.mindest, mindest) &&
    !mindestensSoStreng(abweichung, mindest);
  if (aufgehoben) {
    stand = await neuerKontrollStand(tx, stand, OHNE_ABWEICHUNG, a.zeitpunkt, a.personId);
    nachher = effektiveFrequenz(stand, a.risiken, programm.erklaerungsTurnus);
    protokolle.push(
      eintrag('tcms.kontrolle.abweichung_aufgehoben', {
        abweichung: frequenzLabel(abweichung),
        mindest: frequenzLabel(mindest),
        grund: anlass,
      }),
    );
  }
  if (!gleicheFrequenz(vorher.frequenz, nachher.frequenz)) {
    protokolle.push(
      eintrag('tcms.kontrolle.frequenz_geaendert', {
        vorher: frequenzLabel(vorher.frequenz),
        nachher: frequenzLabel(nachher.frequenz),
        grund: nachher.ableitung.begruendung,
        anlass,
      }),
    );
  }
  const plan =
    vorher.frequenz.turnus === nachher.frequenz.turnus
      ? null
      : await planeDurchfuehrungenNeu(tx, {
          programmId: programm.id,
          kontrolleId: kontrolle.id,
          code: kontrolle.code,
          standId: stand.id,
          faelligNachTagen: stand.faelligNachTagen,
          turnusVorher: vorher.frequenz.turnus,
          turnusNachher: nachher.frequenz.turnus,
          heute: a.heute,
          zeitpunkt: a.zeitpunkt,
          anlass,
        });
  if (plan) protokolle.push(plan.protokoll);
  return { nachher, aufgehoben, neuplanung: plan?.neuplanung ?? null, protokolle };
}
