// =============================================================================
// Rückblick auf Ereignisse und Folgen gegen PostgreSQL (DB_TESTS=1, eigener
// Tenant): Abschluss durch Neubewertung und Verwerfen wirken nicht zurück.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  beantrageEreignisVerwerfen,
  bestaetigeEreignisVerwerfen,
  erfasseEreignis,
  erledigeFolge,
  legeFolgenAn,
  nehmeEreignisInPruefung,
  schliesseEreignisAb,
  verwerfeFolge,
} from '../bereiche/feststellungen-ereignisse/ereignisse';
import {
  BEGRUENDUNG,
  legeProgrammAn,
  type Programm,
} from '../bereiche/risiken-kontrollen/__tests__/fixture';
import { risikoBewertungBestaetigen } from '../bereiche/risiken-kontrollen/risiken';
import { am, dienst, rueckblick, SPAETER, unterschiede, VORHER } from './rueckblick-testhilfe';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Rückblick: Ereignisse', () => {
  let p: Programm;
  let r: ReturnType<typeof rueckblick>;
  beforeAll(async () => {
    p = await legeProgrammAn(randomUUID());
    r = rueckblick(p);
  });

  const erfasse = async (titel: string, typ: 'T-05' | 'T-13' = 'T-05') => {
    const { id } = await dienst(r.hb, (ctx) =>
      erfasseEreignis(ctx, {
        mandantId: p.mandantId,
        typ,
        quelle: 'MANUELL',
        titel,
        beschreibung: 'Ereignis für den Rückblick.',
        datum: '2026-10-15',
      }),
    );
    const e = await r.db((tx) =>
      tx.ereignis.findUniqueOrThrow({
        where: { id },
        include: { folgen: { orderBy: { id: 'asc' } } },
      }),
    );
    const neubewertung = e.folgen.find((f) => f.art === 'RISIKO_NEU_BEWERTEN')!;
    return { id, folgen: e.folgen, neubewertung };
  };
  type Erfasst = Awaited<ReturnType<typeof erfasse>>;
  const lege = (e: Erfasst, folgeId: string) =>
    dienst(r.hb, (ctx) =>
      legeFolgenAn(ctx, { mandantId: p.mandantId, ereignisId: e.id, folgen: [{ folgeId }] }),
    );
  const verwerfe = (e: Erfasst, folgeId: string) =>
    dienst(r.hb, (ctx) =>
      verwerfeFolge(ctx, {
        mandantId: p.mandantId,
        ereignisId: e.id,
        folgeId,
        begruendung: BEGRUENDUNG,
      }),
    );
  /** Nur die Neubewertung bleibt offen (angelegt), alle anderen Folgen sind verworfen. */
  const triagiere = async (e: Erfasst) => {
    await lege(e, e.neubewertung.id);
    for (const f of e.folgen) if (f.id !== e.neubewertung.id) await verwerfe(e, f.id);
  };
  const beantrage = (e: Erfasst) =>
    dienst(r.hb, (ctx) =>
      beantrageEreignisVerwerfen(ctx, {
        mandantId: p.mandantId,
        ereignisId: e.id,
        begruendung: BEGRUENDUNG,
      }),
    );
  const bestaetige = async (e: Erfasst) => {
    const { verwerfenAntragId } = await r.db((tx) =>
      tx.ereignis.findUniqueOrThrow({ where: { id: e.id } }),
    );
    await dienst(r.bt, (ctx) =>
      bestaetigeEreignisVerwerfen(ctx, {
        mandantId: p.mandantId,
        ereignisId: e.id,
        antragId: verwerfenAntragId!,
      }),
    );
  };
  const bestaetigeBewertung = async (e: Erfasst) => {
    const risikoId = p.risiken.get(e.neubewertung.ziel!)!;
    const { id: standId } = await r.offenerRisikostand(risikoId);
    await dienst(r.hb, (ctx) =>
      risikoBewertungBestaetigen(ctx, {
        mandantId: p.mandantId,
        risikoId,
        standId,
        begruendung: BEGRUENDUNG,
      }),
    );
  };
  /** Das Kennzeichen „neu bewerten“ des Risikos ist ausdrücklich der heutige Wert. */
  const aenderungen = (a: unknown, b: unknown) =>
    unterschiede(a, b).filter((x) => !x.includes('.neuBewerten:'));

  it('durch Neubewertung erledigt: am Stichtag offen, mit Folge und Verwerfen-Antrag', async () => {
    const e = await am(VORHER, async () => {
      const x = await erfasse('Schließt durch Neubewertung');
      await triagiere(x);
      return x;
    });
    const risikoId = p.risiken.get(e.neubewertung.ziel!)!;
    const vorher = await r.lies();
    const [sicht] = vorher.kontext.ereignisse;
    expect(sicht).toMatchObject({ id: e.id, status: 'IN_TRIAGE' });
    expect(sicht!.folgen.find((f) => f.id === e.neubewertung.id)).toMatchObject({
      status: 'ANGELEGT',
      objektId: risikoId,
    });
    expect(vorher.kontext.risiken.find((x) => x.id === risikoId)!.offeneEreignisse).toBe(1);

    await am(SPAETER, () => bestaetigeBewertung(e));
    const danach = await r.lies('2026-10-20');
    expect(danach.kontext.ereignisse[0]!.status).toBe('ERLEDIGT');
    expect(aenderungen(vorher, await r.lies())).toEqual([]);
  });

  it('später angelegt: am Stichtag vorgeschlagen, ohne Zuständigkeit und Frist', async () => {
    const e = await am(VORHER, () => erfasse('Folge wird später zugewiesen'));
    const folgeId = e.neubewertung.id;
    const vorher = await r.lies();
    const sicht = (x: typeof vorher) =>
      x.kontext.ereignisse.find((y) => y.id === e.id)!.folgen.find((f) => f.id === folgeId);
    const zustaendig = p.personen.hb;
    await am(SPAETER, () =>
      dienst(r.hb, (ctx) =>
        legeFolgenAn(ctx, {
          mandantId: p.mandantId,
          ereignisId: e.id,
          folgen: [
            { folgeId, zustaendig: { id: zustaendig, art: 'KANZLEI' }, frist: '2026-11-30' },
          ],
        }),
      ),
    );
    expect(sicht(await r.lies('2026-10-20'))).toMatchObject({ status: 'ANGELEGT', zustaendig });
    expect(aenderungen(vorher, await r.lies())).toEqual([]);
  });

  it('abgeschlossen mit offenem Verwerfen-Antrag: der Antrag bleibt am Stichtag sichtbar', async () => {
    const e = await am(VORHER, async () => {
      // Einzige Folge: ein Hinweis (ohne Wirkung, das Verwerfen bleibt möglich).
      const x = await erfasse('Wird abgeschlossen', 'T-13');
      await lege(x, x.folgen[0]!.id);
      await beantrage(x);
      return x;
    });
    const vorher = await r.lies();
    expect(vorher.ereignisse.ereignisse.find((x) => x.id === e.id)).toMatchObject({
      status: 'IN_TRIAGE',
      verwerfenBeantragt: true,
    });
    await am(SPAETER, async () => {
      await dienst(r.hb, (ctx) =>
        erledigeFolge(ctx, {
          mandantId: p.mandantId,
          ereignisId: e.id,
          folgeId: e.folgen[0]!.id,
        }),
      );
      await dienst(r.hb, (ctx) =>
        schliesseEreignisAb(ctx, { mandantId: p.mandantId, ereignisId: e.id }),
      );
    });
    // Die Kennung des Antrags gibt es nur im aktuellen Stand (Bestätigen).
    const ohneKennung = (x: Awaited<ReturnType<typeof r.lies>>) =>
      JSON.parse(JSON.stringify(x), (k, v) => (k === 'antragId' ? '' : v)) as unknown;
    expect(aenderungen(ohneKennung(vorher), ohneKennung(await r.lies()))).toEqual([]);
  });

  it('verworfen: Folgen behalten am Stichtag ihren Status', async () => {
    const [offen, gemischt] = await am(VORHER, async () => {
      const a = await erfasse('Wird verworfen');
      await dienst(r.hb, (ctx) =>
        nehmeEreignisInPruefung(ctx, { mandantId: p.mandantId, ereignisId: a.id }),
      );
      const b = await erfasse('Eine Folge schon früher verworfen');
      await verwerfe(b, b.folgen[0]!.id);
      return [a, b] as const;
    });
    const vorher = await r.lies();
    const folgen = (l: Awaited<ReturnType<typeof r.lies>>, id: string) =>
      l.ereignisse.ereignisse.find((x) => x.id === id)!.folgen.map((f) => f.status);
    expect(new Set(folgen(vorher, offen.id))).toEqual(new Set(['VORGESCHLAGEN']));
    expect(folgen(vorher, gemischt.id)).toContain('VERWORFEN');
    expect(folgen(vorher, gemischt.id)).toContain('VORGESCHLAGEN');
    await am(SPAETER, async () => {
      for (const e of [offen, gemischt]) {
        await beantrage(e);
        await bestaetige(e);
      }
    });
    expect(aenderungen(vorher, await r.lies())).toEqual([]);
    const danach = await r.lies('2026-10-20');
    expect(new Set(folgen(danach, offen.id))).toEqual(new Set(['VERWORFEN']));
  });
});
