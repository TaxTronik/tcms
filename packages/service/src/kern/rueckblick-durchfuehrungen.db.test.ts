// =============================================================================
// Rückblick auf Durchführungen gegen PostgreSQL (DB_TESTS=1, eigener Tenant): Weder
// spätere Nachweise noch eine Neuplanung ändern frühere Stichtage.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { haengeNachweisAn } from '../bereiche/durchfuehrung/operationen';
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
import { am, dienst, rueckblick, SPAETER, unterschiede, VORHER } from './rueckblick-testhilfe';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Rückblick: Durchführungen', () => {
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

  it('zählt Nachweise nur bis zum Stichtag, auch im Zeitraum', async () => {
    const vorher = await r.lies();
    const d = vorher.kontext.durchfuehrungen.find(
      (x) => x.partei === 'KANZLEI' && x.status === 'GEPLANT',
    )!;
    const haengeAn = (zeit: string) =>
      am(zeit, () =>
        dienst(r.hb, (ctx) =>
          haengeNachweisAn(ctx, {
            mandantId: p.mandantId,
            durchfuehrungId: d.id,
            verweis: {
              dokumentId: randomUUID(),
              dateiname: 'beleg.pdf',
              mime: 'application/pdf',
              groesse: 10,
              sha256: randomUUID().replaceAll('-', '').repeat(2),
            },
          }),
        ),
      );
    const zahl = (x: typeof vorher) =>
      x.kontext.durchfuehrungen.find((y) => y.id === d.id)!.nachweise;
    await haengeAn(VORHER);
    const mitEinem = await r.lies();
    expect([zahl(vorher), zahl(mitEinem)]).toEqual([0, 1]);
    await haengeAn(SPAETER);
    expect(zahl(await r.lies('2026-10-20'))).toBe(2);
    expect(unterschiede(mitEinem, await r.lies())).toEqual([]);
  });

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
          mindestBisher: kontrolle.ableitung.mindest,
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
