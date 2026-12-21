// =============================================================================
// Rückblick auf Risiken gegen PostgreSQL (DB_TESTS=1, eigener Tenant): Der Stand
// zu einem Stichtag bleibt nach späteren Fachoperationen gleich.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { schreibeAudit } from '@tcms/db';
import { brutto } from '@tcms/domain';
import {
  BEGRUENDUNG,
  legeProgrammAn,
  type Programm,
} from '../bereiche/risiken-kontrollen/__tests__/fixture';
import {
  risikenFreigeben,
  risikenZurFreigabe,
  risikoNeuBewerten,
  risikoZurueckweisen,
} from '../bereiche/risiken-kontrollen/risiken';
import { am, dienst, rueckblick, SPAETER, unterschiede, VORHER } from './rueckblick-testhilfe';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Rückblick: Risiken', () => {
  let p: Programm;
  let r: ReturnType<typeof rueckblick>;
  beforeAll(async () => {
    p = await legeProgrammAn(randomUUID());
    r = rueckblick(p);
  });

  /** Andere Werte bei gleicher Bruttoklasse: Häufigkeit und Plan der Kontrollen bleiben. */
  const neuBewerten = async (risikoId: string) => {
    const s = await r.offenerRisikostand(risikoId);
    const klasse = (n: 1 | 2 | 3, w = s.w) => brutto(s.s, w, n).klasse;
    const bisher = klasse(s.r as 1 | 2 | 3);
    const neu = (['SELTEN', 'MOEGLICH', 'WAHRSCHEINLICH', 'HAEUFIG'] as const)
      .flatMap((w) => ([1, 2, 3] as const).map((n) => ({ w, r: n })))
      .find((x) => (x.w !== s.w || x.r !== s.r) && klasse(x.r, x.w) === bisher)!;
    await dienst(r.hb, (ctx) =>
      risikoNeuBewerten(ctx, {
        mandantId: p.mandantId,
        risikoId,
        standId: s.id,
        s: s.s,
        ...neu,
        gt: s.gt,
        begruendung: BEGRUENDUNG,
      }),
    );
  };
  const einreichen = (risikoId: string) =>
    dienst(r.hb, (ctx) =>
      risikenZurFreigabe(ctx, { mandantId: p.mandantId, risikoIds: [risikoId] }),
    );
  const freigeben = async (risikoId: string) => {
    const { id: standId } = await r.offenerRisikostand(risikoId);
    await dienst(r.bt, (ctx) =>
      risikenFreigeben(ctx, { mandantId: p.mandantId, risiken: [{ risikoId, standId }] }),
    );
  };

  it('Freigabe, Phasen und Lücken bleiben nach Neubewertung und erneuter Freigabe gleich', async () => {
    const id = [...p.risiken.values()][0]!;
    const vorher = await r.lies();
    const risiko = vorher.kontext.risiken.find((x) => x.id === id)!;
    expect(risiko).toMatchObject({
      freigabe: 'FREIGEGEBEN',
      freigabeEingereichtVon: p.personen.hb,
      freigegebenVon: p.personen.bt,
    });
    expect(vorher.kontext.phasen[1]!.erfuellt).toBe(true);

    await am(SPAETER, () => neuBewerten(id));
    expect(unterschiede(vorher, await r.lies())).toEqual([]);
    await am(SPAETER, () => einreichen(id));
    expect(unterschiede(vorher, await r.lies())).toEqual([]);
    await am(SPAETER, () => freigeben(id));
    expect(unterschiede(vorher, await r.lies())).toEqual([]);
    expect((await r.liesRisiko(id)).risiko).toMatchObject({
      freigabe: 'FREIGEGEBEN',
      freigegebenAm: risiko.freigegebenAm,
    });
  });

  it('eine am Stichtag offene Einreichung bleibt nach Freigabe bzw. Zurückweisung offen', async () => {
    const [, a, b] = [...p.risiken.values()] as [string, string, string];
    await am(VORHER, async () => {
      for (const id of [a, b]) {
        await neuBewerten(id);
        await einreichen(id);
      }
    });
    const vorher = await r.lies();
    for (const id of [a, b])
      expect(vorher.risiken.risiken.find((x) => x.id === id)).toMatchObject({
        freigabe: 'ZUR_FREIGABE',
        freigabeEingereichtVon: p.personen.hb,
      });
    expect(vorher.kontext.phasen[1]!.erfuellt).toBe(false);

    await am(SPAETER, async () => {
      await freigeben(a);
      await dienst(r.bt, (ctx) =>
        risikoZurueckweisen(ctx, {
          mandantId: p.mandantId,
          risikoId: b,
          begruendung: BEGRUENDUNG,
        }),
      );
    });
    expect(unterschiede(vorher, await r.lies())).toEqual([]);
    // Zum Tag der Entscheidung gilt sie.
    const danach = await r.lies('2026-10-20');
    expect(danach.risiken.risiken.find((x) => x.id === a)).toMatchObject({
      freigabe: 'FREIGEGEBEN',
      freigegebenVon: p.personen.bt,
    });
    expect(danach.risiken.risiken.find((x) => x.id === b)).toMatchObject({
      freigabe: 'BEWERTET',
      freigabeEingereichtVon: null,
    });
  });

  it('Altbestand ohne „freigabeVorher“: frühere Freigabe aus den Einträgen bis zum Stichtag', async () => {
    const id = [...p.risiken.values()][3]!;
    const spur = (iso: string, aktion: string, actorId: string, detail = {}) =>
      am(iso, () =>
        r.db((tx) =>
          schreibeAudit(tx, {
            actorId,
            actorName: 'Person',
            aktion,
            objektTyp: 'Risiko',
            objektId: id,
            programmId: p.programmId,
            detail,
          }),
        ),
      );
    const { hb, bt, vertretung } = p.personen;
    await spur(VORHER, 'tcms.risiko.freigegeben', bt, { eingereichtVon: hb });
    await spur(SPAETER, 'tcms.risiko.neu_bewertet', hb, {
      freigabe: { vorher: 'FREIGEGEBEN', nachher: 'BEWERTET' },
    });
    await spur(SPAETER, 'tcms.risiko.zur_freigabe', vertretung);
    await spur(SPAETER, 'tcms.risiko.freigegeben', bt, { eingereichtVon: vertretung });
    await r.db((tx) =>
      tx.risiko.update({
        where: { id },
        data: { freigabeEingereichtVon: vertretung, freigegebenAm: new Date(SPAETER) },
      }),
    );
    expect((await r.liesRisiko(id)).risiko).toMatchObject({
      freigabe: 'FREIGEGEBEN',
      freigabeEingereichtVon: hb,
      freigegebenVon: bt,
      freigegebenAm: new Date(VORHER).toISOString(),
    });
  });
});
