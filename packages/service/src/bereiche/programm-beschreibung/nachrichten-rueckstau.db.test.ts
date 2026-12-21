// =============================================================================
// Rückstau im Postausgang (DB_TESTS=1): Meldet die kanzleikonsole ältere
// Nachrichten weder als zugestellt noch als unzustellbar, verdecken sie neuere
// nicht. Bestätigungscodes kommen zuerst, und mit dem Cursor `nach` liest der
// Aufrufer an einer blockierten Spitze vorbei.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { NachrichtenOffenSchema, type NachrichtenOffenEingabe } from '@tcms/contract';
import { fordereFreigabeCodeAn } from './freigaben';
import {
  bestaetigeNachrichtZustellung,
  ladeOffeneNachrichten,
  legeNachrichtAn,
} from './nachrichten';
import { richteEin } from './testprogramm';
import { baueWelt, fehlerVon, im, imSystem, inWelt, kontakt, system, type Welt } from './testwelt';

const AKTIV = process.env['DB_TESTS'] === '1';

describe.skipIf(!AKTIV)('Rückstau im Postausgang (Service, PostgreSQL)', () => {
  let w: Welt;
  /** Vier ältere Hinweise ohne Rückmeldung (zwei mit demselben Zeitpunkt), Reihenfolge des Abrufs. */
  let hinweise: string[] = [];
  let code = '';

  const abruf = async (e: NachrichtenOffenEingabe = {}, welt = w) => {
    const r = await imSystem(system(welt), (ctx) => ladeOffeneNachrichten(ctx, e));
    expect(NachrichtenOffenSchema.parse(r)).toEqual(r);
    return r.nachrichten.map((n) => n.id);
  };
  const hinweis = (welt: Welt, vorMs: number) =>
    inWelt(welt, (tx) =>
      legeNachrichtAn(tx, {
        mandantId: welt.mandantA,
        empfaengerId: welt.gv,
        zweck: 'FREIGABE_ANGEFORDERT',
        daten: { freigabeId: 'ckfreigabe0000000000000y', art: 'ZIELE', titel: 'Z', version: null },
        betreff: 'Freigabe angefordert',
        text: 'Text',
        erstelltAm: new Date(basis - vorMs),
      }),
    );
  const basis = Date.now() - 3_600_000;

  beforeAll(async () => {
    w = await baueWelt();
    const programmId = await richteEin(w);
    // Nur die eigenen Nachrichten dieses Tests: die der Einrichtung zustellen.
    for (const id of await abruf({ limit: 100 }))
      await imSystem(system(w), (ctx) => bestaetigeNachrichtZustellung(ctx, { nachrichtId: id }));
    const [a, b] = [await hinweis(w, 4000), await hinweis(w, 3000)];
    const gleich = [await hinweis(w, 2000), await hinweis(w, 2000)].sort();
    hinweise = [a, b, ...gleich];
    // Der Code ist die jüngste Nachricht.
    const f = await inWelt(w, (tx) =>
      tx.freigabe.create({
        data: {
          programmId,
          art: 'RISIKOAKZEPTANZ',
          refId: randomUUID(),
          titel: 'Risikoakzeptanz EC-UST-01',
          inhalt: 'Inhalt zur Freigabe',
          angefordertVon: w.bt,
          empfaengerId: w.gv,
        },
      }),
    );
    await im(kontakt(w, w.gv, w.mandantA), (ctx) =>
      fordereFreigabeCodeAn(ctx, { mandantId: w.mandantA, freigabeId: f.id }),
    );
    code = (
      await inWelt(w, (tx) =>
        tx.nachricht.findFirstOrThrow({
          where: { zweck: 'FREIGABE_CODE' },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
      )
    ).id;
  });

  it('ein Code kommt vor älteren, nie gemeldeten Hinweisen; sonst älteste zuerst', async () => {
    expect(await abruf({ limit: 2 })).toEqual([code, hinweise[0]]);
    // Ohne Rückmeldung bleibt die Spitze gleich.
    expect(await abruf({ limit: 2 })).toEqual([code, hinweise[0]]);
    expect(await abruf()).toEqual([code, ...hinweise]);
  });

  it('`nach` liest an der Spitze vorbei: jede Nachricht genau einmal, am Ende leer', async () => {
    const gelesen: string[] = [];
    let nach: string | undefined;
    for (let seite = 0; seite < 10; seite += 1) {
      const ids = await abruf({ limit: 2, ...(nach ? { nach } : {}) });
      if (ids.length === 0) break;
      gelesen.push(...ids);
      nach = ids.at(-1);
    }
    expect(gelesen).toEqual([code, ...hinweise]);
  });

  it('eine inzwischen zugestellte Nachricht bleibt als Cursor gültig', async () => {
    await imSystem(system(w), (ctx) =>
      bestaetigeNachrichtZustellung(ctx, { nachrichtId: hinweise[0]! }),
    );
    expect(await abruf({ nach: hinweise[0]! })).toEqual(hinweise.slice(1));
  });

  it('unbekannter Cursor und Cursor eines anderen Tenants: dieselbe Antwort', async () => {
    const fremd = await baueWelt();
    const id = await hinweis(fremd, 1000);
    expect(await abruf({}, fremd)).toEqual([id]);
    const [a, b] = [
      await fehlerVon(abruf({ nach: id })),
      await fehlerVon(abruf({ nach: 'ckunbekannt0000000000000' })),
    ];
    expect([a.code, a.message]).toEqual(['NICHT_GEFUNDEN', b.message]);
    expect(b.code).toBe('NICHT_GEFUNDEN');
  });
});
