// =============================================================================
// Anträge auf Verwerfen eines Ereignisses im Arbeitskorb (DB_TESTS=1): Der Korb
// zeigt genau die Anträge, die die Person jetzt bestätigen könnte – dieselbe Regel
// wie `bestaetigeEreignisVerwerfen` (`hindernisEreignis`).
// =============================================================================

import { beforeAll, describe, expect, it } from 'vitest';
import { ArbeitskorbAntwortSchema, type Akteur, type MandantenListe } from '@tcms/contract';
import {
  beantrageEreignisVerwerfen,
  bestaetigeEreignisVerwerfen,
  erfasseEreignis,
  lehneEreignisVerwerfenAb,
} from '../feststellungen-ereignisse/ereignisse';
import { ladeEreignis } from '../feststellungen-ereignisse/ereignisse-lesen';
import {
  akteure,
  baueWelt,
  im,
  inTenant,
  kanzlei,
  type Welt,
} from '../feststellungen-ereignisse/testwelt';
import { ladeArbeitskorb } from './arbeitskorb';

const AKTIV = process.env['DB_TESTS'] === '1';
const BEGRUENDUNG = 'Das Lager wurde nie eröffnet, die Meldung beruhte auf einem Irrtum.';

describe.skipIf(!AKTIV)('Ereignis verwerfen im Arbeitskorb (Service, PostgreSQL)', () => {
  let w: Welt;
  let A: ReturnType<typeof akteure>;

  beforeAll(async () => {
    w = await baueWelt();
    A = akteure(w);
  });

  /** Ereignis mit offenem Antrag auf Verwerfen durch `von`. */
  async function mitAntrag(von: Akteur, titel = 'Neues Lager in Tschechien') {
    const e = await im(von, (ctx) =>
      erfasseEreignis(ctx, {
        mandantId: w.mandant,
        typ: 'T-02',
        titel,
        beschreibung: 'Seit September Lager bei einem Fulfillment-Dienstleister in Prag.',
        quelle: 'MANUELL',
        datum: '2026-10-01',
      }),
    );
    await im(von, (ctx) =>
      beantrageEreignisVerwerfen(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        begruendung: BEGRUENDUNG,
      }),
    );
    return e;
  }

  /** Arbeitskorb der Person; Zuständigkeit für den Mandanten wie im Akteur. */
  async function korb(a: Akteur, bezug: { bt?: boolean; hb?: boolean }) {
    if (a.art !== 'KANZLEI') throw new Error('nur Kanzleipersonen');
    const liste: MandantenListe = {
      mandantIds: [w.mandant, w.fremd],
      bt: bezug.bt ? [w.mandant] : [],
      hb: bezug.hb ? [w.mandant] : [],
    };
    const k = await im({ ...a, mandant: null }, (ctx) => ladeArbeitskorb(ctx, liste));
    expect(ArbeitskorbAntwortSchema.parse(k)).toEqual(k);
    return k.vierAugen.filter((v) => v.art === 'EREIGNIS_VERWERFEN');
  }

  it('zeigt den Antrag der zweiten Person, nie der antragstellenden', async () => {
    const e = await mitAntrag(A.hb);
    const eintrag = {
      mandant: { id: w.mandant, name: expect.any(String) },
      art: 'EREIGNIS_VERWERFEN',
      key: e.id,
      objektId: e.id,
      titel: `${e.nummer} · Neues Lager in Tschechien`,
      detail: 'Ereignis verwerfen',
      begruendung: BEGRUENDUNG,
      beantragtVon: [w.p.hb],
      beantragtAm: null,
    };
    expect(await korb(A.zbt, { bt: true })).toEqual([eintrag]);
    expect(await korb(A.hb, { hb: true })).toEqual([]);
    // Ohne Zuständigkeit keine Aufgabe, auch nicht für die Kanzleileitung.
    expect(await korb(A.admin, {})).toEqual([]);
    expect(await korb(A.leser, {})).toEqual([]);

    // Nach Ablehnung und nach Bestätigung ist nichts mehr zu entscheiden.
    await im(A.zbt, (ctx) =>
      lehneEreignisVerwerfenAb(ctx, { mandantId: w.mandant, ereignisId: e.id }),
    );
    expect(await korb(A.zbt, { bt: true })).toEqual([]);
    await im(A.hb, (ctx) =>
      beantrageEreignisVerwerfen(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        begruendung: BEGRUENDUNG,
      }),
    );
    expect(await korb(A.zbt, { bt: true })).toEqual([eintrag]);
    await im(A.zbt, async (ctx) => {
      const d = await ladeEreignis(ctx, { mandantId: w.mandant, ereignisId: e.id });
      await bestaetigeEreignisVerwerfen(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        antragId: d.verwerfenAntrag!.antragId,
      });
    });
    expect(await korb(A.zbt, { bt: true })).toEqual([]);
  });

  it('nur entscheidbare Anträge: nicht mit umgesetzter Folge oder ohne Antragsteller:in', async () => {
    const mitFolge = await mitAntrag(A.hb, 'Mit umgesetzter Folge');
    const ohnePerson = await mitAntrag(A.hb, 'Altbestand ohne Antragsteller:in');
    const offen = await mitAntrag(A.hb, 'Entscheidbar');
    await inTenant(w, async (tx) => {
      const folge = await tx.ereignisFolge.findFirstOrThrow({
        where: { ereignisId: mitFolge.id },
        orderBy: { id: 'asc' },
      });
      await tx.ereignisFolge.update({
        where: { id: folge.id },
        data: { art: 'KONTROLLE_AUSSERPLANMAESSIG', status: 'ANGELEGT', objektId: w.durchfuehrung },
      });
      await tx.ereignis.update({
        where: { id: ohnePerson.id },
        data: { verwerfenBeantragtVon: null },
      });
    });
    expect((await korb(A.zbt, { bt: true })).map((v) => v.objektId)).toEqual([offen.id]);
    // Gegenprobe mit der Operation: Genau die übrigen Anträge weist sie ab.
    for (const e of [mitFolge, ohnePerson, offen]) {
      const d = await im(A.zbt, (ctx) =>
        ladeEreignis(ctx, { mandantId: w.mandant, ereignisId: e.id }),
      );
      expect(d.rechte.verwerfen.bestaetigen.erlaubt, d.titel).toBe(e === offen);
    }
  });

  it('mehrere Anträge nach Nummer, je Person mit eigenem Bezug', async () => {
    const eigene = await mitAntrag(A.zbt, 'Antrag der Berufsträgerin');
    const zweite = kanzlei(w.tenant, w.p.leser, null, { bt: true });
    const alle = await korb(zweite, { bt: true });
    const nummern = alle.map((v) => v.titel.split(' · ')[0]!);
    expect(nummern).toEqual([...nummern].sort());
    expect(alle.map((v) => v.objektId)).toContain(eigene.id);
    expect((await korb(A.zbt, { bt: true })).map((v) => v.objektId)).not.toContain(eigene.id);
  });
});
