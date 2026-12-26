// =============================================================================
// Periodenbezeichnung der Nachkontrolle: ohne Nummer der Feststellung, weil auch
// Kontakte des Mandanten sie lesen (Portal) – die Nummer verriete eine
// vertrauliche Feststellung. Die Kanzlei sieht den Bezug im Anlass der
// Durchführung; wo eine Antwort ihn nicht führt, ergänzt `periodeFuerKanzlei`
// die Nummer. Ältere Einträge tragen die Nummer in der gespeicherten
// Bezeichnung; das Portal gibt sie nur über `periodeFuerPortal` aus.
// =============================================================================

export const NACHKONTROLLE_LABEL = 'außerplanmäßig (Nachkontrolle)';

/** Anlass der Nachkontrolle zu einer Feststellung (Nummer je Programm eindeutig). */
export const nachkontrolleAnlass = (feststellungNummer: string): string =>
  `Nachkontrolle ${feststellungNummer}`;

/** Bezeichnung für das Portal; auch für Nachträge zu älteren Nachkontrollen. */
export function periodeFuerPortal(label: string): string {
  return label.replace(/\(Nachkontrolle [^)]*\)/g, '(Nachkontrolle)');
}

/** Bezeichnung für Kanzlei-Antworten ohne `anlass`: mit der Nummer aus dem Anlass. */
export function periodeFuerKanzlei(d: { periodeLabel: string; anlass: string | null }): string {
  const { anlass } = d;
  return anlass && /^Nachkontrolle \S+$/.test(anlass)
    ? d.periodeLabel.replace('(Nachkontrolle)', () => `(${anlass})`)
    : d.periodeLabel;
}
