// Subpfad `@tcms/contract/basis`: Regeln ohne Abhängigkeiten für Client-Komponenten. Er darf nichts
// importieren (sonst käme der ganze Vertrag samt node:crypto in den Browser) und ist kein zweiter
// Stand der Regeln – der Vertrag gibt dieselben Objekte weiter.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as basis from '../basis';
import * as vertrag from '../index';

describe('Vertragsbasis', () => {
  it('importiert nichts', () => {
    const quelle = readFileSync(new URL('../basis.ts', import.meta.url), 'utf8');
    expect(quelle).not.toMatch(/^\s*(import|export)\b[^;]*\bfrom\b/m);
    expect(quelle).not.toMatch(/\b(import|require)\s*\(/);
  });

  it('der Vertrag gibt dieselben Regeln weiter', () => {
    expect(vertrag.sichtbareLaenge).toBe(basis.sichtbareLaenge);
    expect(vertrag.FRUEHESTER_TAG).toBe(basis.FRUEHESTER_TAG);
    expect(vertrag.FRUEHESTER_MONAT).toBe(basis.FRUEHESTER_MONAT);
  });

  it('die Grenzen sind genau die der Datumsschemas', () => {
    expect(vertrag.KalendertagSchema.safeParse(basis.FRUEHESTER_TAG).success).toBe(true);
    expect(vertrag.KalendertagSchema.safeParse('1989-12-31').success).toBe(false);
    expect(vertrag.MonatSchema.safeParse(basis.FRUEHESTER_MONAT).success).toBe(true);
    expect(vertrag.MonatSchema.safeParse('1899-12').success).toBe(false);
  });
});
