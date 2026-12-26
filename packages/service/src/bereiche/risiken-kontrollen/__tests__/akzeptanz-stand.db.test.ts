// Eine Risikoakzeptanz gilt für den Risikostand, den die gesetzliche Vertretung
// akzeptiert hat, nicht für einen Zeitpunkt (Befund 14).
import { afterAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@tcms/db';
import { dbAbgewiesen, regel } from '@tcms/db/testhilfe';
import { bisWartend } from '../../../__tests__/sperr-hilfen';
import { erteileFreigabe, fordereFreigabeCodeAn } from '../../programm-beschreibung/freigaben';
import { kontakt, zweiteVerbindung } from '../../programm-beschreibung/testwelt';
import { ladeRisiko } from '../lesen';
import { risikoakzeptanzAnfordern, risikoBewertungBestaetigen } from '../risiken';
import {
  bewerteNeu,
  btVon,
  halte,
  hbVon,
  im,
  kontext,
  lies,
  richteEin,
  risikoVon,
  type Ablauf,
} from './ablauf';
import { BEGRUENDUNG, fehlerVon } from './fixture';

const AKTIV = process.env['DB_TESTS'] === '1';

describe.skipIf(!AKTIV)('Risikoakzeptanz und ihr Risikostand', () => {
  const verbindungen = AKTIV ? Array.from({ length: 3 }, () => zweiteVerbindung()) : [];
  afterAll(async () => {
    for (const c of verbindungen) await c.$disconnect();
  });

  /** Programm und das erste Risiko über dem Risikoappetit. */
  async function lage() {
    const w = await richteEin({
      am: '2026-01-10',
      stichtag: '2026-01-31',
      ab: '2026-02-01',
      bis: '2026-12-31',
    });
    const r = (await kontext(w)).risiken.find((x) => x.ueberAppetit && x.w !== 'HAEUFIG')!;
    const fordereAn = (client?: PrismaClient) =>
      im(
        w,
        hbVon(w),
        (ctx) =>
          risikoakzeptanzAnfordern(ctx, {
            mandantId: w.mandant,
            risikoId: r.id,
            empfaengerId: w.gv,
            begruendung: BEGRUENDUNG,
          }),
        client,
      );
    const hoeher = () => bewerteNeu(w, r.code, { s: 'H', w: 'HAEUFIG', r: 3, gt: r.gt });
    return { w, r, fordereAn, hoeher };
  }

  /** Fordert die Akzeptanz samt Code an. */
  async function angefordert() {
    const { w, r, fordereAn, hoeher } = await lage();
    const { freigabeId } = await fordereAn();
    const ziel = { mandantId: w.mandant, freigabeId };
    const erteile = async (client?: PrismaClient) => {
      const n = await lies(w, (tx) =>
        tx.nachricht.findFirstOrThrow({
          where: { code: { not: null } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
      );
      return im(
        w,
        kontakt(w, w.gv, w.mandant),
        (ctx) => erteileFreigabe(ctx, { ...ziel, code: n.code! }),
        client,
      );
    };
    await im(w, kontakt(w, w.gv, w.mandant), (ctx) => fordereFreigabeCodeAn(ctx, ziel));
    const akzeptanz = async () => {
      const d = await im(w, btVon(w), (ctx) =>
        ladeRisiko(ctx, { mandantId: w.mandant, risikoId: r.id }),
      );
      const a = d.risiko.akzeptanzen.find((x) => x.id === freigabeId)!;
      return [a.status, a.ueberholt];
    };
    const bestaetige = async () => {
      const { staende } = await risikoVon(w, r.code);
      return im(w, hbVon(w), (ctx) =>
        risikoBewertungBestaetigen(ctx, {
          mandantId: w.mandant,
          risikoId: r.id,
          standId: staende[0]!.id,
          begruendung: BEGRUENDUNG,
        }),
      );
    };
    return { w, r, freigabeId, erteile, akzeptanz, hoeher, bestaetige };
  }
  const mandantHalten = (w: Ablauf) =>
    halte(
      w,
      verbindungen[1]!,
      (tx) => tx.$queryRaw`SELECT id FROM "Mandant" WHERE id = ${w.mandant}::uuid FOR UPDATE`,
    );

  it('eine Neubewertung, die auf die Erteilung wartet, macht die Akzeptanz überholt', async () => {
    const x = await angefordert();
    // Die Rollenpflege hält die Mandantenzeile: Die Erteilung sperrt die Freigabe und wartet.
    const los = await mandantHalten(x.w);
    const erteilt = x.erteile(verbindungen[0]);
    let neubewertet: Promise<unknown> = Promise.resolve();
    try {
      await bisWartend(x.w.tenantId, 'FOR KEY SHARE');
      neubewertet = x.hoeher();
      await bisWartend(x.w.tenantId, '"Freigabe"');
    } finally {
      await los();
    }
    await Promise.all([erteilt, neubewertet]);
    expect(await x.akzeptanz()).toEqual(['FREIGEGEBEN', true]);
  }, 60_000);

  it('entsteht die Anforderung, während eine Neubewertung wartet, endet diese sofort', async () => {
    const { w, r, fordereAn, hoeher } = await lage();
    // Die Anforderung hält das Risiko und wartet an der Mandantenzeile, die Neubewertung
    // wartet am Risiko – sie hat die noch nicht festgeschriebene Anforderung nicht gesperrt.
    const losMandant = await mandantHalten(w);
    const losKontrolle = await halte(
      w,
      verbindungen[2]!,
      (tx) =>
        tx.$queryRaw`SELECT id FROM "Kontrolle" WHERE id = ${r.kontrollIds[0]!} FOR NO KEY UPDATE`,
    );
    try {
      const anforderung = fordereAn(verbindungen[0]);
      let erste: ReturnType<typeof fehlerVon>;
      try {
        await bisWartend(w.tenantId, 'FOR KEY SHARE');
        erste = fehlerVon(hoeher());
        await bisWartend(w.tenantId, 'FROM "Risiko"');
      } finally {
        await losMandant();
      }
      const { freigabeId } = await anforderung;
      // Die Kontrolle ist noch gehalten: Mit Risikosperre an ihr zu warten und danach die
      // Freigabe zu ändern, verklemmte sich mit der nächsten Neubewertung (Freigabe → Risiko).
      expect(await erste).toMatchObject({
        code: 'KONFLIKT',
        message:
          'Für dieses Risiko wurde gerade eine Risikoakzeptanz angefordert. Bitte neu laden.',
      });
      const zweite = hoeher();
      await bisWartend(w.tenantId, 'FROM "Kontrolle"');
      await losKontrolle();
      await zweite;
      const f = await lies(w, (tx) => tx.freigabe.findUniqueOrThrow({ where: { id: freigabeId } }));
      expect(f.status).toBe('ABGELEHNT');
      expect((await risikoVon(w, r.code)).staende[0]!.version).toBe(2);
    } finally {
      await losKontrolle();
    }
  }, 60_000);

  it('der akzeptierte Stand entscheidet, nicht der Zeitvergleich', async () => {
    const x = await angefordert();
    x.w.stelle('2026-01-12T09:00:00Z');
    await x.erteile();
    expect(await x.akzeptanz()).toEqual(['FREIGEGEBEN', false]);
    // Die Uhr springt zurück (Demo-Uhr, zwei Instanzen): Der neue Stand beginnt vor der Erteilung.
    x.w.stelle('2026-01-11T09:00:00Z');
    await x.hoeher();
    x.w.stelle('2026-01-13T09:00:00Z');
    expect(await x.akzeptanz()).toEqual(['FREIGEGEBEN', true]);
  }, 60_000);

  it('eine unveränderte Bestätigung hängt die offene Anforderung an den neuen Stand', async () => {
    const x = await angefordert();
    await x.bestaetige();
    expect(await x.akzeptanz()).toEqual(['OFFEN', false]);
    await x.erteile();
    expect(await x.akzeptanz()).toEqual(['FREIGEGEBEN', false]);
    // Zum Stichtag der Erteilung galt der akzeptierte Stand; jede spätere Bewertung löst ab.
    x.w.stelle('2026-01-12T09:00:00Z');
    await x.bestaetige();
    expect(await x.akzeptanz()).toEqual(['FREIGEGEBEN', true]);
    const damals = await im(x.w, btVon(x.w), (ctx) =>
      ladeRisiko(ctx, { mandantId: x.w.mandant, risikoId: x.r.id, stand: '2026-01-11' }),
    );
    expect(damals.risiko.akzeptanzen).toMatchObject([{ status: 'FREIGEGEBEN', ueberholt: false }]);
  }, 60_000);

  it('Altbestand ohne Risikostand folgt der Zeitregel; nur Risikoakzeptanzen tragen einen', async () => {
    const x = await angefordert();
    await x.erteile();
    await lies(x.w, (tx) =>
      tx.freigabe.update({ where: { id: x.freigabeId }, data: { risikoStandId: null } }),
    );
    expect(await x.akzeptanz()).toEqual(['FREIGEGEBEN', false]);
    x.w.stelle('2026-01-12T09:00:00Z');
    await x.hoeher();
    expect(await x.akzeptanz()).toEqual(['FREIGEGEBEN', true]);
    await dbAbgewiesen(
      lies(x.w, (tx) =>
        tx.freigabe.update({
          where: { id: x.freigabeId },
          data: { art: 'KENNTNISNAHME', risikoStandId: 'stand' },
        }),
      ),
      regel.check('Freigabe', 'Freigabe_risikoStandId_check'),
    );
  }, 60_000);
});
