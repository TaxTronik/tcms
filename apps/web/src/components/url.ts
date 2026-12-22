/** Query-Parameter einer Seite, wie Next.js sie übergibt. */
export type SuchParameter = Record<string, string | string[] | undefined>;

/** Baut eine URL aus Pfad, bestehenden Query-Parametern und Änderungen (null entfernt). */
export function mitParams(
  pfad: string,
  sp: SuchParameter,
  aenderung: Record<string, string | null | undefined>,
): string {
  const p = new URLSearchParams();
  for (const k of Object.keys(sp)) {
    const wert = param(sp, k);
    if (wert !== '') p.set(k, wert);
  }
  for (const [k, v] of Object.entries(aenderung)) {
    if (v == null || v === '') p.delete(k);
    else p.set(k, v);
  }
  const q = p.toString();
  return q ? `${pfad}?${q}` : pfad;
}

/** Wert eines Parameters: der erste bei Wiederholung, leer ohne Angabe. */
export function param(sp: SuchParameter, k: string): string {
  const v = sp[k];
  return (Array.isArray(v) ? v[0] : v) ?? '';
}
