import { parseDezimal } from '../durchfuehrung/werte';

// =============================================================================
// Regel des Betragsfelds (Befunde 33, 57): deutsche Schreibweise mit demselben
// Parser wie die Server Actions (`parseDezimal`). Unlesbares ergibt eine
// Meldung und `NaN` – nie den letzten lesbaren oder einen umgedeuteten Wert.
// `NaN` wird als JSON zu `null`; auch der Dienst nähme es nicht an.
// =============================================================================

export interface BetragRegel {
  /** Kleinster Betrag; ohne Angabe 0. */
  min?: number;
  max: number;
  /** Nur volle Euro (Wesentlichkeitsgrenze). */
  ganzeEuro?: boolean;
}

/** Tausendergruppen mit Punkt wie in `parseDezimal` („1.234", „12.500.000", „−1.234"). */
const GRUPPEN = /^[-−]?\d{1,3}(\.\d{3})+$/;

function nachkommastellen(eingabe: string): number {
  const s = eingabe.replace(/[\s€]/g, '');
  const teile = s.includes(',') ? s.split(',') : GRUPPEN.test(s) ? [s] : s.split('.');
  return teile[1]?.length ?? 0;
}

/** Eingabe → Betrag (leer → `null`, nicht annehmbar → `NaN` mit Meldung). */
export function leseBetrag(
  eingabe: string,
  { min = 0, max, ganzeEuro = false }: BetragRegel,
): { wert: number | null; fehler: string | null } {
  const n = parseDezimal(eingabe);
  const falsch = (fehler: string) => ({ wert: NaN, fehler });
  if (n === 'fehler') return falsch('Bitte einen Betrag wie 12.000 oder 1.250,50 eingeben.');
  if (n === null) return { wert: null, fehler: null };
  if (nachkommastellen(eingabe) > 2) return falsch('Bitte höchstens zwei Nachkommastellen.');
  if (ganzeEuro && !Number.isInteger(n)) return falsch('Bitte volle Euro ohne Cent eingeben.');
  if (n < min) return falsch(`Bitte einen Betrag ab ${zeigeBetrag(min)} € eingeben.`);
  if (n > max) return falsch(`Bitte höchstens ${zeigeBetrag(max)} € eingeben.`);
  return { wert: n, fehler: null };
}

/** Anzeige im Feld: „12.000", „1.250,50"; ohne Wert leer. */
export function zeigeBetrag(n: number | null): string {
  if (n === null || Number.isNaN(n)) return '';
  return n.toLocaleString('de-DE', {
    minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
    maximumFractionDigits: 2,
  });
}
