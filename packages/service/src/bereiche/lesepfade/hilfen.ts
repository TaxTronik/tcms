// =============================================================================
// Hilfen des Bereichs „lesepfade": Eingaben prüfen (die Demo ruft ohne HTTP),
// Antworten gegen den Vertrag prüfen (fail closed) und interne Lesestände in
// JSON-Werte abbilden (ISO-Strings statt `Date`, ADR 0001 §7).
// =============================================================================

import { DienstFehler, nichtBerechtigt, type Akteur, type MandantBezug } from '@tcms/contract';

import type { Schema } from '../../kern/eingabe';
import { takt } from '../../kern/takt';

export { pruefeEingabe } from '../../kern/eingabe';
export type { Schema } from '../../kern/eingabe';

/** Interner Fehler: die eigene Antwort verletzt den Vertrag (nie als 400 an den Aufrufer). */
export class VertragsFehler extends Error {
  constructor(bereich: string) {
    super(`[service] Antwort von ${bereich} verletzt den Vertrag`);
    this.name = 'VertragsFehler';
  }
}

/**
 * Prüft die eigene Antwort streng gegen den Vertrag, bevor sie den Dienst
 * verlässt: unbekannte Felder oder falsche Typen ergeben einen internen Fehler
 * (500) statt einer ungeplanten Herausgabe von Daten.
 */
export function antwortNach<T>(schema: Schema<T>, bereich: string, wert: unknown): T {
  const p = schema.safeParse(wert);
  if (!p.success) throw new VertragsFehler(bereich);
  return p.data;
}

const LISTEN_ABSCHNITT = 200;

/**
 * Wie `antwortNach(schema, bereich, alsJson(wert))` für Antworten über sehr viele
 * Mandanten: Die Listen der obersten Ebene werden in Abschnitten abgebildet und
 * geprüft, dazwischen läuft die Ereignisschleife weiter (`takt`). Nur für Schemas
 * ohne Regel über eine ganze Liste (Länge, Eindeutigkeit).
 */
export async function langeAntwortNach<T extends object>(
  schema: Schema<T>,
  bereich: string,
  wert: Record<string, unknown>,
): Promise<T> {
  const listen = Object.entries(wert).filter((e): e is [string, unknown[]] => Array.isArray(e[1]));
  const ohneListen = { ...wert, ...Object.fromEntries(listen.map(([feld]) => [feld, []])) };
  const pruefe = (teil: object) =>
    antwortNach(schema, bereich, alsJson({ ...ohneListen, ...teil })) as Record<string, unknown[]>;
  const antwort = pruefe({});
  const atme = takt();
  for (const [feld, liste] of listen) {
    for (let i = 0; i < liste.length; i += LISTEN_ABSCHNITT) {
      antwort[feld]!.push(...pruefe({ [feld]: liste.slice(i, i + LISTEN_ABSCHNITT) })[feld]!);
      await atme();
    }
  }
  return antwort as T;
}

/** `Date` → ISO-8601 (UTC); `null` bleibt `null`. */
export function iso(d: Date): string;
export function iso(d: Date | null): string | null;
export function iso(d: Date | null): string | null {
  return d ? d.toISOString() : null;
}

/**
 * Bildet einen intern bereits explizit aufgebauten Lesestand in JSON-Werte ab:
 * `Date` → ISO-String, Felder mit `undefined` entfallen. Alles, was kein
 * schlichter JSON-Wert ist (Map, Set, Klassen, Funktionen, BigInt), ist ein
 * Programmierfehler und wird abgewiesen.
 */
export function alsJson(wert: unknown): unknown {
  if (wert === null || typeof wert === 'string' || typeof wert === 'boolean') return wert;
  if (typeof wert === 'number') {
    if (!Number.isFinite(wert)) throw new VertragsFehler('alsJson');
    return wert;
  }
  if (wert instanceof Date) return wert.toISOString();
  if (Array.isArray(wert)) return wert.map(alsJson);
  if (typeof wert === 'object' && Object.getPrototypeOf(wert) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(wert)) if (v !== undefined) out[k] = alsJson(v);
    return out;
  }
  throw new VertragsFehler('alsJson');
}

/** Nur Kanzleipersonen (mandantenübergreifende Lesepfade, ADR 0001 §3.3). */
export function nurKanzlei(a: Akteur): Extract<Akteur, { art: 'KANZLEI' }> {
  if (a.art !== 'KANZLEI') {
    throw nichtBerechtigt('PARTEI', 'Nur für Personen der Kanzlei.');
  }
  return a;
}

/**
 * Akteur mit Bezug auf einen Mandanten aus der von der kanzleikonsole
 * bestätigten Liste (Body, gebunden über `req.b`, ADR 0001 §3.3). Wirkt wie
 * `cli` für genau diesen Mandanten; der Bezug aus der Bestätigung selbst wird
 * dabei ersetzt, nie ergänzt.
 */
export function mitListenBezug(
  a: Extract<Akteur, { art: 'KANZLEI' }>,
  bezug: MandantBezug,
): Extract<Akteur, { art: 'KANZLEI' }> {
  return Object.freeze({
    ...a,
    mandant: Object.freeze({
      id: bezug.id.toLowerCase(),
      zustaendigBerufstraeger: bezug.zustaendigBerufstraeger === true,
      hauptbearbeitung: bezug.hauptbearbeitung === true,
    }),
  });
}
