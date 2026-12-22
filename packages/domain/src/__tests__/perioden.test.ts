import { describe, expect, it } from 'vitest';
import { periodeAusLabel, perioden, utc } from '../perioden';

describe('Periode aus ihrer Bezeichnung', () => {
  it('kehrt die Bezeichnung jeder Periode aller Turnusse um', () => {
    for (const turnus of ['MONATLICH', 'QUARTALSWEISE', 'JAEHRLICH'] as const) {
      const alle = perioden(turnus, utc(2026, 1, 1), utc(2027, 12, 31));
      expect(alle.length).toBeGreaterThan(0);
      for (const p of alle) expect(periodeAusLabel(p.label)).toEqual(p);
    }
  });

  it('erfindet zu unbekannten Bezeichnungen keine Periode', () => {
    for (const label of ['', 'Q5 2026', 'Mai', 'Mai 26', 'außerplanmäßig (Ereignis 2026-T-0001)'])
      expect(periodeAusLabel(label)).toBeNull();
  });

  it('ohne Zeitraum (Beginn nach dem Ende) keine Perioden', () => {
    for (const turnus of ['MONATLICH', 'QUARTALSWEISE', 'JAEHRLICH'] as const) {
      expect(perioden(turnus, utc(2027, 1, 1), utc(2026, 12, 31))).toEqual([]);
      expect(perioden(turnus, utc(2026, 12, 31), utc(2026, 12, 31))).toHaveLength(1);
    }
  });
});
