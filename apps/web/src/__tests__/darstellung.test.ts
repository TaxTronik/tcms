// Helle/dunkle Darstellung: das Skript im Kopf und sein Nachziehen, wenn React das Dokument im
// Browser neu aufbaut (404 beim direkten Aufruf) und Skripte dabei nicht laufen.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DARSTELLUNG_SKRIPT, stelleDarstellungHer } from '../components/ui/darstellung';

/** Führt das Skript gegen einen nachgebildeten Browser aus; Ergebnis: Klassen am <html>. */
function klassen(gespeichert: string | null, systemDunkel: boolean, skript = DARSTELLUNG_SKRIPT) {
  const gesetzt = new Set<string>();
  new Function('localStorage', 'window', 'document', skript)(
    { getItem: () => gespeichert },
    { matchMedia: () => ({ matches: systemDunkel }) },
    { documentElement: { classList: gesetzt } },
  );
  return [...gesetzt];
}

describe('Darstellung hell/dunkel', () => {
  it('folgt der gespeicherten Wahl, sonst dem System', () => {
    expect(klassen('dark', false)).toEqual(['dark']);
    expect(klassen('light', true)).toEqual([]);
    expect(klassen(null, true)).toEqual(['dark']);
    expect(klassen(null, false)).toEqual([]);
  });

  it('führt nach einem Neuaufbau dasselbe Skript noch einmal aus', () => {
    const ausgefuehrt: string[] = [];
    const element = { textContent: '', remove: () => ausgefuehrt.push('entfernt') };
    stelleDarstellungHer({
      createElement: () => element,
      head: { append: (e: typeof element) => ausgefuehrt.push(e.textContent) },
    } as unknown as Document);
    expect(ausgefuehrt).toEqual([DARSTELLUNG_SKRIPT, 'entfernt']);
  });

  it('das Wurzel-Layout enthält Skript und Nachziehen', () => {
    const layout = readFileSync(
      fileURLToPath(new URL('../app/layout.tsx', import.meta.url)),
      'utf8',
    );
    expect(layout).toContain('__html: DARSTELLUNG_SKRIPT');
    expect(layout).toContain('<DarstellungNachziehen />');
  });
});
