// Neuplanung über echte Operationen: verstrichene Teilperioden (Befund 3) und
// ein Beginn des Wirksamkeitszeitraums in der Zukunft (Befund 15).
import { katalogRisiko } from '@tcms/domain';
import { describe, expect, it } from 'vitest';
import { bewerteNeu, durchfuehrungId, kontext, planText, richteEin, schliesseAb } from './ablauf';

const HOCH = { s: 'H', w: 'HAEUFIG', r: 3, gt: 'FF' } as const;

describe.skipIf(process.env['DB_TESTS'] !== '1')('Neuplanung nach einer Neubewertung', () => {
  it('Befund 3: der verstrichene Teil der ersetzten Periode bleibt geplant und wird nicht sofort überfällig', async () => {
    const w = await richteEin({
      am: '2026-01-10',
      stichtag: '2026-01-31',
      ab: '2026-02-01',
      bis: '2026-12-31',
    });
    w.stelle('2026-04-07T09:00:00Z');
    await schliesseAb(w, await durchfuehrungId(w, 'K-EC-14', 'Q1 2026'), 'OHNE_BEFUND');
    w.stelle('2026-11-20T09:00:00Z');
    const ueberfaellig = async (code: string) =>
      (await kontext(w)).durchfuehrungen
        .filter((d) => d.code === code && d.anzeige === 'UEBERFAELLIG')
        .map((d) => d.periodeLabel);
    const vorher = await ueberfaellig('K-EC-14');

    const quartal = await planText(w, 'K-EC-14');
    const r = await bewerteNeu(w, 'EC-GOB-02', { s: 'H', w: 'WAHRSCHEINLICH', r: 2, gt: 'FF' });
    expect(r.neuplanungen.find((x) => x.code === 'K-EC-14')).toMatchObject({
      entfernt: ['Q4 2026'],
      angelegt: ['Oktober 2026', 'November 2026', 'Dezember 2026'],
    });
    const nachher = await planText(w, 'K-EC-14');
    expect(nachher.slice(0, 3)).toEqual(quartal.slice(0, 3));
    const frist = (x: string) => x.split(':')[2];
    // Oktober: heute + Frist der Kontrolle (30 Tage), November: Periodenende + Frist.
    expect(nachher.slice(3).map(frist)).toEqual(['2026-12-20', '2026-12-30', '2027-01-30']);

    const jahr = await bewerteNeu(w, 'EC-ERT-02', HOCH);
    expect(jahr.neuplanungen.find((x) => x.code === 'K-EC-19')).toMatchObject({
      entfernt: ['Geschäftsjahr 2026'],
    });
    const monate = await planText(w, 'K-EC-19');
    expect(monate.map((x) => x.split(':')[0])).toEqual(
      [
        ...['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September'],
        ...['Oktober', 'November', 'Dezember'],
      ].map((m) => `${m} 2026`),
    );
    expect(await ueberfaellig('K-EC-14')).toEqual(vorher);
    expect(await ueberfaellig('K-EC-19')).toEqual([]);

    // Zurückgenommene Neubewertung am Folgetag: wieder der frühere Plan.
    w.stelle('2026-11-21T09:00:00Z');
    const { s, w: wk, r: reichweite, gt } = katalogRisiko('EC-ERT-02')!;
    await bewerteNeu(w, 'EC-ERT-02', { s, w: wk, r: reichweite, gt });
    expect((await planText(w, 'K-EC-19')).map((x) => x.split(':')[0])).toEqual([
      'Geschäftsjahr 2026',
    ]);
  }, 60_000);

  it('Befund 15: vor dem Wirksamkeitszeitraum entstehen keine Durchführungen davor', async () => {
    const w = await richteEin({
      am: '2026-10-19',
      stichtag: '2026-12-31',
      ab: '2027-01-01',
      bis: '2027-06-30',
    });
    expect((await planText(w, 'K-EC-19')).map((x) => x.split(':')[0])).toEqual([
      'Geschäftsjahr 2026',
    ]);
    w.stelle('2026-10-26T09:00:00Z');
    await bewerteNeu(w, 'EC-ERT-02', HOCH);
    for (const code of ['K-EC-09', 'K-EC-19']) {
      const plan = (await planText(w, code)).map((x) => x.split(':')[0]);
      // Wie in Version 1: die im Zeitraum fällige Periode unmittelbar davor, dann alle Monate.
      expect(plan, code).toEqual([
        'Dezember 2026',
        ...['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni'].map((m) => `${m} 2027`),
      ]);
    }
    w.stelle('2027-01-02T09:00:00Z');
    const k = await kontext(w);
    expect(k.durchfuehrungen.filter((d) => d.anzeige === 'UEBERFAELLIG')).toEqual([]);
    expect(k.kontrollen.find((x) => x.code === 'K-EC-19')!.betrieb).toBe('KEINE');
  }, 60_000);
});
