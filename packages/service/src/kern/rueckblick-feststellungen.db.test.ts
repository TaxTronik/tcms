// =============================================================================
// Rückblick auf Feststellungen gegen PostgreSQL (DB_TESTS=1, eigener Tenant):
// Verwerfen-Anträge zum Stichtag, Schließen über einen Nachtrag.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { ladeDurchfuehrung } from '../bereiche/durchfuehrung/lesen';
import {
  gegenzeichneDurchfuehrung,
  haengeNachweisAn,
  legeNachtragAn,
  reicheDurchfuehrungEin,
  speichereDurchfuehrung,
} from '../bereiche/durchfuehrung/operationen';
import {
  beantrageFeststellungVerwerfen,
  bestaetigeFeststellungVerwerfen,
  erfasseFeststellung,
  erledigeMassnahme,
  legeMassnahmeAn,
  legeNachkontrolleAn,
  lehneFeststellungVerwerfenAb,
  schalteFeststellungWeiter,
} from '../bereiche/feststellungen-ereignisse/feststellungen';
import {
  BEGRUENDUNG,
  legeProgrammAn,
  type Programm,
} from '../bereiche/risiken-kontrollen/__tests__/fixture';
import { am, dienst, rueckblick, SPAETER, unterschiede, VORHER } from './rueckblick-testhilfe';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Rückblick: Feststellungen', () => {
  let p: Programm;
  let r: ReturnType<typeof rueckblick>;
  beforeAll(async () => {
    p = await legeProgrammAn(randomUUID());
    r = rueckblick(p);
  });

  const erfasse = (titel: string) =>
    dienst(r.bt, (ctx) =>
      erfasseFeststellung(ctx, {
        mandantId: p.mandantId,
        titel,
        sachverhalt: 'Sachverhalt für den Rückblick.',
        quelle: 'HINWEIS',
        quelleText: 'Test',
        klasse: 'HINWEIS',
        schwere: 'GERING',
        auswirkung: 'NEIN',
      }),
    );

  /** Beteiligte bestimmen das heutige Leserecht (Antragsteller:in des heutigen Antrags). */
  const aenderungen = (a: unknown, b: unknown) =>
    unterschiede(a, b).filter((x) => !x.includes('.beteiligte.'));

  it('Verwerfen-Antrag: später gestellt fehlt, später abgelehnt oder bestätigt bleibt offen', async () => {
    const zu = (feststellungId: string) => ({ mandantId: p.mandantId, feststellungId });
    const beantrage = (id: string, begruendung = BEGRUENDUNG) =>
      dienst(r.hb, (ctx) => beantrageFeststellungVerwerfen(ctx, { ...zu(id), begruendung }));
    const lehneAb = (id: string) =>
      dienst(r.bt, (ctx) => lehneFeststellungVerwerfenAb(ctx, zu(id)));
    const [spaeter, abgelehnt, bestaetigt] = await am(VORHER, async () => {
      const a = await erfasse('Antrag erst später');
      const b = await erfasse('Antrag wird später abgelehnt');
      const c = await erfasse('Antrag wird später bestätigt');
      await beantrage(b.id);
      await beantrage(c.id);
      return [a.id, b.id, c.id] as const;
    });
    const vorher = await r.lies();
    const offen = (id: string) => {
      const f = vorher.feststellungen.feststellungen.find((x) => x.id === id)!;
      return !f.maskiert && f.verwerfenOffen;
    };
    expect([spaeter, abgelehnt, bestaetigt].map(offen)).toEqual([false, true, true]);

    await am(SPAETER, async () => {
      await beantrage(spaeter);
      await lehneAb(abgelehnt);
      const { verwerfenAntragId, auswirkung } = await r.db((tx) =>
        tx.feststellung.findUniqueOrThrow({ where: { id: bestaetigt } }),
      );
      await dienst(r.bt, (ctx) =>
        bestaetigeFeststellungVerwerfen(ctx, {
          ...zu(bestaetigt),
          antragId: verwerfenAntragId!,
          auswirkung,
        }),
      );
    });
    expect(aenderungen(vorher, await r.lies())).toEqual([]);
    // Ein neuer Antrag nach der Ablehnung ersetzt den damaligen nicht.
    await am(SPAETER, () => beantrage(abgelehnt, `Neuer Antrag: ${BEGRUENDUNG}`));
    expect(aenderungen(vorher, await r.lies())).toEqual([]);
  });

  it('über einen Nachtrag geschlossen: Detail, Liste und Kontext zeigen „geschlossen“', async () => {
    const f = await am(VORHER, async () => {
      const { id } = await erfasse('Schließt über den Nachtrag');
      const zu = { mandantId: p.mandantId, feststellungId: id };
      const weiter = (von: 'ERFASST' | 'IN_WUERDIGUNG' | 'MASSNAHMEN_OFFEN' | 'NACHKONTROLLE') =>
        dienst(r.hb, (ctx) => schalteFeststellungWeiter(ctx, { ...zu, von }));
      await weiter('ERFASST');
      const m = await dienst(r.hb, (ctx) =>
        legeMassnahmeAn(ctx, {
          ...zu,
          beschreibung: 'Konto abstimmen',
          verantwortlich: { id: p.personen.hb, art: 'KANZLEI' },
          frist: '2026-10-16',
        }),
      );
      await weiter('IN_WUERDIGUNG');
      await dienst(r.hb, (ctx) =>
        erledigeMassnahme(ctx, {
          mandantId: p.mandantId,
          massnahmeId: m.id,
          nachweis: 'Beleg 4711 liegt vor.',
        }),
      );
      const k = await r.db((tx) =>
        tx.kontrolleStand.findFirstOrThrow({
          where: {
            gueltigBis: null,
            partei: 'KANZLEI',
            kennzahlen: { equals: [] },
            kontrolle: { programmId: p.programmId, risiken: { some: {} } },
          },
          include: {
            kontrolle: { include: { risiken: { orderBy: { risikoId: 'asc' }, take: 1 } } },
          },
          orderBy: { id: 'asc' },
        }),
      );
      const nk = await dienst(r.hb, (ctx) =>
        legeNachkontrolleAn(ctx, { ...zu, kontrolleId: k.kontrolleId, faelligAm: '2026-10-16' }),
      );
      const fuehreDurch = async (
        durchfuehrungId: string,
        ergebnis: 'MIT_BEFUND' | 'OHNE_BEFUND',
      ) => {
        const zd = { mandantId: p.mandantId, durchfuehrungId };
        for (let i = 0; i < Math.max(1, k.mindestNachweise); i++)
          await dienst(r.hb, (ctx) =>
            haengeNachweisAn(ctx, {
              ...zd,
              verweis: {
                dokumentId: randomUUID(),
                dateiname: `beleg-${i}.pdf`,
                mime: 'application/pdf',
                groesse: 10,
                sha256: randomUUID().replaceAll('-', '').repeat(2),
              },
            }),
          );
        const d = await dienst(r.hb, (ctx) => ladeDurchfuehrung(ctx, zd));
        const g = await dienst(r.hb, (ctx) =>
          speichereDurchfuehrung(ctx, {
            ...zd,
            schritte: d.schritte.map(() => ({ erledigt: true, kommentar: '' })),
            werte: [],
            ergebnis,
            ergebnisKommentar: 'Kommentar zum Ergebnis der Durchführung.',
            bisher: d.inhalt,
          }),
        );
        await dienst(r.hb, (ctx) => reicheDurchfuehrungEin(ctx, { ...zd, bisher: g.inhalt }));
        const { fassung } = await dienst(r.bt, (ctx) => ladeDurchfuehrung(ctx, zd));
        await dienst(r.bt, (ctx) =>
          gegenzeichneDurchfuehrung(ctx, {
            ...zd,
            bisher: fassung,
            ...(ergebnis === 'MIT_BEFUND'
              ? {
                  feststellung: {
                    titel: 'Befund der Nachkontrolle',
                    sachverhalt: 'Beleg wurde zunächst nicht gefunden.',
                    klasse: 'HINWEIS',
                    schwere: 'GERING',
                    auswirkung: 'NEIN',
                    risikoIds: [k.kontrolle.risiken[0]!.risikoId],
                  },
                }
              : {}),
          }),
        );
      };
      await fuehreDurch(nk.durchfuehrungId, 'MIT_BEFUND');
      const nt = await dienst(r.hb, (ctx) =>
        legeNachtragAn(ctx, {
          mandantId: p.mandantId,
          durchfuehrungId: nk.durchfuehrungId,
          begruendung: BEGRUENDUNG,
        }),
      );
      await fuehreDurch(nt.durchfuehrungId, 'OHNE_BEFUND');
      const { status } = await r.db((tx) =>
        tx.feststellung.findUniqueOrThrow({ where: { id }, select: { status: true } }),
      );
      if (status === 'MASSNAHMEN_OFFEN') await weiter('MASSNAHMEN_OFFEN');
      await weiter('NACHKONTROLLE');
      return id;
    });
    const l = await r.lies();
    const status = (liste: readonly { id: string }[]) =>
      liste.find((x) => x.id === f) as { status?: string } | undefined;
    expect(status(l.kontext.feststellungen)?.status).toBe('GESCHLOSSEN');
    expect(status(l.feststellungen.feststellungen)?.status).toBe('GESCHLOSSEN');
    expect(status(l.details)?.status).toBe('GESCHLOSSEN');
  });
});
