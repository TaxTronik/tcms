// =============================================================================
// Rückblick auf Compliance-Ziele gegen PostgreSQL (DB_TESTS=1, eigener Tenant):
// Anzeige, Phase und Grundelement nennen zum Stichtag dieselbe Freigabe.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  erteileFreigabe,
  fordereFreigabeCodeAn,
} from '../bereiche/programm-beschreibung/freigaben';
import { fordereZieleFreigabeAn } from '../bereiche/programm-beschreibung/ziele';
import { legeProgrammAn, type Programm } from '../bereiche/risiken-kontrollen/__tests__/fixture';
import { am, dienst, rueckblick, SPAETER, unterschiede, VORHER } from './rueckblick-testhilfe';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Rückblick: Ziele', () => {
  let p: Programm;
  let r: ReturnType<typeof rueckblick>;
  let zielId: string;
  const { ENTWURF, ANGEFORDERT } = { ENTWURF: '2026-10-15', ANGEFORDERT: '2026-10-17' };

  beforeAll(async () => {
    p = await legeProgrammAn(randomUUID());
    r = rueckblick(p);
    zielId = await r.db(async (tx) => {
      const tb = await tx.teilbereich.findFirstOrThrow({
        where: { programmId: p.programmId },
        orderBy: { id: 'asc' },
      });
      const z = await tx.complianceZiel.create({
        data: {
          teilbereichId: tb.id,
          text: 'Weiteres Ziel',
          wesentlichkeitEur: 1000,
          risikoappetit: 'GERING',
          createdAt: new Date('2026-10-14T09:00:00Z'),
        },
      });
      return z.id;
    });
  });

  it('Entwurf und offene Freigabe bleiben nach der Freigabe durch den Mandanten bestehen', async () => {
    const sicht = async (stand: string) => {
      const { kontext } = await r.lies(stand);
      return {
        ziel: kontext.ziele.find((z) => z.id === zielId),
        bedingung: kontext.phasen
          .flatMap((x) => x.bedingungen)
          .filter((b) => /Ziele/.test(b.text))
          .map((b) => b.erfuellt),
        luecken: kontext.grundelemente.find((g) => g.key === 'ziele')!.luecken,
      };
    };
    const entwurf = await sicht(ENTWURF);
    expect(entwurf.ziel).toMatchObject({ freigabe: 'ENTWURF', freigegebenVon: null });

    const { freigabeId } = await am(VORHER, () =>
      dienst(r.hb, (ctx) =>
        fordereZieleFreigabeAn(ctx, { mandantId: p.mandantId, empfaengerId: p.personen.gv }),
      ),
    );
    expect(await sicht(ENTWURF)).toEqual(entwurf);
    const angefordert = await sicht(ANGEFORDERT);
    expect(angefordert.ziel).toMatchObject({ freigabe: 'AUSSTEHEND', freigegebenAm: null });
    expect(angefordert.bedingung).toContain(false);
    expect(angefordert.luecken).not.toEqual([]);
    const alles = await r.lies(ANGEFORDERT);

    await am(SPAETER, async () => {
      const zu = { mandantId: p.mandantId, freigabeId };
      await dienst(r.gv, (ctx) => fordereFreigabeCodeAn(ctx, zu));
      const { code } = await r.db((tx) =>
        tx.nachricht.findFirstOrThrow({
          where: { zweck: 'FREIGABE_CODE', daten: { path: ['freigabeId'], equals: freigabeId } },
          orderBy: { id: 'asc' },
          select: { code: true },
        }),
      );
      await dienst(r.gv, (ctx) => erteileFreigabe(ctx, { ...zu, code: code! }));
    });
    expect(await sicht(ENTWURF)).toEqual(entwurf);
    expect(await sicht(ANGEFORDERT)).toEqual(angefordert);
    expect(unterschiede(alles, await r.lies(ANGEFORDERT))).toEqual([]);
    const freigegeben = await sicht('2026-10-20');
    expect(freigegeben.ziel).toMatchObject({
      freigabe: 'FREIGEGEBEN',
      freigegebenVon: p.personen.gv,
    });
    expect(freigegeben.luecken.length).toBeLessThan(angefordert.luecken.length);
  });
});
