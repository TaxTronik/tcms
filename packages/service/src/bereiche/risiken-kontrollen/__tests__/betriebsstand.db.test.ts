// Betriebsstand über echte Operationen (Befund 2): Zusatz- und Nachkontrollen
// verdecken keine überfällige oder beanstandete planmäßige Durchführung.
import { beforeAll, describe, expect, it } from 'vitest';
import * as F from '../../feststellungen-ereignisse/feststellungen';
import { designBeurteilen } from '../kontrollen';
import {
  btVon,
  durchfuehrungId,
  hbVon,
  im,
  kontext,
  kontrolleVon,
  richteEin,
  risikoVon,
  schliesseAb,
  type Ablauf,
} from './ablauf';
import { BEGRUENDUNG } from './fixture';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Betriebsstand mit Nachkontrolle', () => {
  const CODE = 'K-EC-01';
  let w: Ablauf;
  let kontrolleId: string;
  let risikoId: string;

  beforeAll(async () => {
    if (process.env['DB_TESTS'] !== '1') return;
    w = await richteEin({
      am: '2026-01-10',
      stichtag: '2026-01-31',
      ab: '2026-02-01',
      bis: '2026-12-31',
    });
    const k = await kontrolleVon(w, CODE);
    kontrolleId = k.id;
    risikoId = (await risikoVon(w, 'EC-UST-01')).id;
    await im(w, btVon(w), (ctx) =>
      designBeurteilen(ctx, {
        mandantId: w.mandant,
        kontrolleId,
        standId: k.staende[0]!.id,
        design: 'ANGEMESSEN',
        begruendung: BEGRUENDUNG,
      }),
    );
  }, 60_000);

  const sicht = async (stand?: string) => {
    const k = await kontext(w, stand);
    const r = k.risiken.find((x) => x.id === risikoId)!;
    return {
      betrieb: k.kontrollen.find((x) => x.id === kontrolleId)!.betrieb,
      netto: r.bewertung.nettoBetrieb.klasse,
      brutto: r.bewertung.brutto.klasse,
    };
  };
  const monat = async (label: string, am: string, ergebnis: 'OHNE_BEFUND' | 'MIT_BEFUND') => {
    w.stelle(am);
    return schliesseAb(w, await durchfuehrungId(w, CODE, label), ergebnis, [risikoId]);
  };

  it('die Nachkontrolle hebt nur ihren Befund auf; Verzug und neuer Befund zählen wieder', async () => {
    for (const [label, am] of [
      ['Januar 2026', '2026-02-03T09:00:00Z'],
      ['Februar 2026', '2026-03-03T09:00:00Z'],
      ['März 2026', '2026-04-02T09:00:00Z'],
    ] as const)
      await monat(label, am, 'OHNE_BEFUND');
    const ohneBefund = await sicht();
    expect(ohneBefund).toMatchObject({ betrieb: 'OK', brutto: 'KRITISCH' });
    expect(ohneBefund.netto).not.toBe('KRITISCH');

    const april = await monat('April 2026', '2026-05-05T09:00:00Z', 'MIT_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });

    const feststellungId = april.feststellung!.id;
    const ziel = { mandantId: w.mandant, feststellungId };
    const m = await im(w, btVon(w), (ctx) =>
      F.legeMassnahmeAn(ctx, {
        ...ziel,
        beschreibung: 'Regelwerk im Shop korrigieren',
        verantwortlich: { art: 'KANZLEI', id: w.hb },
        frist: '2026-05-12',
      }),
    );
    for (const von of ['ERFASST', 'IN_WUERDIGUNG'] as const)
      await im(w, btVon(w), (ctx) => F.schalteFeststellungWeiter(ctx, { ...ziel, von }));
    w.stelle('2026-05-11T09:00:00Z');
    await im(w, hbVon(w), (ctx) =>
      F.erledigeMassnahme(ctx, {
        mandantId: w.mandant,
        massnahmeId: m.id,
        nachweis: 'Korrektur dokumentiert und getestet.',
      }),
    );
    w.stelle('2026-05-18T09:00:00Z');
    const nk = await im(w, hbVon(w), (ctx) =>
      F.legeNachkontrolleAn(ctx, { ...ziel, kontrolleId, faelligAm: '2026-05-29' }),
    );
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
    await schliesseAb(w, nk.durchfuehrungId, 'OHNE_BEFUND');
    expect(await sicht()).toEqual(ohneBefund);

    // Mai überfällig: Die Nachkontrolle vom 18.05. gehört zum April.
    w.stelle('2026-06-25T09:00:00Z');
    expect(await sicht()).toMatchObject({ betrieb: 'UEBERFAELLIG', netto: 'KRITISCH' });
    // Mai mit neuem Befund: ebenso.
    await monat('Mai 2026', '2026-06-26T09:00:00Z', 'MIT_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
    // Im Rückblick gilt der damalige Stand.
    expect(await sicht('2026-05-10')).toMatchObject({ betrieb: 'MIT_BEFUND' });
    expect(await sicht('2026-05-20')).toMatchObject({ betrieb: 'OK' });
  }, 60_000);
});
