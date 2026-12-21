// =============================================================================
// Empfänger einer Freigabe zum Stichtag: eine Regel für Freigaben-Historie,
// CMS-Beschreibung und Risikoansicht.
// =============================================================================

import type { Tx } from '@tcms/db';

/**
 * Empfänger je Freigabe zum Stichtag: Eine Neuadressierung nach der Grenze überschreibt die
 * Zeile, der frühere Empfänger steht im Audit (`tcms.freigabe.neu_adressiert`, `vorherId`).
 * Je Freigabe zählt die erste Neuadressierung nach der Grenze; ohne sie der heutige Empfänger.
 */
export async function empfaengerZumStichtag(
  tx: Tx,
  freigaben: readonly { id: string; empfaengerId: string }[],
  grenze: Date,
  historisch: boolean,
): Promise<Map<string, string>> {
  const je = new Map(freigaben.map((f) => [f.id, f.empfaengerId]));
  if (!historisch || freigaben.length === 0) return je;
  const spaeter = await tx.auditEvent.findMany({
    where: {
      objektTyp: 'Freigabe',
      objektId: { in: freigaben.map((f) => f.id) },
      aktion: 'tcms.freigabe.neu_adressiert',
      at: { gt: grenze },
    },
    orderBy: { pos: 'asc' },
    select: { objektId: true, detail: true },
  });
  const gesehen = new Set<string>();
  for (const a of spaeter) {
    if (gesehen.has(a.objektId)) continue;
    gesehen.add(a.objektId);
    const vorher = (a.detail as Record<string, unknown> | null)?.['vorherId'];
    if (typeof vorher === 'string') je.set(a.objektId, vorher);
  }
  return je;
}
