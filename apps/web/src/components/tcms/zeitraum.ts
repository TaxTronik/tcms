// =============================================================================
// Ende und Fortsetzung des Wirksamkeitszeitraums für die Anzeige (reine
// Funktionen). Regeln und Grenzen der Fortsetzung prüft der Dienst
// (`wirksamkeitszeitraumFortsetzen`); hier stehen Hinweis, Vorschlag und die
// Grenzen des Datumsfelds.
// =============================================================================

import {
  addTage,
  fmtDatum,
  fmtDatumKurz,
  isoDatum,
  relativTage,
  tageZwischen,
  utc,
} from '@tcms/domain';

/** Beginn und Ende; nach einer Fortsetzung über den Jahreswechsel beide mit Jahr. */
export function zeitraumSpanne(ab: Date, bis: Date): string {
  const beginn = ab.getUTCFullYear() === bis.getUTCFullYear() ? fmtDatumKurz(ab) : fmtDatum(ab);
  return `${beginn} – ${fmtDatum(bis)}`;
}

/** So viele Tage vorher weist die Oberfläche auf das Ende hin (ein Quartalsturnus). */
export const ENDE_NAHT_TAGE = 90;

/** Hinweis zum Ende des Zeitraums am Stichtag; `null`, solange es weit genug entfernt ist. */
export function zeitraumEnde(
  wirksamBis: Date,
  stand: Date,
): { art: 'NAHT' | 'VERSTRICHEN'; text: string } | null {
  const tage = tageZwischen(stand, wirksamBis);
  if (tage > ENDE_NAHT_TAGE) return null;
  const ende = fmtDatum(wirksamBis);
  return tage < 0
    ? {
        art: 'VERSTRICHEN',
        text: `Der Wirksamkeitszeitraum endete am ${ende}. Ohne Fortsetzung werden keine weiteren Kontrollen geplant.`,
      }
    : {
        art: 'NAHT',
        text: `Der Wirksamkeitszeitraum endet am ${ende} (${relativTage(tage)}). Ohne Fortsetzung endet mit ihm die Planung der Kontrollen.`,
      };
}

/** Derselbe Kalendertag `jahre` später (29. Februar: in Gemeinjahren der 28.). */
function jahreSpaeter(d: Date, jahre: number): Date {
  const x = utc(d.getUTCFullYear() + jahre, d.getUTCMonth() + 1, d.getUTCDate());
  return x.getUTCMonth() === d.getUTCMonth() ? x : addTage(x, -1);
}

/** Gesehenes Ende, erlaubte Spanne und Vorschlag für das neue Ende (JJJJ-MM-TT). */
export function fortsetzung(
  wirksamBis: Date,
  heute: Date,
): { bisher: string; min: string; max: string; vorschlag: string } {
  const jahre = [1, 2, 3].find((n) => jahreSpaeter(wirksamBis, n) > heute) ?? 3;
  return {
    bisher: isoDatum(wirksamBis),
    min: isoDatum(addTage(wirksamBis, 1)),
    max: isoDatum(jahreSpaeter(wirksamBis, 3)),
    vorschlag: isoDatum(jahreSpaeter(wirksamBis, jahre)),
  };
}
