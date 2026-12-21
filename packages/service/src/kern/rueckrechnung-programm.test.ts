import { describe, expect, it } from 'vitest';
import { zielFreigabeZumStand } from './rueckrechnung-programm';

const ende = new Date('2026-10-15T21:59:59.999Z');
const ALT = new Date('2026-03-07T09:00:00Z');
const NEU = new Date('2026-10-20T09:00:00Z');

describe('Freigabe eines Ziels zum Stichtag (rein)', () => {
  const ziel = { id: 'z1', freigabe: 'FREIGEGEBEN' as const, freigegebenVon: 'gv' };
  const angefordert = (ziele?: string[]) => [
    { aktion: 'tcms.ziele.freigabe_angefordert', objektId: 'tb', detail: ziele ? { ziele } : {} },
  ];
  const offen = { freigegebenAm: null, freigegebenVon: null };

  it('gilt nur mit Freigabe bis zum Stichtag, sonst ausstehend', () => {
    expect(zielFreigabeZumStand({ ...ziel, freigegebenAm: ALT }, [], ende)).toEqual({
      freigabe: 'FREIGEGEBEN',
      freigegebenAm: ALT,
      freigegebenVon: 'gv',
    });
    const spaeter = { ...ziel, freigegebenAm: NEU };
    expect(zielFreigabeZumStand(spaeter, [], ende)).toEqual({ freigabe: 'AUSSTEHEND', ...offen });
  });

  it('ist vor der Anforderung ein Entwurf, auch ohne Angabe der Ziele (Altbestand)', () => {
    const spaeter = { ...ziel, freigegebenAm: NEU };
    for (const eintraege of [angefordert(), angefordert(['z1'])])
      expect(zielFreigabeZumStand(spaeter, eintraege, ende)).toEqual({
        freigabe: 'ENTWURF',
        ...offen,
      });
    expect(zielFreigabeZumStand(spaeter, angefordert(['z2']), ende).freigabe).toBe('AUSSTEHEND');
    // Eine spätere Anforderung für andere Ziele berührt freigegebene nicht.
    expect(
      zielFreigabeZumStand({ ...ziel, freigegebenAm: ALT }, angefordert(), ende).freigabe,
    ).toBe('FREIGEGEBEN');
    const entwurf = { id: 'z1', freigabe: 'ENTWURF' as const, ...offen };
    expect(zielFreigabeZumStand(entwurf, [], ende)).toEqual({ freigabe: 'ENTWURF', ...offen });
  });
});
