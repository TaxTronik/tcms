// =============================================================================
// Rückrechnung zum Stichtag für den Durchführungsplan: Eine Neuplanung löscht
// unberührte geplante Durchführungen und legt neue an. Ihr Audit nennt die
// Bezeichnungen der entfernten und angelegten Perioden und, wann die entfernten
// fällig waren (`faelligkeiten`).
// =============================================================================

import { addTage, periodeAusLabel, type Periode } from '@tcms/domain';
import type { SpaeterEintrag } from './rueckrechnung';
import { leseKalendertag } from './zeit';

/** Entfernte Periode; `faelligAm` ist `null`, wenn das Audit sie nicht nennt (Altbestand). */
export type EntferntePeriode = Periode & { faelligAm: Date | null };

export interface PlanZumStand {
  /** Zum Stichtag geplante, später entfernte Perioden (aufsteigend). */
  entfernt: EntferntePeriode[];
  /** Bezeichnungen der erst nach dem Stichtag eingeplanten Perioden. */
  spaeterAngelegt: ReadonlySet<string>;
  /** Eine spätere Neuplanung nennt ihre Perioden nicht oder nicht lesbar. */
  unvollstaendig: boolean;
}

const labels = (x: unknown): string[] | null =>
  Array.isArray(x) && x.every((l) => typeof l === 'string') ? x : null;

/** Fälligkeit einer entfernten Periode: Nachgeplante waren später fällig als gewöhnlich. */
function faelligkeit(faelligkeiten: unknown, label: string): Date | null {
  if (!faelligkeiten || typeof faelligkeiten !== 'object') return null;
  if (!Object.hasOwn(faelligkeiten, label)) return null;
  const tag = (faelligkeiten as Record<string, unknown>)[label];
  return typeof tag === 'string' ? leseKalendertag(tag) : null;
}

/** Plan einer Kontrolle zum Stichtag aus ihren späteren Neuplanungen (älteste zuerst). */
export function planZumStand(spaeter: readonly SpaeterEintrag[]): PlanZumStand {
  const entfernt = new Map<string, EntferntePeriode>();
  const spaeterAngelegt = new Set<string>();
  let unvollstaendig = false;
  for (const e of spaeter) {
    if (e.aktion !== 'tcms.kontrolle.neu_geplant') continue;
    const weg = labels(e.detail['entfernt']);
    const neu = labels(e.detail['angelegt']);
    if (!weg || !neu) unvollstaendig = true;
    for (const label of weg ?? []) {
      // Erst nach dem Stichtag angelegt und wieder entfernt: gehörte nie zum Stand.
      if (spaeterAngelegt.delete(label)) continue;
      const p = periodeAusLabel(label);
      if (p)
        entfernt.set(label, { ...p, faelligAm: faelligkeit(e.detail['faelligkeiten'], label) });
      else unvollstaendig = true;
    }
    for (const label of neu ?? []) spaeterAngelegt.add(label);
  }
  return {
    entfernt: [...entfernt.values()].sort((a, b) => a.von.getTime() - b.von.getTime()),
    spaeterAngelegt,
    unvollstaendig,
  };
}

/**
 * Gab es eine Durchführung zum Stichtag schon? Nicht, wenn sie danach außerplanmäßig oder
 * durch eine Neuplanung bzw. Fortsetzung entstand (`spaeterAngelegt`). Andere später
 * angelegte Zeilen gehören zum Plan ihrer Kontrolle (etwa mit Version 1 rückwirkend geplant).
 */
export function vorhandenZumStand(
  d: { ausserplanmaessig: boolean; periodeLabel: string; createdAt: Date },
  ende: Date,
  spaeterAngelegt: ReadonlySet<string>,
): boolean {
  return (
    d.createdAt.getTime() <= ende.getTime() ||
    !(d.ausserplanmaessig || spaeterAngelegt.has(d.periodeLabel))
  );
}

/**
 * Zeile einer später entfernten geplanten Durchführung (sie war unberührt), gleich für Kontext und
 * Detail: Periode und Fälligkeit aus dem Audit der Neuplanung; nennt es keine Fälligkeit
 * (Altbestand), wie bei der Planung aus dem Kontrollstand. Die `id` ist keine Durchführungs-ID.
 */
export function entfernteDurchfuehrung(
  kontrolleId: string,
  stand: { gueltigAb: Date; faelligNachTagen: number },
  p: EntferntePeriode,
) {
  return {
    id: `${kontrolleId}:${p.label}`,
    periodeLabel: p.label,
    periodeVon: p.von,
    periodeBis: p.bis,
    faelligAm: p.faelligAm ?? addTage(p.bis, stand.faelligNachTagen),
    status: 'GEPLANT' as const,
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
  };
}
