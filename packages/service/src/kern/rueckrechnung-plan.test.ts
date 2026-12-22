import { describe, expect, it } from 'vitest';
import { planZumStand, vorhandenZumStand } from './rueckrechnung-plan';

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

  it('nennt die damalige Fälligkeit entfernter Perioden, im Altbestand keine', () => {
    const faellig = (...e: ReturnType<typeof neuGeplant>[]) =>
      planZumStand(e).entfernt.map((p) => p.faelligAm?.toISOString().slice(0, 10) ?? null);
    const angabe = (faelligkeiten: unknown) =>
      neuGeplant({ entfernt: monate, angelegt: ['Q4 2026'], faelligkeiten });
    const tage = { 'Oktober 2026': '2026-12-20', 'November 2026': '2026-12-30' };
    expect(faellig(angabe(tage))).toEqual(['2026-12-20', '2026-12-30', null]);
    for (const x of [undefined, null, [], 'x', { 'Oktober 2026': 'bald' }])
      expect(faellig(angabe(x))).toEqual([null, null, null]);
    // Es zählt die erste Neuplanung nach dem Stichtag, nicht eine spätere derselben Periode.
    const zurueck = neuGeplant({ entfernt: ['Q4 2026'], angelegt: monate });
    const spaeter = angabe({ 'Oktober 2026': '2027-03-01' });
    expect(faellig(angabe(tage), zurueck, spaeter)[0]).toBe('2026-12-20');
  });

  it('vorhanden zum Stichtag: weder später außerplanmäßig noch später eingeplant', () => {
    const ende = new Date('2026-10-17T21:59:59.999Z');
    const d = (createdAt: string, ausserplanmaessig = false) => ({
      ausserplanmaessig,
      periodeLabel: 'Oktober 2026',
      createdAt: new Date(createdAt),
    });
    const [vorher, danach] = ['2026-10-01T09:00:00Z', '2026-10-20T09:00:00Z'] as const;
    const eingeplant = new Set(['Oktober 2026']);
    expect(vorhandenZumStand(d(vorher, true), ende, eingeplant)).toBe(true);
    expect(vorhandenZumStand(d(danach, true), ende, new Set())).toBe(false);
    expect(vorhandenZumStand(d(danach), ende, eingeplant)).toBe(false);
    // Mit Version 1 rückwirkend geplant: gehört zum Plan.
    expect(vorhandenZumStand(d(danach), ende, new Set())).toBe(true);
  });
});
