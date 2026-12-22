// =============================================================================
// Zahl der Nachweise je Durchführung, gezählt nur für die genannten
// Durchführungen. `_count` mit Bedingung in einem `include` fasst dagegen erst
// alle Nachweise der Kanzlei zusammen und verknüpft danach: Jede Mandantenseite
// würde mit dem Gesamtbestand langsamer.
// =============================================================================

import type { Tx } from '@tcms/db';

/**
 * Nachweise je Durchführung ohne entfernte; mit `bis` nur die bis dahin
 * angehängten (historischer Stand). Durchführungen ohne Nachweis fehlen.
 */
export async function zaehleNachweise(
  tx: Tx,
  durchfuehrungIds: readonly string[],
  bis: Date | null = null,
): Promise<ReadonlyMap<string, number>> {
  if (durchfuehrungIds.length === 0) return new Map();
  const zeilen = await tx.$queryRaw<{ id: string; zahl: number }[]>`
    SELECT "durchfuehrungId" AS id, count(*)::int AS zahl
      FROM "Nachweis"
     WHERE "durchfuehrungId" = ANY(${[...durchfuehrungIds]}::text[])
       AND "entferntAm" IS NULL
       AND (${bis}::timestamp IS NULL OR "hochgeladenAm" <= ${bis}::timestamp)
     GROUP BY "durchfuehrungId"`;
  return new Map(zeilen.map((z) => [z.id, z.zahl]));
}
