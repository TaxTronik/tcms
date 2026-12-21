import { describe, expect, it } from 'vitest';
import {
  bewerteSchwelle,
  fernverkaeufeImJahr,
  inCent,
  standNichtAktuell,
  summeEur,
  type LandUmsatz,
} from '../index';

const status = (lfd: number, vj = 0) => bewerteSchwelle(lfd, vj).status;

describe('EU-Lieferschwelle (Vergleich in Cent)', () => {
  it('Grenzwerte 9.999,99 / 10.000,00 / 10.000,01 EUR', () => {
    expect(status(9_999.99)).toBe('WARNUNG');
    expect(status(10_000)).toBe('WARNUNG');
    expect(status(10_000.01)).toBe('UEBERSCHRITTEN');
    expect(status(0, 10_000)).toBe('UNTERSCHRITTEN');
    expect(status(0, 10_000.01)).toBe('UEBERSCHRITTEN');
  });

  it('Grenzwerte der Warnstufe 7.999,99 / 8.000,00 EUR', () => {
    expect(status(7_999.99)).toBe('UNTERSCHRITTEN');
    expect(status(8_000)).toBe('WARNUNG');
  });

  it('Gleitkommasummen genau an der Grenze kippen den Status nicht', () => {
    // Als Gleitkommasumme 10000.000000000002 bzw. 7999.999999999999.
    const ueber = [4_885.13, 3_513.34, 1_601.53];
    const warn = [4_985.33, 2_286.56, 728.11];
    expect(ueber.reduce((s, x) => s + x, 0)).not.toBe(10_000);
    expect(warn.reduce((s, x) => s + x, 0)).not.toBe(8_000);
    expect(status(ueber.reduce((s, x) => s + x, 0))).toBe('WARNUNG');
    expect(status(warn.reduce((s, x) => s + x, 0))).toBe('WARNUNG');
    // Jede Reihenfolge ergibt dieselbe Summe.
    for (const xs of [ueber, [...ueber].reverse(), [ueber[1]!, ueber[0]!, ueber[2]!]]) {
      expect(summeEur(xs)).toBe(10_000);
      expect(status(summeEur(xs))).toBe('WARNUNG');
    }
    expect(summeEur(warn)).toBe(8_000);
    expect(summeEur([])).toBe(0);
  });

  it('Anteil und Label rechnen auf dem Cent-Betrag', () => {
    const e = bewerteSchwelle(8_000.004, 0);
    expect(e.anteilLfd).toBe(0.8);
    expect(e.label).toBe('Warnung · 80 %');
    expect(inCent(4_885.13)).toBe(488_513);
  });
});

describe('EU-Fernverkäufe im Kalenderjahr des Stichtags', () => {
  const l = (land: string, stand: string, lfd: number, vorjahr = 0): LandUmsatz => ({
    land,
    lfd,
    vorjahr,
    stand: new Date(`${stand}T00:00:00Z`),
  });
  const zum = (jahr: number, ...staende: LandUmsatz[]) => {
    const s = fernverkaeufeImJahr(jahr, staende);
    return { ...s, status: bewerteSchwelle(s.lfd, s.vorjahr).status };
  };

  it('Jahreswechsel: am 31.12. laufendes Jahr, ab dem 1.1. Vorjahr', () => {
    const staende = [l('FR', '2026-12-31', 7_000, 100), l('AT', '2026-12-31', 4_000, 200)];
    expect(zum(2026, ...staende)).toEqual({
      lfd: 11_000,
      vorjahr: 300,
      status: 'UEBERSCHRITTEN',
    });
    expect(zum(2027, ...staende)).toEqual({ lfd: 0, vorjahr: 11_000, status: 'UEBERSCHRITTEN' });
    // Ein Stand vom 1.1. gehört ganz zum neuen Jahr.
    expect(zum(2027, l('FR', '2027-01-01', 0, 7_000), l('AT', '2026-12-31', 4_000))).toEqual({
      lfd: 0,
      vorjahr: 11_000,
      status: 'UEBERSCHRITTEN',
    });
  });

  it('teilweise fortgeschrieben: eine Überschreitung im Vorjahr geht nicht verloren', () => {
    expect(zum(2027, l('FR', '2027-01-31', 500, 7_000), l('AT', '2026-12-31', 4_000))).toEqual({
      lfd: 500,
      vorjahr: 11_000,
      status: 'UEBERSCHRITTEN',
    });
  });

  it('teilweise fortgeschrieben: Vorjahresumsätze lösen keinen Fehlalarm im laufenden Jahr aus', () => {
    expect(zum(2027, l('FR', '2027-05-31', 4_000, 2_000), l('AT', '2026-12-31', 6_500))).toEqual({
      lfd: 4_000,
      vorjahr: 8_500,
      status: 'UNTERSCHRITTEN',
    });
  });

  it('Stände vor dem Vorjahr zählen für kein Jahr; Deutschland und Drittländer nie', () => {
    expect(
      zum(
        2027,
        l('FR', '2025-12-31', 50_000, 60_000),
        l('DE', '2027-03-31', 90_000, 90_000),
        l('CH', '2027-03-31', 90_000, 90_000),
        l('AT', '2027-03-31', 100.1, 200.2),
      ),
    ).toEqual({ lfd: 100.1, vorjahr: 200.2, status: 'UNTERSCHRITTEN' });
    expect(zum(2027)).toEqual({ lfd: 0, vorjahr: 0, status: 'UNTERSCHRITTEN' });
  });

  it('nicht aktuell: Datenstand vor dem Kalenderjahr', () => {
    expect(standNichtAktuell(new Date('2026-12-31T00:00:00Z'), 2027)).toBe(true);
    expect(standNichtAktuell(new Date('2027-01-01T00:00:00Z'), 2027)).toBe(false);
  });
});
