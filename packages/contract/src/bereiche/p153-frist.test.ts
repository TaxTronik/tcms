// Befund 62: Eine Frist ohne Wirkung nimmt die §-153-Würdigung nicht an, statt sie still zu verwerfen.
import { describe, expect, it } from 'vitest';
import { P153BodySchema, P153EntscheidungSchema, P153Schema } from './feststellungen-ereignisse';

const BODY = { begruendung: 'Umsatz ist vollständig in der OSS-Meldung enthalten.', bisher: null };
const ZIEL = {
  mandantId: '7a1e0000-0000-4000-8000-00000000d3e0',
  feststellungId: 'z3zkgob8arq2q00yabcd1234',
};
const FRIST = '2026-12-31';

describe('§-153-Würdigung: Frist nur, wo sie wirkt (Befund 62)', () => {
  const pruefe = (x: object) => [
    P153BodySchema.safeParse({ ...BODY, ...x }),
    P153Schema.safeParse({ ...BODY, ...ZIEL, ...x }),
  ];

  it('Berichtigung und weitere Klärung nehmen eine Frist an', () => {
    for (const entscheidung of ['BERICHTIGUNG', 'WEITERE_KLAERUNG'])
      for (const r of pruefe({ entscheidung, frist: FRIST })) expect(r.success).toBe(true);
  });

  it('Keine Pflicht und Übergabe weisen eine Frist mit Feld ab, ohne Frist gelten sie', () => {
    for (const entscheidung of ['KEINE_PFLICHT', 'UEBERGABE']) {
      for (const r of pruefe({ entscheidung })) expect(r.success).toBe(true);
      for (const r of pruefe({ entscheidung, frist: FRIST })) {
        expect(r.success).toBe(false);
        expect(r.error?.issues.map((i) => i.path)).toEqual([['frist']]);
      }
    }
  });

  it('alle vier Optionen bleiben gleichrangig: keine hat einen Standardwert', () => {
    for (const r of pruefe({})) expect(r.success).toBe(false);
    expect(P153EntscheidungSchema.options).toHaveLength(4);
  });
});
