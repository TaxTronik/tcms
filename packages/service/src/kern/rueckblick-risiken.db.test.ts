// =============================================================================
// Rückblick auf Risiken gegen PostgreSQL (DB_TESTS=1, eigener Tenant): Der Stand
// zu einem Stichtag bleibt nach späteren Fachoperationen gleich.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { schreibeAudit } from '@tcms/db';
import { brutto } from '@tcms/domain';
import {
  BEGRUENDUNG,
  legeProgrammAn,
  type Programm,
} from '../bereiche/risiken-kontrollen/__tests__/fixture';
import { adressiereFreigabeNeu } from '../bereiche/programm-beschreibung/freigaben';
import { vorgeschlagenesRisikoAufnehmen } from '../bereiche/risiken-kontrollen/profil';
import {
  risikenFreigeben,
  risikenZurFreigabe,
  risikoakzeptanzAnfordern,
  risikoNeuBewerten,
  risikoZurueckweisen,
  uebersteuerungAufheben,
  uebersteuerungBeantragen,
  uebersteuerungEntscheiden,
} from '../bereiche/risiken-kontrollen/risiken';
import { am, dienst, rueckblick, SPAETER, unterschiede, VORHER } from './rueckblick-testhilfe';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Rückblick: Risiken', () => {
  let p: Programm;
  let r: ReturnType<typeof rueckblick>;
  /** Risikozeile des abgelehnten Vorschlags; die Aufnahme nennt einen anderen Grund. */
  let abgelehnt: string;
  const GRUND = 'Grund zum Zeitpunkt der Ablehnung';
  beforeAll(async () => {
    p = await legeProgrammAn(randomUUID());
    r = rueckblick(p);
    // Über den einzigen offenen Vorschlag ist entschieden, damit Phase 2 erfüllt ist.
    abgelehnt = await am(VORHER, () =>
      r.db(async (tx) => {
        const x = await tx.risiko.create({
          data: {
            programmId: p.programmId,
            code: p.offenerVorschlag,
            entscheidung: 'ABGELEHNT',
            vorschlagsgrund: GRUND,
            ablehnungsgrund: BEGRUENDUNG,
            aktivAb: new Date(),
            createdAt: new Date(),
          },
        });
        await schreibeAudit(tx, {
          actorId: p.personen.hb,
          actorName: 'Person',
          aktion: 'tcms.risiko.abgelehnt',
          objektTyp: 'Risiko',
          objektId: x.id,
          programmId: p.programmId,
          detail: { code: p.offenerVorschlag, vorschlagsgrund: GRUND, begruendung: BEGRUENDUNG },
        });
        return x.id;
      }),
    );
  });

  /** Andere Werte bei gleicher Bruttoklasse: Häufigkeit und Plan der Kontrollen bleiben. */
  const neuBewerten = async (risikoId: string) => {
    const s = await r.offenerRisikostand(risikoId);
    const klasse = (n: 1 | 2 | 3, w = s.w) => brutto(s.s, w, n).klasse;
    const bisher = klasse(s.r as 1 | 2 | 3);
    const neu = (['SELTEN', 'MOEGLICH', 'WAHRSCHEINLICH', 'HAEUFIG'] as const)
      .flatMap((w) => ([1, 2, 3] as const).map((n) => ({ w, r: n })))
      .find((x) => (x.w !== s.w || x.r !== s.r) && klasse(x.r, x.w) === bisher)!;
    await dienst(r.hb, (ctx) =>
      risikoNeuBewerten(ctx, {
        mandantId: p.mandantId,
        risikoId,
        standId: s.id,
        s: s.s,
        ...neu,
        gt: s.gt,
        begruendung: BEGRUENDUNG,
      }),
    );
  };
  const einreichen = (risikoId: string) =>
    dienst(r.hb, (ctx) =>
      risikenZurFreigabe(ctx, { mandantId: p.mandantId, risikoIds: [risikoId] }),
    );
  const freigeben = async (risikoId: string) => {
    const { id: standId } = await r.offenerRisikostand(risikoId);
    await dienst(r.bt, (ctx) =>
      risikenFreigeben(ctx, { mandantId: p.mandantId, risiken: [{ risikoId, standId }] }),
    );
  };

  it('Freigabe, Phasen und Lücken bleiben nach Neubewertung und erneuter Freigabe gleich', async () => {
    const id = [...p.risiken.values()][0]!;
    const vorher = await r.lies();
    const risiko = vorher.kontext.risiken.find((x) => x.id === id)!;
    expect(risiko).toMatchObject({
      freigabe: 'FREIGEGEBEN',
      freigabeEingereichtVon: p.personen.hb,
      freigegebenVon: p.personen.bt,
    });
    expect(vorher.kontext.phasen[1]!.erfuellt).toBe(true);

    await am(SPAETER, () => neuBewerten(id));
    expect(unterschiede(vorher, await r.lies())).toEqual([]);
    await am(SPAETER, () => einreichen(id));
    expect(unterschiede(vorher, await r.lies())).toEqual([]);
    await am(SPAETER, () => freigeben(id));
    expect(unterschiede(vorher, await r.lies())).toEqual([]);
    expect((await r.liesRisiko(id)).risiko).toMatchObject({
      freigabe: 'FREIGEGEBEN',
      freigegebenAm: risiko.freigegebenAm,
    });
  });

  it('eine am Stichtag offene Einreichung bleibt nach Freigabe bzw. Zurückweisung offen', async () => {
    const [, a, b] = [...p.risiken.values()] as [string, string, string];
    await am(VORHER, async () => {
      for (const id of [a, b]) {
        await neuBewerten(id);
        await einreichen(id);
      }
    });
    const vorher = await r.lies();
    for (const id of [a, b])
      expect(vorher.risiken.risiken.find((x) => x.id === id)).toMatchObject({
        freigabe: 'ZUR_FREIGABE',
        freigabeEingereichtVon: p.personen.hb,
      });
    expect(vorher.kontext.phasen[1]!.erfuellt).toBe(false);

    await am(SPAETER, async () => {
      await freigeben(a);
      await dienst(r.bt, (ctx) =>
        risikoZurueckweisen(ctx, {
          mandantId: p.mandantId,
          risikoId: b,
          begruendung: BEGRUENDUNG,
        }),
      );
    });
    expect(unterschiede(vorher, await r.lies())).toEqual([]);
    // Zum Tag der Entscheidung gilt sie.
    const danach = await r.lies('2026-10-20');
    expect(danach.risiken.risiken.find((x) => x.id === a)).toMatchObject({
      freigabe: 'FREIGEGEBEN',
      freigegebenVon: p.personen.bt,
    });
    expect(danach.risiken.risiken.find((x) => x.id === b)).toMatchObject({
      freigabe: 'BEWERTET',
      freigabeEingereichtVon: null,
    });
  });

  it('Altbestand ohne „freigabeVorher“: frühere Freigabe aus den Einträgen bis zum Stichtag', async () => {
    const id = [...p.risiken.values()][3]!;
    const spur = (iso: string, aktion: string, actorId: string, detail = {}) =>
      am(iso, () =>
        r.db((tx) =>
          schreibeAudit(tx, {
            actorId,
            actorName: 'Person',
            aktion,
            objektTyp: 'Risiko',
            objektId: id,
            programmId: p.programmId,
            detail,
          }),
        ),
      );
    const { hb, bt, vertretung } = p.personen;
    await spur(VORHER, 'tcms.risiko.freigegeben', bt, { eingereichtVon: hb });
    await spur(SPAETER, 'tcms.risiko.neu_bewertet', hb, {
      freigabe: { vorher: 'FREIGEGEBEN', nachher: 'BEWERTET' },
    });
    await spur(SPAETER, 'tcms.risiko.zur_freigabe', vertretung);
    await spur(SPAETER, 'tcms.risiko.freigegeben', bt, { eingereichtVon: vertretung });
    await r.db((tx) =>
      tx.risiko.update({
        where: { id },
        data: { freigabeEingereichtVon: vertretung, freigegebenAm: new Date(SPAETER) },
      }),
    );
    expect((await r.liesRisiko(id)).risiko).toMatchObject({
      freigabe: 'FREIGEGEBEN',
      freigabeEingereichtVon: hb,
      freigegebenVon: bt,
      freigegebenAm: new Date(VORHER).toISOString(),
    });
  });

  it('eine beantragte Übersteuerung bleibt nach Freigabe bzw. Ablehnung und Aufhebung beantragt', async () => {
    const wahl = [...p.risiken.values()].slice(4, 6);
    const antraege = await am(VORHER, async () => {
      const ids: string[] = [];
      for (const risikoId of wahl) {
        const u = await dienst(r.hb, (ctx) =>
          uebersteuerungBeantragen(ctx, {
            mandantId: p.mandantId,
            risikoId,
            sicht: 'DESIGN',
            klasse: 'KRITISCH',
            begruendung: BEGRUENDUNG,
          }),
        );
        ids.push(u.uebersteuerungId);
      }
      return ids;
    });
    const vorher = await r.lies();
    const zeile = (l: Awaited<ReturnType<typeof r.lies>>, i: number) =>
      l.kontext.risiken.find((x) => x.id === wahl[i])!.uebersteuerungen[0];
    expect(zeile(vorher, 0)).toMatchObject({ status: 'BEANTRAGT', entschiedenVon: null });

    const entscheide = (uebersteuerungId: string, entscheidung: 'FREIGEBEN' | 'ABLEHNEN') =>
      dienst(r.bt, (ctx) =>
        uebersteuerungEntscheiden(ctx, {
          mandantId: p.mandantId,
          uebersteuerungId,
          entscheidung,
          begruendung: BEGRUENDUNG,
        }),
      );
    await am(SPAETER, async () => {
      await entscheide(antraege[0]!, 'FREIGEBEN');
      await entscheide(antraege[1]!, 'ABLEHNEN');
    });
    expect(unterschiede(vorher, await r.lies())).toEqual([]);
    const entschieden = await r.lies('2026-10-20');
    expect(zeile(entschieden, 0)).toMatchObject({
      status: 'FREIGEGEBEN',
      entschiedenVon: p.personen.bt,
    });
    expect(zeile(entschieden, 1)).toMatchObject({ status: 'ABGELEHNT' });

    await am('2026-10-21T08:00:00Z', () =>
      dienst(r.hb, (ctx) =>
        uebersteuerungAufheben(ctx, {
          mandantId: p.mandantId,
          uebersteuerungId: antraege[0]!,
          begruendung: BEGRUENDUNG,
        }),
      ),
    );
    expect(unterschiede(vorher, await r.lies())).toEqual([]);
    expect(unterschiede(entschieden, await r.lies('2026-10-20'))).toEqual([]);
  });

  it('ein abgelehnter Vorschlag bleibt nach späterer Aufnahme abgelehnt', async () => {
    const code = p.offenerVorschlag;
    const vorher = await r.lies();
    expect(vorher.kontext.vorschlaege).toEqual([
      {
        id: abgelehnt,
        code,
        grund: GRUND,
        entscheidung: 'ABGELEHNT',
        ablehnungsgrund: BEGRUENDUNG,
      },
    ]);
    await am(SPAETER, () =>
      dienst(r.hb, (ctx) =>
        vorgeschlagenesRisikoAufnehmen(ctx, {
          mandantId: p.mandantId,
          code,
          verantwortliche: {
            berufstraeger: { id: p.personen.bt, name: 'StB Test' },
            hauptbearbeitung: { id: p.personen.hb, name: 'Bearbeitung' },
            vertretung: { id: p.personen.vertretung, name: 'Vertretung' },
          },
        }),
      ),
    );
    const danach = await r.lies();
    expect(danach.kontext.vorschlaege).toEqual(vorher.kontext.vorschlaege);
    expect(danach.profil).toEqual(vorher.profil);
  });

  it('Risikoakzeptanz: nach späterer Neuadressierung nennt der Stichtag den damaligen Empfänger', async () => {
    const { mandantId } = p;
    // Nur Risiken über dem Risikoappetit lassen sich akzeptieren.
    const { risiken } = (await r.lies()).kontext;
    const risikoId = risiken.find((x) => x.ueberAppetit)!.id;
    const neueGv = randomUUID();
    const { freigabeId } = await am(VORHER, async () => {
      await r.db((tx) =>
        tx.mandantKontaktRolle.create({
          data: { mandantId, kontaktId: neueGv, rolle: 'GESETZLICHER_VERTRETER' },
        }),
      );
      return dienst(r.hb, (ctx) =>
        risikoakzeptanzAnfordern(ctx, {
          mandantId,
          risikoId,
          empfaengerId: p.personen.gv,
          begruendung: BEGRUENDUNG,
        }),
      );
    });
    const vorher = await r.lies();
    const detail = await r.liesRisiko(risikoId);
    expect(detail.risiko.akzeptanzen[0]).toMatchObject({
      id: freigabeId,
      empfaengerId: p.personen.gv,
    });
    await am(SPAETER, () =>
      dienst(r.hb, (ctx) =>
        adressiereFreigabeNeu(ctx, { mandantId, freigabeId, empfaengerId: neueGv }),
      ),
    );
    expect(unterschiede(vorher, await r.lies())).toEqual([]);
    expect(unterschiede(detail, await r.liesRisiko(risikoId))).toEqual([]);
    const danach = await r.liesRisiko(risikoId, '2026-10-20');
    expect(danach.risiko.akzeptanzen[0]!.empfaengerId).toBe(neueGv);
  });
});
