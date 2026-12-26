// =============================================================================
// Liste „letzte“ im Detail einer Durchführung zu einem früheren Stichtag, gegen
// PostgreSQL (DB_TESTS=1, eigener Tenant): Eine spätere Neuplanung nimmt ihr keine
// damals geplante Periode weg; Detail und Kontext nennen dieselben.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { am, DANACH, dienst, rueckblick, SPAETER, VORHER } from '../../kern/rueckblick-testhilfe';
import {
  BEGRUENDUNG,
  legeProgrammAn,
  type Programm,
} from '../risiken-kontrollen/__tests__/fixture';
import {
  frequenzAbweichungBeantragen,
  frequenzAbweichungEntscheiden,
} from '../risiken-kontrollen/kontrollen';
import { ladeDurchfuehrung } from './lesen';
import { beantrageEntfallen } from './operationen';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Durchführungsdetail: letzte im Rückblick', () => {
  let p: Programm;
  let r: ReturnType<typeof rueckblick>;
  beforeAll(async () => {
    p = await legeProgrammAn(randomUUID());
    r = rueckblick(p);
  });

  it('nennt die am Stichtag geplanten Perioden auch nach einer Neuplanung', async () => {
    const { mandantId } = p;
    const vorher = await r.lies();
    const kontrolle = vorher.kontext.kontrollen.find(
      (k) =>
        k.partei === 'KANZLEI' &&
        k.frequenz.turnus === 'MONATLICH' &&
        k.ableitung.mindest.turnus !== 'MONATLICH',
    )!;
    const { id: kontrolleId } = kontrolle;
    const dezember = vorher.kontext.durchfuehrungen.find(
      (d) => d.kontrolleId === kontrolleId && d.periodeLabel === 'Dezember 2026',
    )!;
    // Der offene Antrag hält den Dezember im Plan, während die Neuplanung die Monate davor ersetzt.
    await am(VORHER, () =>
      dienst(r.hb, (ctx) =>
        beantrageEntfallen(ctx, {
          mandantId,
          durchfuehrungId: dezember.id,
          begruendung: BEGRUENDUNG,
        }),
      ),
    );
    const letzte = async (stand: string) => {
      const d = await am(DANACH, () =>
        dienst(r.bt, (ctx) =>
          ladeDurchfuehrung(ctx, { mandantId, durchfuehrungId: dezember.id, stand }),
        ),
      );
      // Dieselben Zeilen wie im Kontext zum selben Stichtag.
      const { kontext } = await r.lies(stand);
      expect(d.letzte).toEqual(
        kontext.durchfuehrungen
          .filter((x) => x.kontrolleId === kontrolleId && x.periodeVon < dezember.periodeVon)
          .sort((a, b) => b.periodeVon.localeCompare(a.periodeVon))
          .slice(0, 3)
          .map(({ id, periodeLabel, anzeige, entfernt }) => ({
            id,
            periodeLabel,
            anzeige,
            entfernt,
          })),
      );
      return d.letzte.map((x) => [x.periodeLabel, x.anzeige, x.entfernt]);
    };

    const damals = await letzte('2026-10-17');
    expect(damals.map(([label]) => label)).toEqual([
      'November 2026',
      'Oktober 2026',
      'September 2026',
    ]);
    expect(damals.every(([, , entfernt]) => entfernt === false)).toBe(true);

    const offenerStand = () =>
      r.db((tx) =>
        tx.kontrolleStand.findFirstOrThrow({
          where: { kontrolleId, gueltigBis: null },
          orderBy: { id: 'asc' },
        }),
      );
    await am(SPAETER, async () => {
      const { id: standId } = await offenerStand();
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
      const { id: beantragt } = await offenerStand();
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

    const danach = await letzte('2026-10-17');
    expect(danach.map(([label, anzeige]) => [label, anzeige])).toEqual(
      damals.map(([label, anzeige]) => [label, anzeige]),
    );
    expect(danach.map(([, , entfernt]) => entfernt)).toContain(true);
    // Im aktuellen Stand gibt es keine entfernten Zeilen.
    expect((await letzte('2026-10-21')).every(([, , entfernt]) => entfernt === false)).toBe(true);
  }, 60_000);
});
