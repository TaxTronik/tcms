// Ende und Fortsetzung des Wirksamkeitszeitraums (Befund 19): Ohne weitere
// Planung trägt ein früheres „ohne Befund“ nicht unbegrenzt; die Fortsetzung
// plant lückenlos weiter, und historische Stände zeigen das damalige Ende.
import { isoDatum } from '@tcms/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { kanzlei, kontakt } from '../../programm-beschreibung/testwelt';
import { designBeurteilen } from '../kontrollen';
import { ladeKontrollen } from '../lesen';
import { vorgeschlagenesRisikoAufnehmen } from '../profil';
import { wirksamkeitszeitraumFortsetzen } from '../zeitraum';
import {
  bewerteNeu,
  btVon,
  durchfuehrungId,
  hbVon,
  im,
  kontext,
  kontrolleVon,
  lies,
  planText,
  richteEin,
  risikoVon,
  schliesseAb,
  type Ablauf,
} from './ablauf';
import { BEGRUENDUNG, fehlerVon } from './fixture';

const AKTIV = process.env['DB_TESTS'] === '1';
const MONATLICH = 'K-EC-01';
const JAEHRLICH = 'K-EC-19';

const setzeFort = (w: Ablauf, bisher: string, wirksamBis: string, akteur = hbVon(w)) =>
  im(w, akteur, (ctx) =>
    wirksamkeitszeitraumFortsetzen(ctx, { mandantId: w.mandant, bisher, wirksamBis }),
  );
const labels = async (w: Ablauf, code: string) =>
  (await planText(w, code)).map((x) => x.split(':')[0]);
const monate = (jahr: number, von: number, bis: number) =>
  Array.from({ length: bis - von + 1 }, (_, i) =>
    new Intl.DateTimeFormat('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(
      new Date(Date.UTC(jahr, von - 1 + i, 1)),
    ),
  );

