// =============================================================================
// Periodenbezeichnung der Nachkontrolle: ohne Nummer der Feststellung, weil auch
// Kontakte des Mandanten sie lesen (Portal) – die Nummer verriete eine
// vertrauliche Feststellung. Die Kanzlei sieht den Bezug im Anlass der
// Durchführung. Ältere Einträge tragen die Nummer in der gespeicherten
// Bezeichnung; das Portal gibt sie nur über `periodeFuerPortal` aus.
// =============================================================================

export const NACHKONTROLLE_LABEL = 'außerplanmäßig (Nachkontrolle)';

/** Bezeichnung für das Portal; auch für Nachträge zu älteren Nachkontrollen. */
export function periodeFuerPortal(label: string): string {
  return label.replace(/\(Nachkontrolle [^)]*\)/g, '(Nachkontrolle)');
}
