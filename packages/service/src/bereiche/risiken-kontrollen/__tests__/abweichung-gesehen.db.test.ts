// Die zweite Person gibt eine Frequenzabweichung nur zu der Mindestfrequenz
// frei, die sie gesehen hat (Befund 18).
import { frequenzLabel } from '@tcms/domain';
import { describe, expect, it } from 'vitest';
import { frequenzAbweichungBeantragen, frequenzAbweichungEntscheiden } from '../kontrollen';
import {
  bewerteNeu,
  btVon,
  hbVon,
  im,
  kontext,
  kontrolleVon,
  leitungVon,
  planText,
  richteEin,
} from './ablauf';
import { BEGRUENDUNG, fehlerVon } from './fixture';

const CODE = 'K-EC-19';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Freigabe einer Frequenzabweichung', () => {
  it('Neubewertung zwischen Ansicht und Freigabe: KONFLIKT, der Antrag bleibt bestehen', async () => {
    const w = await richteEin({
      am: '2026-01-10',
      stichtag: '2026-01-31',
      ab: '2026-02-01',
      bis: '2026-12-31',
    });
    const mindest = async () =>
      (await kontext(w)).kontrollen.find((k) => k.code === CODE)!.ableitung.mindest;
    const k = await kontrolleVon(w, CODE);
    const ziel = { mandantId: w.mandant, kontrolleId: k.id };
    const antrag = await im(w, hbVon(w), (ctx) =>
      frequenzAbweichungBeantragen(ctx, {
        ...ziel,
        standId: k.staende[0]!.id,
        turnus: 'KEIN',
        anlass: true,
        begruendung: BEGRUENDUNG,
      }),
    );
    const gesehen = await mindest();
    await bewerteNeu(w, 'EC-ERT-02', { s: 'H', w: 'HAEUFIG', r: 3, gt: 'FF' });
    const jetzt = await mindest();
    expect([gesehen.turnus, jetzt.turnus]).toEqual(['JAEHRLICH', 'MONATLICH']);
    // Der Kontrollstand ist derselbe – ihn allein zu nennen genügt nicht.
    expect((await kontrolleVon(w, CODE)).staende[0]!.id).toBe(antrag.standId);

    const plan = await planText(w, CODE);
    const entscheide = (mindestBisher: typeof gesehen) =>
      im(w, btVon(w), (ctx) =>
        frequenzAbweichungEntscheiden(ctx, {
          ...ziel,
          standId: antrag.standId,
          mindestBisher,
          entscheidung: 'FREIGEBEN',
        }),
      );
    const veraltet = await fehlerVon(entscheide(gesehen));
    expect(veraltet.code).toBe('KONFLIKT');
    expect(veraltet.message).toContain(frequenzLabel(jetzt));
    expect(await planText(w, CODE)).toEqual(plan);
    const offen = (await kontrolleVon(w, CODE)).staende[0]!;
    expect([offen.id, offen.abweichungFreigegebenVon]).toEqual([antrag.standId, null]);

    // Mit der aktuellen Mindestfrequenz entscheidet die zweite Person bewusst.
    expect((await entscheide(jetzt)).frequenz).toEqual({ turnus: 'KEIN', anlass: true });
  }, 60_000);

  it('Ablehnen und Zurückziehen hängen nicht an der gesehenen Mindestfrequenz', async () => {
    const w = await richteEin({
      am: '2026-01-10',
      stichtag: '2026-01-31',
      ab: '2026-02-01',
      bis: '2026-12-31',
    });
    for (const wer of [hbVon(w), leitungVon(w)]) {
      const k = await kontrolleVon(w, CODE);
      const ziel = { mandantId: w.mandant, kontrolleId: k.id };
      const antrag = await im(w, hbVon(w), (ctx) =>
        frequenzAbweichungBeantragen(ctx, {
          ...ziel,
          standId: k.staende[0]!.id,
          turnus: 'KEIN',
          anlass: true,
          begruendung: BEGRUENDUNG,
        }),
      );
      const r = await im(w, wer, (ctx) =>
        frequenzAbweichungEntscheiden(ctx, {
          ...ziel,
          standId: antrag.standId,
          mindestBisher: { turnus: 'MONATLICH', anlass: false },
          entscheidung: 'ABLEHNEN',
          begruendung: BEGRUENDUNG,
        }),
      );
      expect(r.frequenz.turnus).toBe('JAEHRLICH');
    }
  }, 60_000);
});
