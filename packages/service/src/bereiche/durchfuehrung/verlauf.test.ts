// Verlauf der Durchführung: Jede Aktion, die dorthin gelangt, hat einen eigenen Text und
// zeigt nie den technischen Aktionsnamen. Das sind alle Aktionen `tcms.durchfuehrung.*`
// (aus dem Quelltext gelesen, damit eine neue auffällt) und die Aktionen anderer
// Objekte, die eine Durchführung im Detail nennen (`durchfuehrungId`).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { verlaufText } from './lesen';

const BEREICHE = path.resolve(import.meta.dirname, '..');
const AUS_ANDEREN_OBJEKTEN = ['tcms.feststellung.erfasst', 'tcms.feststellung.nachkontrolle'];

function geschriebeneAktionen(): string[] {
  const aktionen = new Set<string>();
  for (const datei of readdirSync(BEREICHE, { recursive: true, encoding: 'utf8' })) {
    if (!datei.endsWith('.ts') || datei.endsWith('.test.ts')) continue;
    // Nur Schreibstellen: `aktion: '…'` bzw. `protokoll(lage, '…')`.
    const text = readFileSync(path.join(BEREICHE, datei), 'utf8');
    for (const m of text.matchAll(
      /(?:aktion:|protokoll\(\s*lage,)\s*'(tcms\.durchfuehrung\.[a-z_]+)'/g,
    ))
      aktionen.add(m[1]!);
  }
  return [...aktionen].sort();
}

describe('Verlauf der Durchführung', () => {
  const aktionen = [...geschriebeneAktionen(), ...AUS_ANDEREN_OBJEKTEN];

  it('findet die Schreibstellen der Durchführung', () => {
    expect(aktionen).toEqual(
      expect.arrayContaining([
        'tcms.durchfuehrung.ausserplanmaessig',
        'tcms.durchfuehrung.begonnen',
        'tcms.durchfuehrung.gegengezeichnet',
        'tcms.durchfuehrung.nachtrag_angelegt',
      ]),
    );
  });

  it.each(aktionen)('%s hat einen lesbaren Text', (aktion) => {
    const kuerzel = aktion.split('.').pop()!;
    const t = verlaufText(aktion, {}, 'KANZLEI');
    expect(t).not.toBe('');
    expect([kuerzel, kuerzel.replace(/_/g, ' ')]).not.toContain(t);
  });
});
