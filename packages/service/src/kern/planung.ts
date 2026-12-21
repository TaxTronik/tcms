// =============================================================================
// Planung planmäßiger Durchführungen aus dem Turnus (reine Funktionen): Beginn
// der Planung, Fälligkeit und Abgleich mit dem bestehenden Plan. Eine Regel für
// Version 1 (Einrichtungsassistent), Risikoaufnahme und Neuplanung.
// =============================================================================

import type { Prisma } from '@tcms/db';
import { addTage, perioden, type Periode, type Turnus } from '@tcms/domain';

/** Höchste Dauer eines Wirksamkeitszeitraums bzw. seiner Fortsetzung (drei Jahre). */
export const MAX_ZEITRAUM_TAGE = 3 * 366;

/** Spanne einer Durchführung (Kalendertage, UTC-Mitternacht). */
export interface Spanne {
  periodeVon: Date;
  periodeBis: Date;
}

const spaeter = (a: Date, b: Date) => (a.getTime() >= b.getTime() ? a : b);
const frueher = (a: Date, b: Date) => (a.getTime() <= b.getTime() ? a : b);

/**
 * Frühestes Periodenende der Planung: ab `fruehestens`, aber nie vor dem
 * Wirksamkeitszeitraum. Die Periode, die unmittelbar vor seinem Beginn endet,
 * gehört dazu – sie wird im Zeitraum fällig.
 */
export function planungsBeginn(wirksamAb: Date, fruehestens?: Date): Date {
  const vorBeginn = addTage(wirksamAb, -1);
  return fruehestens ? spaeter(vorBeginn, fruehestens) : vorBeginn;
}

/**
 * Geplante Durchführung einer Periode: fällig `faelligNachTagen` nach
 * Periodenende, für eine schon verstrichene (nachgeplante) Periode nach heute –
 * sie wäre sonst im Augenblick der Planung überfällig.
 */
export function geplanteDurchfuehrung(
  k: { kontrolleId: string; standId: string; faelligNachTagen: number },
  p: Periode,
  zeit: { heute: Date; zeitpunkt: Date },
): Prisma.DurchfuehrungCreateManyInput {
  return {
    kontrolleId: k.kontrolleId,
    kontrolleStandId: k.standId,
    periodeLabel: p.label,
    periodeVon: p.von,
    periodeBis: p.bis,
    faelligAm: addTage(spaeter(p.bis, zeit.heute), k.faelligNachTagen),
    status: 'GEPLANT',
    createdAt: zeit.zeitpunkt,
  };
}

export function gleichePeriode(a: Spanne, b: Spanne): boolean {
  return (
    a.periodeVon.getTime() === b.periodeVon.getTime() &&
    a.periodeBis.getTime() === b.periodeBis.getTime()
  );
}

/** Jeder Tag von `von` bis `bis` liegt in einer der Spannen. */
export function abgedeckt(von: Date, bis: Date, spannen: readonly Spanne[]): boolean {
  let offenAb = von;
  for (const s of [...spannen].sort((a, b) => a.periodeVon.getTime() - b.periodeVon.getTime())) {
    if (s.periodeVon.getTime() > offenAb.getTime()) break;
    offenAb = spaeter(offenAb, addTage(s.periodeBis, 1));
  }
  return offenAb.getTime() > bis.getTime();
}

export interface Neuplanung<T extends Spanne> {
  neu: Periode[];
  behalten: T[];
  weg: T[];
}

/**
 * Gleicht den bestehenden Plan mit einem Turnus ab. Geplant wird ab dem Beginn
 * der frühesten ersetzbaren Durchführung, spätestens ab `ab`, begrenzt durch
 * `planungsBeginn`, bis zum Horizont `bis`. So bleibt bei einem engeren Turnus
 * auch der schon verstrichene Teil der ersetzten Periode geplant.
 *
 * - Perioden, die `feste` Durchführungen schon haben oder (ohne entfallene)
 *   vollständig abdecken, entstehen nicht noch einmal.
 * - Eine ersetzbare Durchführung entfällt nur, wenn der neue Plan ihre Tage im
 *   Wirksamkeitszeitraum abdeckt: Endet die Periode eines weiteren Turnus erst
 *   nach dem Horizont, bleibt die bisherige. Ohne Turnus entfallen alle.
 */
export function gleichePlanAb<T extends Spanne>(a: {
  turnus: Turnus;
  wirksamAb: Date;
  /** Frühestes Periodenende, wenn nichts Früheres ersetzbar ist (sonst morgen). */
  ab: Date;
  bis: Date;
  ersetzbar: readonly T[];
  feste: readonly (Spanne & { entfallen: boolean })[];
}): Neuplanung<T> {
  const ab = planungsBeginn(
    a.wirksamAb,
    a.ersetzbar.reduce((x, d) => frueher(x, d.periodeVon), a.ab),
  );
  const vorBeginn = planungsBeginn(a.wirksamAb);
  /** Erster Tag einer Spanne, der zur Planung gehört. */
  const imPlan = (d: Spanne) => spaeter(d.periodeVon, vorBeginn);
  const erledigend = a.feste.filter((d) => !d.entfallen);
  const soll = perioden(a.turnus, ab, a.bis).map((p) => ({
    ...p,
    periodeVon: p.von,
    periodeBis: p.bis,
  }));

  const neu: Periode[] = [];
  const behalten = new Set<T>();
  for (const p of soll) {
    if (a.feste.some((d) => gleichePeriode(d, p))) continue;
    const vorhanden = a.ersetzbar.find((d) => gleichePeriode(d, p));
    if (vorhanden) behalten.add(vorhanden);
    else if (!abgedeckt(imPlan(p), p.bis, erledigend))
      neu.push({ von: p.von, bis: p.bis, label: p.label });
  }
  const plan = [...soll, ...a.feste];
  for (const d of a.ersetzbar) {
    if (behalten.has(d) || a.turnus === 'KEIN' || d.periodeBis.getTime() < vorBeginn.getTime())
      continue;
    if (!abgedeckt(imPlan(d), d.periodeBis, plan)) behalten.add(d);
  }
  return {
    neu,
    behalten: a.ersetzbar.filter((d) => behalten.has(d)),
    weg: a.ersetzbar.filter((d) => !behalten.has(d)),
  };
}