describe.skipIf(!AKTIV)('Wirksamkeitszeitraum: Ende und Fortsetzung', () => {
  // Zeitraum Februar bis August 2025, Fortsetzung im März 2026 (Stichtage in der
  // Vergangenheit, weil Audit-Zeitstempel echte Zeit sind).
  let w: Ablauf;
  let risikoId: string;
  const sicht = async (stand?: string) => {
    const k = await kontext(w, stand);
    const kontrolle = k.kontrollen.find((x) => x.code === MONATLICH)!;
    return {
      bis: isoDatum(k.programm!.wirksamBis!),
      betrieb: kontrolle.betrieb,
      seit: kontrolle.turnusVerstrichenSeit && isoDatum(kontrolle.turnusVerstrichenSeit),
      netto: k.risiken.find((x) => x.id === risikoId)!.bewertung.nettoBetrieb.klasse,
      plan: k.durchfuehrungen.filter((d) => d.code === MONATLICH).map((d) => d.periodeLabel),
      luecke: k.grundelemente
        .find((g) => g.key === 'programm')!
        .luecken.filter((l) => l.includes('Turnus verstrichen')),
    };
  };

  beforeAll(async () => {
    if (!AKTIV) return;
    w = await richteEin({
      am: '2025-01-10',
      stichtag: '2025-01-31',
      ab: '2025-02-01',
      bis: '2025-08-31',
    });
    risikoId = (await risikoVon(w, 'EC-UST-01')).id;
    const k = await kontrolleVon(w, MONATLICH);
    await im(w, btVon(w), (ctx) =>
      designBeurteilen(ctx, {
        mandantId: w.mandant,
        kontrolleId: k.id,
        standId: k.staende[0]!.id,
        design: 'ANGEMESSEN',
        begruendung: BEGRUENDUNG,
      }),
    );
    w.stelle('2025-09-05T09:00:00Z');
    await schliesseAb(w, await durchfuehrungId(w, MONATLICH, 'August 2025'), 'OHNE_BEFUND');
  }, 60_000);

  it('nach dem Ende: ohne Abschlag, sobald die nächste Durchführung überfällig wäre', async () => {
    expect((await sicht()).luecke).toEqual([]);
    const { faelligNachTagen } = (await kontrolleVon(w, MONATLICH)).staende[0]!;
    const frist = new Date(Date.UTC(2025, 8, 30 + faelligNachTagen));
    w.stelle(`${isoDatum(frist)}T09:00:00Z`);
    const zuletzt = await sicht();
    expect(zuletzt).toMatchObject({ betrieb: 'OK', seit: null });
    w.stelle('2026-03-10T09:00:00Z');
    const jetzt = await sicht();
    expect(jetzt).toMatchObject({ betrieb: 'KEINE', seit: isoDatum(frist) });
    expect(jetzt.luecke).toHaveLength(1);
    expect(jetzt.netto).not.toBe(zuletzt.netto);
    // Dieselbe Angabe in der Kontrollmatrix.
    const matrix = await im(w, btVon(w), (ctx) => ladeKontrollen(ctx, { mandantId: w.mandant }));
    const zeile = matrix.kontrollen.find((x) => x.code === MONATLICH)!;
    expect([zeile.betrieb, zeile.turnusVerstrichenSeit]).toEqual(['KEINE', frist.toISOString()]);
  }, 60_000);

  it('Fortsetzung: verstrichene und künftige Perioden, damaliges Ende im Rückblick', async () => {
    w.stelle('2026-03-10T09:00:00Z');
    const vorher = await sicht();
    const alt = await planText(w, MONATLICH);
    const r = await setzeFort(w, '2025-08-31', '2026-12-31');
    expect(r).toMatchObject({
      wirksamAb: '2025-02-01',
      bisher: '2025-08-31',
      wirksamBis: '2026-12-31',
    });
    const plan = await planText(w, MONATLICH);
    expect(plan.slice(0, alt.length)).toEqual(alt);
    const neu = [...monate(2025, 9, 12), ...monate(2026, 1, 12)];
    expect(plan.slice(alt.length).map((x) => x.split(':')[0])).toEqual(neu);
    // Verstrichene Perioden: Frist ab heute, nichts ist sofort überfällig.
    expect(plan.slice(alt.length).every((x) => x.split(':')[2]! >= '2026-03-10')).toBe(true);
    expect((await labels(w, JAEHRLICH)).slice(-2)).toEqual([
      'Geschäftsjahr 2025',
      'Geschäftsjahr 2026',
    ]);
    const nachher = await sicht();
    expect(nachher).toMatchObject({ bis: '2026-12-31', betrieb: 'OK', seit: null, luecke: [] });

    // Im Rückblick vor der Fortsetzung: damaliges Ende, kein späterer Plan, dieselbe Bewertung.
    expect(await sicht('2026-03-09')).toEqual(vorher);
    expect((await sicht('2025-06-30')).bis).toBe('2025-08-31');
    // Auch nach einer weiteren Fortsetzung zählt die erste spätere.
    await setzeFort(w, '2026-12-31', '2027-06-30');
    expect((await sicht()).bis).toBe('2027-06-30');
    expect((await sicht('2026-03-09')).bis).toBe('2025-08-31');

    const audit = await lies(w, (tx) =>
      tx.auditEvent.findMany({
        where: { aktion: 'tcms.programm.zeitraum_fortgesetzt' },
        orderBy: { pos: 'asc' },
      }),
    );
    expect(audit.map((a) => a.detail)).toMatchObject([
      { bisher: '2025-08-31', neu: '2026-12-31', wirksamAb: '2025-02-01' },
      { bisher: '2026-12-31', neu: '2027-06-30' },
    ]);
  }, 60_000);

  it('vor dem Ende: der bestehende Plan bleibt, Beginn und erledigte Durchführungen auch', async () => {
    const x = await richteEin({
      am: '2026-01-10',
      stichtag: '2026-01-31',
      ab: '2026-02-01',
      bis: '2026-11-15',
    });
    x.stelle('2026-03-05T09:00:00Z');
    await schliesseAb(x, await durchfuehrungId(x, MONATLICH, 'Februar 2026'), 'OHNE_BEFUND');
    const alt = await planText(x, MONATLICH);
    await setzeFort(x, '2026-11-15', '2027-01-31');
    expect(await planText(x, MONATLICH)).toEqual([
      ...alt,
      expect.stringContaining('November 2026:GEPLANT'),
      expect.stringContaining('Dezember 2026:GEPLANT'),
      expect.stringContaining('Januar 2027:GEPLANT'),
    ]);
    expect((await labels(x, JAEHRLICH)).at(-1)).toBe('Geschäftsjahr 2026');
    // Die geltende Frequenz zählt, auch wenn sie sich nach der Fortsetzung ändert.
    await bewerteNeu(x, 'EC-ERT-02', { s: 'H', w: 'HAEUFIG', r: 3, gt: 'FF' });
    expect((await labels(x, JAEHRLICH)).at(-1)).toBe('Januar 2027');
    await setzeFort(x, '2027-01-31', '2027-03-31');
    expect((await labels(x, JAEHRLICH)).slice(-2)).toEqual(['Februar 2027', 'März 2027']);
  }, 60_000);

  it('neues Ende in der Vergangenheit: nachgeplante Perioden zählen im Zeitraum', async () => {
    const x = await richteEin({
      am: '2025-01-10',
      stichtag: '2025-01-31',
      ab: '2025-02-01',
      bis: '2025-08-31',
    });
    // Mehr als 60 Tage nach dem neuen Ende: Die Perioden werden erst ab heute fällig.
    x.stelle('2026-03-10T09:00:00Z');
    await setzeFort(x, '2025-08-31', '2025-12-31');
    x.stelle('2026-06-30T09:00:00Z');
    const k = await kontext(x);
    const nachgeplant = k.durchfuehrungen.filter((d) => isoDatum(d.faelligAm) >= '2026-03-10');
    expect(nachgeplant.filter((d) => d.code === MONATLICH).map((d) => d.periodeLabel)).toEqual(
      monate(2025, 9, 12),
    );
    // Alle Perioden liegen im Zeitraum und sind überfällig, die nachgeplanten eingeschlossen.
    expect(k.durchfuehrungen.every((d) => d.anzeige === 'UEBERFAELLIG')).toBe(true);
    expect(k.zeitraum).toMatchObject({
      relevante: k.durchfuehrungen.length,
      ueberfaellig: k.durchfuehrungen.length,
    });
  }, 60_000);

  it('nach dem Ende aufgenommen: ohne Plan, erst die Fortsetzung plant', async () => {
    const x = await richteEin({
      am: '2025-01-10',
      stichtag: '2025-01-31',
      ab: '2025-02-01',
      bis: '2025-08-31',
      ablehnen: ['EC-UST-01'],
    });
    x.stelle('2025-11-05T09:00:00Z');
    const { neueKontrollen } = await im(x, hbVon(x), (ctx) =>
      vorgeschlagenesRisikoAufnehmen(ctx, {
        mandantId: x.mandant,
        code: 'EC-UST-01',
        verantwortliche: {
          berufstraeger: { id: x.bt, name: 'Berufsträgerin' },
          hauptbearbeitung: { id: x.hb, name: 'Hauptbearbeitung' },
          vertretung: null,
        },
      }),
    );
    const stand = async () =>
      (await kontext(x)).kontrollen
        .filter((k) => neueKontrollen.includes(k.code) && k.frequenz.turnus !== 'KEIN')
        .map((k) => ({ code: k.code, betrieb: k.betrieb, geplant: !!k.naechste }));
    const vorher = await stand();
    expect(vorher.length).toBeGreaterThan(0);
    expect(vorher.every((k) => k.betrieb === 'KEINE' && !k.geplant)).toBe(true);
    await setzeFort(x, '2025-08-31', '2026-12-31');
    expect((await stand()).every((k) => k.geplant)).toBe(true);
  }, 60_000);

  it('nur vom gesehenen Ende aus, begrenzt und mit Bearbeitungsrecht', async () => {
    const ende = isoDatum((await kontext(w)).programm!.wirksamBis!);
    const code = async (p: Promise<unknown>) => (await fehlerVon(p)).code;
    expect(await code(setzeFort(w, '2025-08-31', '2028-06-30'))).toBe('KONFLIKT');
    expect(await code(setzeFort(w, ende, ende))).toBe('UNGUELTIG');
    expect(await code(setzeFort(w, ende, '2031-01-01'))).toBe('UNGUELTIG');
    expect(await code(setzeFort(w, ende, '2027-02-30'))).toBe('UNGUELTIG');
    const ohneRecht = kanzlei(w, w.dritte, w.mandant, {});
    expect(await code(setzeFort(w, ende, '2027-12-31', ohneRecht))).toBe('NICHT_BERECHTIGT');
    const gv = kontakt(w, w.gv, w.mandant);
    expect(await code(setzeFort(w, ende, '2027-12-31', gv))).toBe('NICHT_GEFUNDEN');
    const fremd = kanzlei(w, w.hb, w.mandantB, { hb: true });
    expect(await code(setzeFort(w, ende, '2027-12-31', fremd))).toBe('NICHT_GEFUNDEN');
    expect(isoDatum((await kontext(w)).programm!.wirksamBis!)).toBe(ende);
    // Gleichzeitig: genau eine Fortsetzung wirkt.
    const zwei = await Promise.allSettled([
      setzeFort(w, ende, '2027-12-31'),
      setzeFort(w, ende, '2028-03-31'),
    ]);
    expect(zwei.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  }, 60_000);
});
