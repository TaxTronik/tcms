// =============================================================================
// Rückrechnung zum Stichtag für den Durchführungsplan: Eine Neuplanung löscht
// unberührte geplante Durchführungen und legt neue an. Ihr Audit nennt die
// Bezeichnungen der entfernten und angelegten Perioden.
// =============================================================================

import { periodeAusLabel, type Periode } from '@tcms/domain';
import type { SpaeterEintrag } from './rueckrechnung';

export interface PlanZumStand {
  /** Zum Stichtag geplante, später entfernte Perioden (aufsteigend). */
  entfernt: Periode[];
  /** Bezeichnungen der erst nach dem Stichtag eingeplanten Perioden. */
  spaeterAngelegt: ReadonlySet<string>;
  /** Eine spätere Neuplanung nennt ihre Perioden nicht oder nicht lesbar. */
  unvollstaendig: boolean;
}

const labels = (x: unknown): string[] | null =>
  Array.isArray(x) && x.every((l) => typeof l === 'string') ? x : null;

/** Plan einer Kontrolle zum Stichtag aus ihren späteren Neuplanungen (älteste zuerst). */
export function planZumStand(spaeter: readonly SpaeterEintrag[]): PlanZumStand {
  const entfernt = new Map<string, Periode>();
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
      if (p) entfernt.set(label, p);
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
