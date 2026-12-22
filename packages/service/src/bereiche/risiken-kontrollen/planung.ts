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
  isoDatum,
  leiteFrequenzAb,
  nachTag,
  type Frequenz,
  type FrequenzAbleitung,
  type GovernanceTyp,
  type Klasse,
  type Turnus,
} from '@tcms/domain';
import type { KontrollNeuplanung } from '@tcms/contract';
import type { Protokoll } from '../../audit';
import { gleicheAbweichung } from '../../kern/abweichung';
import { geplanteDurchfuehrung, gleichePlanAb } from '../../kern/planung';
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

/** Kurzbeschreibung der Änderung eines Kontrollstands gegenüber dem Vorgänger. */
export function aenderungenGegen(
  vorher: KontrolleStandRoh | undefined,
  s: KontrolleStandRoh,
): string[] {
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
    if (s.abweichungTurnus == null)
      out.push(
        vorher.abweichungFreigegebenVon
          ? 'Frequenzabweichung aufgehoben'
          : 'Frequenzabweichung abgelehnt',
      );
    else if (!s.abweichungFreigegebenVon) out.push('Frequenzabweichung beantragt');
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
): { ableitung: FrequenzAbleitung; frequenz: Frequenz } {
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
 * Vier-Augen-Vorgang bleibt bis zur Entscheidung), ohne Nachweise und ohne
 * Bezug zu Feststellungen. Gilt bei der Auswahl (`istKandidat`, `entfernbar`
 * in profil.ts) und noch einmal beim Löschen.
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
    include: {
      _count: { select: { nachweise: true, feststellungen: true, nachkontrolleFuer: true } },
    },
    orderBy: [{ periodeVon: 'asc' }, { id: 'asc' }],
  });
  const istKandidat = (d: (typeof alle)[number]) =>
    d.status === 'GEPLANT' &&
    !d.begonnenAm &&
    !d.durchgefuehrtVon &&
    !d.eingereichtAm &&
    !d.abgeschlossenAm &&
    !d.entfallenBegruendung &&
    !d.entfallenVon &&
    (d.periodeBis.getTime() > a.heute.getTime() ||
      (nachTag(d.createdAt, d.periodeBis) && d.faelligAm.getTime() >= a.heute.getTime())) &&
    d._count.nachweise === 0 &&
    d._count.feststellungen === 0 &&
    d._count.nachkontrolleFuer === 0;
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
