// =============================================================================
// Rückblick auf den Durchführungsplan gegen PostgreSQL (DB_TESTS=1, eigener
// Tenant): Eine Neuplanung ändert Plan und Prüflast früherer Stichtage nicht.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  BEGRUENDUNG,
  legeProgrammAn,
  type Programm,
} from '../bereiche/risiken-kontrollen/__tests__/fixture';
import {
  frequenzAbweichungAufheben,
  frequenzAbweichungBeantragen,
  frequenzAbweichungEntscheiden,
} from '../bereiche/risiken-kontrollen/kontrollen';
import { am, dienst, rueckblick, SPAETER, unterschiede } from './rueckblick-testhilfe';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Rückblick: Durchführungsplan', () => {
  let p: Programm;
  let r: ReturnType<typeof rueckblick>;
  beforeAll(async () => {
    p = await legeProgrammAn(randomUUID());
    r = rueckblick(p);
  });

  const offenerStand = (kontrolleId: string) =>
    r.db((tx) =>
      tx.kontrolleStand.findFirstOrThrow({
        where: { kontrolleId, gueltigBis: null },
        orderBy: { id: 'asc' },
      }),
    );

  it('Abweichung auf quartalsweise und zurück: Plan, nächste Durchführung und Prüflast bleiben', async () => {
    const { mandantId } = p;
    const vorher = await r.lies();
    const kontrolle = vorher.kontext.kontrollen.find(
      (k) => k.frequenz.turnus === 'MONATLICH' && k.ableitung.mindest.turnus !== 'MONATLICH',
    )!;
    expect(kontrolle).toBeDefined();
    const { id: kontrolleId } = kontrolle;
    const detail = await r.liesKontrolle(kontrolleId);
    type Stand = Awaited<ReturnType<typeof r.lies>>;
    type Detail = Awaited<ReturnType<typeof r.liesKontrolle>>;
    /** Zurückgerechnete Zeilen tragen eine eigene Kennung und das Kennzeichen `entfernt`. */
    const vergleichbar = (x: Stand | Detail) =>
      JSON.parse(
        JSON.stringify(x, (_k, v: unknown) =>
          typeof v === 'object' && v !== null && 'periodeLabel' in v
            ? { ...v, id: `${(v as { periodeLabel: string }).periodeLabel}`, entfernt: null }
            : v,
        ),
      ) as { kontext?: { ausgeblendet: number } };
    const pruefe = async () => {
      const danach = await r.lies();
      const a = vergleichbar(vorher);
      const b = vergleichbar(danach);
      // Zahl der ausgeblendeten späteren Einträge.
      a.kontext!.ausgeblendet = b.kontext!.ausgeblendet = 0;
      expect(unterschiede(a, b)).toEqual([]);
      const detailDanach = await r.liesKontrolle(kontrolleId);
      expect(unterschiede(vergleichbar(detail), vergleichbar(detailDanach))).toEqual([]);
      return danach.kontext.durchfuehrungen.filter((d) => d.entfernt);
    };

    await am(SPAETER, async () => {
      const { id: standId } = await offenerStand(kontrolleId);
      await dienst(r.hb, (ctx) =>
        frequenzAbweichungBeantragen(ctx, {
          mandantId,
          kontrolleId,
          standId,
          turnus: 'QUARTALSWEISE',
          anlass: false,
          begruendung: BEGRUENDUNG,
        }),
      );
      const { id: beantragt } = await offenerStand(kontrolleId);
      await dienst(r.bt, (ctx) =>
        frequenzAbweichungEntscheiden(ctx, {
          mandantId,
          kontrolleId,
          standId: beantragt,
          entscheidung: 'FREIGEBEN',
        }),
      );
    });
    const danach = await r.lies('2026-10-20');
    const plan = danach.kontext.durchfuehrungen.filter((d) => d.kontrolleId === kontrolleId);
    expect(plan.map((d) => d.periodeLabel)).toContain('Q4 2026');
    expect(plan.map((d) => d.periodeLabel)).not.toContain('Dezember 2026');
    const entfernt = await pruefe();
    expect(entfernt.map((d) => d.periodeLabel)).toContain('Dezember 2026');
    expect(entfernt.every((d) => d.status === 'GEPLANT')).toBe(true);

    // Aufgehoben: dieselben Perioden entstehen als neue Durchführungen erneut.
    await am('2026-10-21T08:00:00Z', async () => {
      const { id: standId } = await offenerStand(kontrolleId);
      await dienst(r.hb, (ctx) =>
        frequenzAbweichungAufheben(ctx, {
          mandantId,
          kontrolleId,
          standId,
          begruendung: BEGRUENDUNG,
        }),
      );
    });
    await pruefe();
  });
});
