// Betragsfeld der Demo: deutsche Schreibweise, Unlesbares wird gemeldet und nie umgedeutet.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { leseBetrag, zeigeBetrag } from '../components/ui/betrag';
import { Betragsfeld } from '../components/ui/betragsfeld';

describe('Betragsfeld (Befunde 33, 57)', () => {
  const regel = { max: 1_000_000 };

  it.each([
    ['12.000', 12000],
    ['1.250,50', 1250.5],
    ['1250', 1250],
    ['1.250', 1250],
    ['12,5', 12.5],
    ['0', 0],
    ['1.000.000 €', 1_000_000],
  ])('liest „%s“ als %d', (eingabe, wert) => {
    expect(leseBetrag(eingabe, regel)).toEqual({ wert, fehler: null });
  });

  it('leer ist kein Betrag und kein Fehler', () => {
    expect(leseBetrag('  ', regel)).toEqual({ wert: null, fehler: null });
  });

  it.each([
    ['12,345.67', 'Bitte einen Betrag wie 12.000 oder 1.250,50 eingeben.'],
    ['1.2.3', 'Bitte einen Betrag wie 12.000 oder 1.250,50 eingeben.'],
    ['viel', 'Bitte einen Betrag wie 12.000 oder 1.250,50 eingeben.'],
    ['1,255', 'Bitte höchstens zwei Nachkommastellen.'],
    ['1234.567', 'Bitte höchstens zwei Nachkommastellen.'],
    ['-1', 'Bitte einen Betrag ab 0 € eingeben.'],
    ['1.000.001', 'Bitte höchstens 1.000.000 € eingeben.'],
    ['2.000.000.000.000', 'Bitte höchstens 1.000.000 € eingeben.'],
  ])('meldet „%s“ und liefert keinen Ersatzwert', (eingabe, fehler) => {
    expect(leseBetrag(eingabe, regel)).toEqual({ wert: NaN, fehler });
  });

  it('volle Euro und negative Beträge nur, wo die Regel es vorgibt', () => {
    expect(leseBetrag('1.250', { ...regel, ganzeEuro: true }).wert).toBe(1250);
    expect(leseBetrag('1.250,00', { ...regel, ganzeEuro: true }).wert).toBe(1250);
    expect(leseBetrag('1.250,50', { ...regel, ganzeEuro: true }).fehler).toMatch(/volle Euro/);
    expect(leseBetrag('-12,5', { min: -100, max: 100 }).wert).toBe(-12.5);
    expect(leseBetrag('-2.000.000.000.000', { min: -100, max: 100 }).fehler).toBe(
      'Bitte einen Betrag ab -100 € eingeben.',
    );
  });

  // Das Minus der Anzeige („−1.000,00 €") nimmt der Parser an; die Zahl der
  // Nachkommastellen zählt in derselben Schreibweise.
  it.each(['-1.234', '−1.234', '−12.500.000', '−1.234,50', '−1234.5'])(
    'negative Beträge „%s“ mit Tausenderpunkt',
    (eingabe) => {
      const r = leseBetrag(eingabe, { min: -1e9, max: 1e9 });
      expect(r.fehler).toBeNull();
      expect(r.wert).toBe(leseBetrag(eingabe.replace('−', '-'), { min: -1e9, max: 1e9 }).wert);
    },
  );

  it('die Anzeige wird wieder als derselbe Betrag gelesen', () => {
    for (const n of [0, 5, 999, 1000, 12000, 1250.5, 0.05, 999999.99])
      expect(leseBetrag(zeigeBetrag(n), regel).wert, zeigeBetrag(n)).toBe(n);
    expect(zeigeBetrag(12000)).toBe('12.000');
    expect(zeigeBetrag(1250.5)).toBe('1.250,50');
    expect(zeigeBetrag(null)).toBe('');
  });

  it('ist ein Textfeld mit deutscher Schreibweise und Zifferntastatur', () => {
    const feld = renderToStaticMarkup(
      createElement(Betragsfeld, { name: 'eur', wert: 12000, max: 1e6 }),
    );
    expect(feld).toMatch(/<input[^>]*type="text"[^>]*inputMode="decimal"/i);
    expect(feld).toContain('value="12.000"');
    expect(feld).not.toContain('role="alert"');
  });
});
