// =============================================================================
// Jede Audit-Aktion des Dienstes hat in der Oberfläche eine Bezeichnung, und
// keine Bezeichnung überlebt ihre Aktion (statisch, wie im Dienst
// kern/rueckrechnung-aktionen.test.ts). Aktionen, die nur noch im Bestand
// stehen, bleiben über FRUEHERE_AKTIONEN lesbar.
// =============================================================================

import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AUDIT_AKTIONEN, auditBezeichnung, FRUEHERE_AKTIONEN } from './bezeichnungen';

const PAKETE = join(dirname(fileURLToPath(import.meta.url)), '../../../../../packages');

function aktionenIn(quelle: string): string[] {
  const gefunden = new Set<string>();
  for (const datei of readdirSync(join(PAKETE, quelle), { recursive: true, encoding: 'utf8' })) {
    if (!datei.endsWith('.ts') || /__tests__|\.test\.ts$|testhilfe/.test(datei)) continue;
    const text = readFileSync(join(PAKETE, quelle, datei), 'utf8');
    for (const [, a] of text.matchAll(/['"`](tcms\.[a-z0-9_]+\.[a-z0-9_]*[a-z0-9])['"`]/g))
      gefunden.add(a!);
  }
  return [...gefunden].sort();
}

describe('Bezeichnungen der Audit-Aktionen', () => {
  const imDienst = aktionenIn('service/src');

  it('gibt es genau für die Aktionen des Dienstes', () => {
    expect(imDienst.length).toBeGreaterThan(50);
    expect(Object.keys(AUDIT_AKTIONEN).sort()).toEqual(imDienst);
  });

  it('decken auch den Bestand ab, ohne eine heutige Aktion zu verdecken', () => {
    const fruehere = Object.keys(FRUEHERE_AKTIONEN);
    expect(fruehere.filter((a) => a in AUDIT_AKTIONEN)).toEqual([]);
    const seed = aktionenIn('db/seeds');
    expect(seed.length).toBeGreaterThan(5);
    expect(seed.filter((a) => auditBezeichnung(a) === a)).toEqual([]);
    expect(auditBezeichnung('tcms.risiko.neubewertung_erledigt')).toBe(
      'Folge „Risiko neu bewerten“ erledigt',
    );
  });

  it('eine unbekannte Aktion erscheint mit ihrem Code', () => {
    expect(auditBezeichnung('tcms.kuenftig.neu')).toBe('tcms.kuenftig.neu');
    expect(auditBezeichnung('constructor')).toBe('constructor');
  });

  it('sind eindeutig, damit zwei Aktionen nicht gleich aussehen', () => {
    const texte = Object.values(AUDIT_AKTIONEN);
    expect(texte.filter((t, i) => texte.indexOf(t) !== i)).toEqual([]);
  });
});
