import { sichtbareLaenge } from '@tcms/contract/basis';

/**
 * Länge eines Freitexts, gezählt wie im Vertrag (`freitext`): die Mindestlänge
 * in sichtbaren Zeichen, die Obergrenze am getrimmten Text. Grundlage für
 * Zähler und Sperre des Absendens; geprüft wird im Dienst.
 */
export interface TextLage {
  /** Sichtbare Zeichen (Mindestlänge). */
  sichtbar: number;
  /** Länge für die Obergrenze. */
  laenge: number;
  zuKurz: boolean;
  zuLang: boolean;
  ok: boolean;
}

export function textLage(text: string, min: number, max: number): TextLage {
  const sichtbar = sichtbareLaenge(text);
  const laenge = text.trim().length;
  const zuKurz = sichtbar < min;
  const zuLang = laenge > max;
  return { sichtbar, laenge, zuKurz, zuLang, ok: !zuKurz && !zuLang };
}

const zahl = (n: number) => n.toLocaleString('de-DE');

/** Anzeige des Zählers: erst die Mindestlänge, danach die Obergrenze. */
export function zaehlerText(lage: TextLage, min: number, max: number): string {
  if (lage.zuLang)
    return `${zahl(lage.laenge)} von höchstens ${zahl(max)} Zeichen – ${zahl(lage.laenge - max)} zu viel`;
  if (lage.zuKurz) return `${zahl(lage.sichtbar)} von mindestens ${zahl(min)} Zeichen`;
  return `${zahl(lage.laenge)} von höchstens ${zahl(max)} Zeichen`;
}

/** Zusatz am Feldnamen, z. B. „(30 bis 4.000 Zeichen)“, ohne Mindestlänge „(höchstens 4.000 Zeichen)“. */
export const grenzenText = (min: number, max: number) =>
  min > 0 ? `(${zahl(min)} bis ${zahl(max)} Zeichen)` : `(höchstens ${zahl(max)} Zeichen)`;

/** Höchstlänge einer Begründung, wenn der Aufrufer nichts anderes nennt (engste Grenze des Vertrags). */
export const BEGRUENDUNG_MAX = 2000;
