import { FRUEHESTER_TAG } from '@tcms/contract/basis';

/**
 * Wohin führt eine Eingabe im Stichtag-Selektor (Befund 65)? `null`: nirgendwohin
 * – unvollständig, vor dem frühesten Tag (beim Tippen der Jahreszahl entsteht
 * z. B. 0006-10-16) oder schon angezeigt. `''`: zum aktuellen Stand.
 */
export function stichtagZiel(eingabe: string, stand: string, heute: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(eingabe) || eingabe < FRUEHESTER_TAG) return null;
  const ziel = eingabe >= heute ? heute : eingabe;
  if (ziel === stand) return null;
  return ziel === heute ? '' : ziel;
}
