// =============================================================================
// Rückblick auf die CMS-Beschreibung gegen PostgreSQL (DB_TESTS=1, eigener
// Tenant): Zurückweisung, erneute Einreichung und Freigabe wirken nicht zurück.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  fordereBeschreibungsfreigabeAn,
  gibBeschreibungZurReview,
  ladeBeschreibung,
  legeBeschreibungsversionAn,
  schliesseBeschreibungsreviewAb,
  weiseBeschreibungsreviewZurueck,
} from '../bereiche/programm-beschreibung/beschreibung';
import {
  BEGRUENDUNG,
  legeProgrammAn,
  type Programm,
} from '../bereiche/risiken-kontrollen/__tests__/fixture';
import {
  am,
  DANACH,
  dienst,
  rueckblick,
  SPAETER,
  STAND,
  unterschiede,
  VORHER,
} from './rueckblick-testhilfe';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Rückblick: Beschreibung', () => {
  let p: Programm;
  let r: ReturnType<typeof rueckblick>;
  beforeAll(async () => {
    p = await legeProgrammAn(randomUUID());
    r = rueckblick(p);
  });

  /** Beschreibung und Kontext zum Stichtag; `status` ist ausdrücklich der heutige Status. */
  const lies = (stand = STAND) =>
    am(DANACH, () =>
      dienst(r.bt, async (ctx) => {
        const { versionen, ...b } = await ladeBeschreibung(ctx, { mandantId: p.mandantId, stand });
        return {
          versionen: versionen.map(({ status: _heute, ...v }) => v),
          zurueckweisungen: b.zurueckweisungen,
          freigaben: b.freigaben,
        };
      }),
    );

  it('eine laufende Review bleibt nach Zurückweisung, erneuter Einreichung und Freigabe sichtbar', async () => {
    const { mandantId } = p;
    const { versionId } = await am(VORHER, () =>
      dienst(r.hb, (ctx) => legeBeschreibungsversionAn(ctx, { mandantId })),
    );
    const zu = { mandantId, versionId };
    await am(VORHER, () => dienst(r.hb, (ctx) => gibBeschreibungZurReview(ctx, zu)));
    const vorher = await lies();
    const kontextVorher = (await r.lies()).kontext;
    expect(vorher.versionen[0]).toMatchObject({
      anzeige: 'KANZLEI_REVIEW',
      reviewAngefordertVon: p.personen.hb,
      reviewAngefordertAm: new Date(VORHER).toISOString(),
    });
    expect(kontextVorher.beschreibungen[0]!.status).toBe('KANZLEI_REVIEW');
    const pruefe = async () => {
      expect(unterschiede(vorher, await lies())).toEqual([]);
      expect(unterschiede(kontextVorher, (await r.lies()).kontext)).toEqual([]);
    };

    await am(SPAETER, () =>
      dienst(r.bt, (ctx) =>
        weiseBeschreibungsreviewZurueck(ctx, { ...zu, begruendung: BEGRUENDUNG }),
      ),
    );
    await pruefe();
    await am(SPAETER, () => dienst(r.hb, (ctx) => gibBeschreibungZurReview(ctx, zu)));
    await pruefe();
    await am(SPAETER, () =>
      dienst(r.bt, async (ctx) => {
        const b = await ladeBeschreibung(ctx, { mandantId });
        await schliesseBeschreibungsreviewAb(ctx, {
          ...zu,
          abschnitteSha256: b.versionen[0]!.abschnitteSha256!,
        });
      }),
    );
    await am(SPAETER, () =>
      dienst(r.hb, (ctx) =>
        fordereBeschreibungsfreigabeAn(ctx, {
          ...zu,
          empfaengerId: p.personen.gv,
          verantwortung: { berufstraeger: null, bearbeitung: null },
          namen: [],
        }),
      ),
    );
    await pruefe();
    const [danach] = (await lies('2026-10-20')).versionen;
    expect(danach).toMatchObject({
      anzeige: 'BEIM_MANDANTEN',
      reviewAngefordertAm: new Date(SPAETER).toISOString(),
      reviewVon: p.personen.bt,
    });
  });
});
