// =============================================================================
// Rückblick auf Feststellungen gegen PostgreSQL (DB_TESTS=1, eigener Tenant):
// Verwerfen-Anträge, Kennzeichen „vertraulich“ und Nachkontrolle zum Stichtag, Schließen
// über einen Nachtrag.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Akteur } from '@tcms/contract';
import { schreibeAudit } from '@tcms/db';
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
  fuegeErklaerungHinzu,
  legeMassnahmeAn,
  legeNachkontrolleAn,
  lehneFeststellungVerwerfenAb,
  schalteFeststellungWeiter,
  setzeVertraulich,
} from '../bereiche/feststellungen-ereignisse/feststellungen';
import {
  ladeFeststellung,
  ladeFeststellungen,
} from '../bereiche/feststellungen-ereignisse/feststellungen-lesen';
import { ladeLaender } from '../bereiche/feststellungen-ereignisse/laender';
import { leseKontext } from '../bereiche/lesepfade/kontext';
import {
  BEGRUENDUNG,
  legeProgrammAn,
  type Programm,
} from '../bereiche/risiken-kontrollen/__tests__/fixture';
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

  it('vertraulich: überall das Kennzeichen zum Stichtag, geschützt auch nach dem heutigen', async () => {
    const setze = (feststellungId: string, vertraulich: boolean) =>
      dienst(r.bt, (ctx) =>
        setzeVertraulich(ctx, { mandantId: p.mandantId, feststellungId, vertraulich }),
      );
    const { id: durchfuehrungId } = await r.db((tx) =>
      tx.durchfuehrung.findFirstOrThrow({
        where: { kontrolle: { programmId: p.programmId } },
        orderBy: { id: 'asc' },
      }),
    );
    const ids = await am(VORHER, async () => {
      const spaeter = await erfasse('Geheim erst später');
      const aufgehoben = await erfasse('Geheim bis später');
      for (const { id: feststellungId } of [spaeter, aufgehoben])
        await dienst(r.hb, (ctx) =>
          fuegeErklaerungHinzu(ctx, {
            mandantId: p.mandantId,
            feststellungId,
            steuerart: 'Umsatzsteuer',
            land: 'FR',
            zeitraum: '08/2026',
          }),
        );
      await setze(aufgehoben.id, true);
      return [spaeter.id, aufgehoben.id];
    });
    await r.db((tx) =>
      tx.feststellung.updateMany({ where: { id: { in: ids } }, data: { durchfuehrungId } }),
    );
    /** Kennzeichen beider Feststellungen je Lesepfad (`null`: maskiert) am Stichtag. */
    const lies = (a: Akteur) =>
      am(DANACH, () =>
        dienst(a, async (ctx) => {
          const zu = { mandantId: p.mandantId, stand: STAND };
          const wert = (f: { maskiert: boolean; vertraulich: boolean }) =>
            f.maskiert ? null : f.vertraulich;
          const aus = (l: readonly { id: string; maskiert: boolean; vertraulich: boolean }[]) =>
            ids.map((id) => wert(l.find((f) => f.id === id)!));
          const kontext = await leseKontext(ctx, zu);
          const liste = await ladeFeststellungen(ctx, zu);
          const detail = [];
          for (const id of ids)
            detail.push(await ladeFeststellung(ctx, { ...zu, feststellungId: id }));
          const durchfuehrung = await ladeDurchfuehrung(ctx, { ...zu, durchfuehrungId });
          const laender = await ladeLaender(ctx, zu);
          const antworten = [kontext, liste, detail, durchfuehrung, laender];
          return {
            kontext: aus(kontext.feststellungen),
            liste: aus(liste.feststellungen),
            detail: detail.map(wert),
            durchfuehrung: aus(durchfuehrung.feststellungen),
            laender: ids.map((id) =>
              laender.feststellungen.some((l) => l.eintraege.some((x) => x.id === id)),
            ),
            nenntTitel: antworten.map((x) => JSON.stringify(x).includes('Geheim')),
          };
        }),
      );
    const zumStichtag = [false, true];
    const ueberall = (x: unknown) => ({ kontext: x, liste: x, detail: x, durchfuehrung: x });
    expect(await lies(r.bt)).toMatchObject({ ...ueberall(zumStichtag), laender: [true, false] });

    await am(SPAETER, async () => {
      await setze(ids[0]!, true);
      await setze(ids[1]!, false);
    });
    expect(await lies(r.bt)).toMatchObject({ ...ueberall(zumStichtag), laender: [false, false] });
    // Die Kanzleileitung liest alles, auch im Länder-Monitor.
    expect(await lies(r.admin)).toMatchObject({ ...ueberall(zumStichtag), laender: [true, true] });
    // Nicht Beteiligte: heute oder zum Stichtag vertraulich → maskiert, kein Titel.
    expect(await lies(r.leser)).toEqual({
      ...ueberall([null, null]),
      laender: [false, false],
      nenntTitel: [false, false, false, false, false],
    });
  });

  it('Altbestand: ersetzte Nachkontrolle aus den Einträgen bis zum Stichtag, auch im Betriebsstand', async () => {
    const zeit = { VORHER: new Date(VORHER), SPAETER: new Date(SPAETER) };
    const x = await r.db(async (tx) => {
      const k = await tx.kontrolle.findFirstOrThrow({
        where: { programmId: p.programmId, durchfuehrungen: { none: { status: 'MIT_BEFUND' } } },
        include: { staende: { where: { gueltigBis: null }, orderBy: { id: 'asc' } } },
        orderBy: { code: 'asc' },
      });
      const lege = (
        periodeLabel: string,
        status: 'OHNE_BEFUND' | 'MIT_BEFUND' | 'GEPLANT',
        createdAt: Date,
        ausserplanmaessig = true,
      ) => {
        const abgeschlossenAm = status === 'GEPLANT' ? null : createdAt;
        return tx.durchfuehrung.create({
          data: {
            kontrolleId: k.id,
            kontrolleStandId: k.staende[0]!.id,
            periodeLabel,
            periodeVon: new Date('2026-10-15T00:00:00Z'),
            periodeBis: new Date('2026-10-15T00:00:00Z'),
            faelligAm: new Date('2026-11-30T00:00:00Z'),
            status,
            ausserplanmaessig,
            createdAt,
            begonnenAm: abgeschlossenAm,
            eingereichtAm: abgeschlossenAm,
            abgeschlossenAm,
            gegengezeichnetVon: abgeschlossenAm && p.personen.bt,
          },
        });
      };
      const quelle = await lege('Tag 15', 'MIT_BEFUND', zeit.VORHER, false);
      const erste = await lege('Nachkontrolle 1', 'OHNE_BEFUND', zeit.VORHER);
      const zweite = await lege('Nachkontrolle 2', 'GEPLANT', zeit.SPAETER);
      const f = await tx.feststellung.create({
        data: {
          programmId: p.programmId,
          nummer: 'F-2026-990',
          titel: 'Altbestand mit ersetzter Nachkontrolle',
          sachverhalt: 'Sachverhalt für den Rückblick.',
          quelle: 'KONTROLLE',
          quelleText: 'Test',
          klasse: 'DURCHFUEHRUNGSMANGEL',
          schwere: 'GERING',
          auswirkung: 'NEIN',
          status: 'NACHKONTROLLE',
          erfasstVon: p.personen.hb,
          erfasstAm: zeit.VORHER,
          durchfuehrungId: quelle.id,
          nachkontrolleId: zweite.id,
        },
      });
      return { kontrolleId: k.id, f: f.id, erste: erste.id, zweite: zweite.id };
    });
    // Ältere Einträge nennen nur die neue, nicht die ersetzte Nachkontrolle.
    for (const [iso, durchfuehrungId] of [
      [VORHER, x.erste],
      [SPAETER, x.zweite],
    ] as const)
      await am(iso, () =>
        r.db((tx) =>
          schreibeAudit(tx, {
            actorId: p.personen.hb,
            actorName: 'Person',
            aktion: 'tcms.feststellung.nachkontrolle',
            objektTyp: 'Feststellung',
            objektId: x.f,
            programmId: p.programmId,
            detail: { nummer: 'F-2026-990', durchfuehrungId },
          }),
        ),
      );
    const sicht = async (stand: string) => {
      const l = await r.lies(stand);
      const f = l.details.find((d) => d.id === x.f) as { nachkontrolle?: { id: string } | null };
      return [
        l.kontext.kontrollen.find((k) => k.id === x.kontrolleId)!.betrieb,
        f.nachkontrolle?.id,
      ];
    };
    expect(await sicht(STAND)).toEqual(['OK', x.erste]);
    expect(await sicht('2026-10-20')).toEqual(['MIT_BEFUND', x.zweite]);
  });
});
