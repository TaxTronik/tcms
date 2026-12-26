import { describe, expect, it } from 'vitest';
import { ArbeitskorbAntwortSchema } from './lesepfade';

const eintrag = {
  mandant: { id: '3c3c3c3c-3333-4333-8333-33333333abcd', name: 'Beispiel Outdoor GmbH' },
  art: 'EREIGNIS_VERWERFEN',
  key: 'ckereignis00000000000001',
  objektId: 'ckereignis00000000000001',
  titel: '2026-T-0001 · Neues Lager in Tschechien',
  detail: 'Ereignis verwerfen',
  begruendung: 'Das Lager wurde nie eröffnet, die Meldung beruhte auf einem Irrtum.',
  beantragtVon: ['22222222-2222-4222-8222-222222222222'],
  beantragtAm: null,
};
const ok = (v: unknown) => ArbeitskorbAntwortSchema.shape.vierAugen.safeParse([v]).success;

describe('Vertrag Arbeitskorb: Vier-Augen-Bestätigungen', () => {
  it('nennt das Verwerfen eines Ereignisses als eigene Art', () => {
    expect(ok(eintrag)).toBe(true);
    // Feststellung und Ereignis bleiben unterscheidbar: Der Link führt zu verschiedenen Objekten.
    expect(ok({ ...eintrag, art: 'VERWERFEN' })).toBe(true);
    for (const art of ['EREIGNIS', 'ereignis_verwerfen', null, undefined])
      expect(ok({ ...eintrag, art }), String(art)).toBe(false);
    expect(ok({ ...eintrag, antragId: 'x' })).toBe(false);
  });
});
