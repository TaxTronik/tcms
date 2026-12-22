// =============================================================================
// Rückblick auf Durchführungen gegen PostgreSQL (DB_TESTS=1, eigener Tenant): Weder
// spätere Nachweise noch eine Neuplanung ändern frühere Stichtage.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { isoDatum, katalogRisiko } from '@tcms/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { ladeDurchfuehrung } from '../bereiche/durchfuehrung/lesen';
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
import {
  bewerteNeu,
  btVon,
  durchfuehrungId,
  hbVon,
  im,
  kontext,
  lies,
  richteEin,
  type Ablauf,
} from '../bereiche/risiken-kontrollen/__tests__/ablauf';
import { vorgeschlagenesRisikoAufnehmen } from '../bereiche/risiken-kontrollen/profil';
import { wirksamkeitszeitraumFortsetzen } from '../bereiche/risiken-kontrollen/zeitraum';
import {
  erfasseFeststellung,
  legeMassnahmeAn,
  legeNachkontrolleAn,
  schalteFeststellungWeiter,
} from '../bereiche/feststellungen-ereignisse/feststellungen';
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

  it('Risiken im Einzeldetail: nur die zum Stichtag aufgenommenen, wie im Kontext', async () => {
    const SPAETES = 'EC-UST-05';
    const um = <T>(iso: string, fn: (w: Ablauf) => Promise<T>) =>
      am(iso, () => {
        w.stelle(iso);
        return fn(w);
      });
    const w = await am('2026-01-10T09:00:00Z', () =>
      richteEin({
        am: '2026-01-10',
        stichtag: '2026-01-31',
        ab: '2026-02-01',
        bis: '2026-12-31',
        ablehnen: [SPAETES],
      }),
    );
    const id = await durchfuehrungId(w, 'K-EC-06', 'Februar 2026');
    /** Risiken der Kontrolle im Detail der Durchführung und im Kontext. */
    const sicht = (stand?: string) =>
      um(SPAETER, async () => {
        const d = await im(w, btVon(w), (ctx) =>
          ladeDurchfuehrung(ctx, { mandantId: w.mandant, durchfuehrungId: id, stand }),
        );
        const k = (await kontext(w, stand)).risiken
          .filter((x) => x.kontrollIds.includes(d.kontrolle.id))
          .map((x) => ({ id: x.id, code: x.code, titel: x.titel }));
        expect(d.risiken).toEqual(k);
        return k.map((x) => x.code);
      });
    const vorher = await sicht(STAND);
    expect(vorher).not.toContain(SPAETES);
    await um('2026-10-19T09:00:00Z', () =>
      im(w, hbVon(w), (ctx) =>
        vorgeschlagenesRisikoAufnehmen(ctx, {
          mandantId: w.mandant,
          code: SPAETES,
          verantwortliche: {
            berufstraeger: { id: w.bt, name: 'Person 1' },
            hauptbearbeitung: { id: w.hb, name: 'Person 2' },
            vertretung: { id: w.dritte, name: 'Person 3' },
          },
        }),
      ),
    );
    expect(await sicht()).toEqual([...vorher, SPAETES].sort());
    expect(await sicht(STAND)).toEqual(vorher);
  }, 60_000);

  describe('nachgeplant und fortgesetzt', () => {
    const CODE = 'K-EC-19';
    let w: Ablauf;
    let nachkontrolleId: string;
    /** Fachliche und Audit-Zeit gemeinsam stellen. */
    const um = <T>(iso: string, fn: () => Promise<T>) =>
      am(iso, () => {
        w.stelle(iso);
        return fn();
      });

    beforeAll(async () => {
      w = await am('2026-01-10T09:00:00Z', () =>
        richteEin({
          am: '2026-01-10',
          stichtag: '2026-01-31',
          ab: '2026-02-01',
          bis: '2026-12-31',
        }),
      );
      // Monatlich statt jährlich: Die verstrichenen Monate sind ab dem 16.10. nachgeplant.
      await um(VORHER, async () => {
        await bewerteNeu(w, 'EC-ERT-02', { s: 'H', w: 'HAEUFIG', r: 3, gt: 'FF' });
        nachkontrolleId = await legeNachkontrolle();
      });
    }, 60_000);

    const legeNachkontrolle = async () => {
      const { id: feststellungId } = await im(w, btVon(w), (ctx) =>
        erfasseFeststellung(ctx, {
          mandantId: w.mandant,
          titel: 'Restsaldo Clearingkonto',
          sachverhalt: 'Clearingkonto mit Restsaldo seit August.',
          quelle: 'HINWEIS',
          quelleText: 'Hinweis',
          klasse: 'HINWEIS',
          schwere: 'GERING',
          auswirkung: 'NEIN',
        }),
      );
      const zu = { mandantId: w.mandant, feststellungId };
      await im(w, btVon(w), (ctx) =>
        legeMassnahmeAn(ctx, {
          ...zu,
          beschreibung: 'Konto abstimmen',
          verantwortlich: { id: w.hb, art: 'KANZLEI' },
          frist: '2026-11-30',
        }),
      );
      for (const von of ['ERFASST', 'IN_WUERDIGUNG'] as const)
        await im(w, btVon(w), (ctx) => schalteFeststellungWeiter(ctx, { ...zu, von }));
      const { id: kontrolleId } = await lies(w, (tx) =>
        tx.kontrolle.findFirstOrThrow({ where: { code: CODE } }),
      );
      const nk = await im(w, hbVon(w), (ctx) =>
        legeNachkontrolleAn(ctx, { ...zu, kontrolleId, faelligAm: '2026-11-30' }),
      );
      return nk.durchfuehrungId;
    };
    const planAm = async (stand: string) =>
      (await um(DANACH, () => kontext(w, stand))).durchfuehrungen
        .filter((d) => d.code === CODE)
        .map((d) => `${d.periodeLabel}:${isoDatum(d.faelligAm)}:${d.anzeige}`);

    it('entfernte nachgeplante Perioden behalten im Rückblick ihre Fälligkeit', async () => {
      const vorher = await planAm(STAND);
      expect(vorher).toContain('Januar 2026:2026-12-15:FAELLIG');
      const { s, w: wk, r: reichweite, gt } = katalogRisiko('EC-ERT-02')!;
      await um(SPAETER, () => bewerteNeu(w, 'EC-ERT-02', { s, w: wk, r: reichweite, gt }));
      expect((await planAm('2026-10-20')).map((x) => x.split(':')[0])).toContain(
        'Geschäftsjahr 2026',
      );
      expect(await planAm(STAND)).toEqual(vorher);
    }, 60_000);

    it('Einzeldetail und Plan nennen dieselben Durchführungen als vorhanden', async () => {
      // Wieder monatlich (andere Durchführungen derselben Perioden) und Zeitraum fortgesetzt.
      await um('2026-10-20T12:00:00Z', async () => {
        await bewerteNeu(w, 'EC-ERT-02', { s: 'H', w: 'HAEUFIG', r: 3, gt: 'FF' });
        await im(w, hbVon(w), (ctx) =>
          wirksamkeitszeitraumFortsetzen(ctx, {
            mandantId: w.mandant,
            bisher: '2026-12-31',
            wirksamBis: '2027-02-28',
          }),
        );
      });
      const heute = await lies(w, (tx) =>
        tx.durchfuehrung.findMany({
          where: { kontrolle: { code: { in: [CODE, 'K-EC-01'] } } },
          select: { id: true, periodeLabel: true },
          orderBy: { id: 'asc' },
        }),
      );
      const imPlan = new Set(
        (await um(DANACH, () => kontext(w, STAND))).durchfuehrungen.map((d) => d.id),
      );
      const detail = (id: string, stand?: string) =>
        um(DANACH, () =>
          im(w, btVon(w), (ctx) =>
            ladeDurchfuehrung(ctx, { mandantId: w.mandant, durchfuehrungId: id, stand }),
          ),
        );
      const vorhanden = [];
      for (const d of heute)
        vorhanden.push([d.periodeLabel, (await detail(d.id, STAND)).vorhandenZumStand]);
      expect(vorhanden).toEqual(heute.map((d) => [d.periodeLabel, imPlan.has(d.id)]));
      expect(new Set(vorhanden.map(([, x]) => x))).toEqual(new Set([true, false]));
      expect((await detail(heute[0]!.id)).vorhandenZumStand).toBe(true);
      // Vor der Anlage der Kontrolle gab es auch ihre ersten Durchführungen nicht.
      const erste = await durchfuehrungId(w, 'K-EC-01', 'Februar 2026');
      expect(imPlan.has(erste)).toBe(true);
      expect((await um(DANACH, () => kontext(w, '2026-01-09'))).durchfuehrungen).toEqual([]);
      expect((await detail(erste, '2026-01-09')).vorhandenZumStand).toBe(false);
      // Ebenso die vorherigen Durchführungen im Detail.
      const { letzte } = await detail(nachkontrolleId, STAND);
      expect(letzte.filter((d) => !imPlan.has(d.id))).toEqual([]);
      expect((await detail(nachkontrolleId)).letzte).toHaveLength(3);
    }, 60_000);
  });
});
