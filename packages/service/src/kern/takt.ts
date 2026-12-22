// =============================================================================
// Ereignisschleife frei halten: Lange Listen rechnen in Abschnitten. Zwischen
// zwei Abschnitten laufen andere Anfragen desselben Prozesses weiter
// (Zeitgeber, Sockets, Antworten der Datenbank).
// =============================================================================

/** Rechenzeit am Stück, nach der ein Abschnitt endet (Einzelschritte bleiben unteilbar). */
export const TAKT_MS = 20;

/**
 * Liefert eine Funktion, die nach jedem Teilschritt aufgerufen wird: Sie gibt
 * die Ereignisschleife frei, sobald seit der letzten Freigabe `ms` vergangen
 * sind, sonst kehrt sie sofort zurück.
 */
export function takt(ms: number = TAKT_MS): () => Promise<void> {
  let seit = performance.now();
  return async () => {
    if (performance.now() - seit < ms) return;
    await new Promise<void>((weiter) => setImmediate(weiter));
    seit = performance.now();
  };
}
