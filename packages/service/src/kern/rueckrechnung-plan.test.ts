import { describe, expect, it } from 'vitest';
import { planZumStand } from './rueckrechnung-plan';

const neuGeplant = (detail: Record<string, unknown>) => ({
  aktion: 'tcms.kontrolle.neu_geplant',
  objektId: 'k',
  detail,
});

describe('Durchführungsplan zum Stichtag (rein)', () => {
  const monate = ['Oktober 2026', 'November 2026', 'Dezember 2026'];
  const sicht = (spaeter: ReturnType<typeof neuGeplant>[]) => {
    const p = planZumStand(spaeter);
    return {
      entfernt: p.entfernt.map((x) => x.label),
      angelegt: [...p.spaeterAngelegt],
      unvollstaendig: p.unvollstaendig,
    };
  };

  it('stellt entfernte Perioden wieder her und nennt die später angelegten', () => {
    expect(sicht([])).toEqual({ entfernt: [], angelegt: [], unvollstaendig: false });
    expect(sicht([neuGeplant({ entfernt: [...monate].reverse(), angelegt: ['Q4 2026'] })])).toEqual(
      { entfernt: monate, angelegt: ['Q4 2026'], unvollstaendig: false },
    );
  });

  it('mehrere Neuplanungen: nur der Plan vor der ersten zählt', () => {
    const hin = neuGeplant({ entfernt: monate, angelegt: ['Q4 2026'] });
    const zurueck = neuGeplant({ entfernt: ['Q4 2026'], angelegt: monate });
    // Die Monate gibt es wieder, aber als neue Durchführungen.
    expect(sicht([hin, zurueck])).toEqual({
      entfernt: monate,
      angelegt: monate,
      unvollstaendig: false,
    });
    expect(sicht([hin, zurueck, hin])).toEqual({
      entfernt: monate,
      angelegt: ['Q4 2026'],
      unvollstaendig: false,
    });
  });

  it('kennzeichnet Neuplanungen ohne lesbare Perioden, statt sie zu erraten', () => {
    for (const detail of [{}, { entfernt: 3, angelegt: 1 }, { entfernt: ['KW 40'], angelegt: [] }])
      expect(sicht([neuGeplant(detail)])).toEqual({
        entfernt: [],
        angelegt: [],
        unvollstaendig: true,
      });
  });
});
