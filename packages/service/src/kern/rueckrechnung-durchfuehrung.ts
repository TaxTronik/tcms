// =============================================================================
// Durchführungen zum Stichtag: Jede Einreichung überschreibt an der Zeile Person und
// Zeitpunkt der vorigen, jede Zurückweisung ihren Vorgänger, und beide leeren die
// Bestätigung beim Mandanten. Die Prüfrunde, die zum Stichtag lief, steht im Audit –
// eine Regel für Kontext, Listen und Details.
// =============================================================================

import type { Tx } from '@tcms/db';
import { gruppiere } from './gruppen';

/** Schritte, aus denen Person und Zeitpunkte einer Prüfrunde folgen. */
const PRUEFSCHRITTE = [
  'tcms.durchfuehrung.begonnen',
  'tcms.durchfuehrung.eingereicht',
  'tcms.durchfuehrung.mandant_bestaetigt',
  'tcms.durchfuehrung.zurueckgewiesen',
] as const;

/** Audit-Eintrag eines Prüfschritts (nur, was die Rückrechnung liest). */
export interface Pruefschritt {
  aktion: string;
  actorId: string | null;
  at: Date;
}

interface MitPruefrunde {
  id: string;
  begonnenAm: Date | null;
  eingereichtAm: Date | null;
  zurueckgewiesenAm: Date | null;
  abgeschlossenAm: Date | null;
  entfallenAm: Date | null;
  durchgefuehrtVon: string | null;
  mandantBestaetigtVon: string | null;
}

const bis = (d: Date | null, ende: Date) => d !== null && d.getTime() <= ende.getTime();

/** Zum Stichtag begonnen und offen, seither eingereicht: Die Zeile kann Späteres nennen. */
const ueberschreibbar = (d: MitPruefrunde, ende: Date) =>
  d.eingereichtAm !== null &&
  (d.begonnenAm === null || bis(d.begonnenAm, ende)) &&
  !bis(d.abgeschlossenAm, ende) &&
  !bis(d.entfallenAm, ende);

/**
 * Durchführung mit der Prüfrunde zum Stichtag. `schritte` sind ihre Einträge bis dahin,
 * aufsteigend. Zeitpunkte der Zeile gelten, soweit sie bis zum Stichtag liegen; ohne
 * Eintrag (Altbestand) bleibt die Zeile, nur die Bestätigung ist dann unbekannt (`null`).
 */
export function pruefrundeZumStand<D extends MitPruefrunde>(
  d: D,
  schritte: readonly Pruefschritt[],
  ende: Date,
): D & { frueherePruefrunde?: boolean } {
  if (!ueberschreibbar(d, ende)) return d;
  const letzter = (aktion: (typeof PRUEFSCHRITTE)[number]) =>
    schritte.filter((s) => s.aktion === aktion).at(-1);
  const eingereicht = letzter('tcms.durchfuehrung.eingereicht');
  const zurueck = letzter('tcms.durchfuehrung.zurueckgewiesen');
  const durch = eingereicht ?? letzter('tcms.durchfuehrung.begonnen');
  const bestaetigt = letzter('tcms.durchfuehrung.mandant_bestaetigt');
  const pruefrunde = schritte.filter((s) => [eingereicht, zurueck, bestaetigt].includes(s));
  return {
    ...d,
    // Aus dem Audit eingesetzte Zeitpunkte: Der Status der Zeile gehört zu einer späteren Runde.
    frueherePruefrunde: !bis(d.eingereichtAm, ende) || !bis(d.zurueckgewiesenAm, ende),
    eingereichtAm: bis(d.eingereichtAm, ende)
      ? d.eingereichtAm
      : (eingereicht?.at ?? d.eingereichtAm),
    zurueckgewiesenAm: bis(d.zurueckgewiesenAm, ende)
      ? d.zurueckgewiesenAm
      : (zurueck?.at ?? d.zurueckgewiesenAm),
    // Person und Zeitpunkt aus derselben Quelle: Um Mitternacht kann der Schritt am Stichtag
    // liegen, sein später geschriebener Audit-Eintrag schon am nächsten Tag.
    durchgefuehrtVon: bis(d.eingereichtAm, ende)
      ? d.durchgefuehrtVon
      : (durch?.actorId ?? d.durchgefuehrtVon),
    // Nur eine Bestätigung aus der laufenden Prüfrunde: nach ihr kein weiterer Schritt.
    mandantBestaetigtVon:
      bestaetigt && pruefrunde.at(-1) === bestaetigt ? bestaetigt.actorId : null,
  };
}

/**
 * Durchführungen mit der Prüfrunde zum Stichtag (`ende`: Ende des Stichtags): eine
 * gebündelte Abfrage nur für die damals laufenden; im aktuellen Stand unverändert.
 */
export async function pruefrundenZumStand<D extends MitPruefrunde>(
  tx: Tx,
  liste: readonly D[],
  zeit: { historisch: boolean; ende: Date },
): Promise<(D & { frueherePruefrunde?: boolean })[]> {
  const ids = zeit.historisch
    ? liste.filter((d) => ueberschreibbar(d, zeit.ende)).map((d) => d.id)
    : [];
  if (ids.length === 0) return [...liste];
  const zeilen = await tx.auditEvent.findMany({
    where: {
      objektTyp: 'Durchfuehrung',
      objektId: { in: ids },
      aktion: { in: [...PRUEFSCHRITTE] },
      at: { lte: zeit.ende },
    },
    orderBy: { pos: 'asc' },
    select: { objektId: true, aktion: true, actorId: true, at: true },
  });
  const je = gruppiere(zeilen, (z) => z.objektId);
  return liste.map((d) => pruefrundeZumStand(d, je.get(d.id) ?? [], zeit.ende));
}
