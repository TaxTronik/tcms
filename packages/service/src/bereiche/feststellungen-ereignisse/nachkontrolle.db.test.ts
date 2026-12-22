// =============================================================================
// Maßgeblicher Stand der Nachkontrolle gegen PostgreSQL (DB_TESTS=1), nur über
// Operationen: Nachkontrolle vor der letzten Maßnahme, Nachtrag „mit Befund“
// und „ohne Befund“, offener Nachtrag. Schließen, neue Nachkontrolle und Detail
// rechnen mit derselben Regel (`nachkontrolleLage` aus @tcms/domain).
// =============================================================================

import { describe, expect, it } from 'vitest';
import type { Akteur } from '@tcms/contract';
import { kalendertag } from '@tcms/domain';
import { verweisAblage } from '../../ablage';
import { imDienst, keinPersonenVerzeichnis, type DienstKontext } from '../../kontext';
import {
  ladeDurchfuehrung,
  ladeKontrollaufgabe,
  listeKontrollaufgaben,
} from '../durchfuehrung/lesen';
import {
  beginneDurchfuehrung,
  gegenzeichneDurchfuehrung,
  haengeNachweisAn,
  legeNachtragAn,
} from '../durchfuehrung/operationen';
import {
  akteure,
  baueFall,
  fehlerVon,
  reicheEin,
  speichere,
  verweis,
  type Fall,
} from '../durchfuehrung/testfall';
import { ladeArbeitskorb } from '../lesepfade/arbeitskorb';
import { ladePortalUebersicht } from '../lesepfade/portal';
import { ladePortfolio } from '../lesepfade/portfolio';
import {
  erfasseFeststellung,
  erledigeMassnahme,
  legeMassnahmeAn,
  legeNachkontrolleAn,
  schalteFeststellungWeiter,
  setzeVertraulich,
} from './feststellungen';
import { ladeFeststellung } from './feststellungen-lesen';

const AKTIV = process.env['DB_TESTS'] === '1';
type Ergebnis = 'OHNE_BEFUND' | 'MIT_BEFUND';

/** Kalendertag `tage` nach `tag`. */
const nach = (tag: string, tage: number) =>
  new Date(Date.parse(`${tag}T00:00:00Z`) + tage * 86_400_000).toISOString().slice(0, 10);

/** Eigene Uhr: jede Operation eine Minute später, der Tag ist umstellbar. */
function uhrwerk(tag: string) {
  let minute = 0;
  const uhr = { tag };
  const im = <T>(a: Akteur, fn: (ctx: DienstKontext) => Promise<T>): Promise<T> => {
    const { tag } = uhr;
    const jetzt = new Date(Date.parse(`${tag}T08:00:00Z`) + ++minute * 60_000);
    return imDienst(
      a,
      {
        uhr: { jetzt: () => jetzt, heute: () => tag },
        personen: keinPersonenVerzeichnis,
        ablage: verweisAblage,
      },
      fn,
      { timeoutMs: 20_000 },
    );
  };
  return { uhr, im };
}

describe.skipIf(!AKTIV)('Nachkontrolle: maßgeblicher Stand', () => {
  /** Feststellung im Status „Maßnahmen offen“ mit einer offenen Maßnahme. */
  async function aufbau(f: Fall, tag = '2026-10-16') {
    const A = akteure(f);
    const { uhr, im } = uhrwerk(tag);
    const frist = nach(tag, 45);
    const { id } = await im(A.bt, (ctx) =>
      erfasseFeststellung(ctx, {
        mandantId: f.mandant,
        titel: 'Restsaldo Clearingkonto',
        sachverhalt: 'Clearingkonto mit Restsaldo seit August.',
        quelle: 'HINWEIS',
        quelleText: 'Hinweis',
        klasse: 'DURCHFUEHRUNGSMANGEL',
        schwere: 'MITTEL',
        auswirkung: 'NEIN',
      }),
    );
    const z = { mandantId: f.mandant, feststellungId: id };
    const weiter = (von: 'ERFASST' | 'IN_WUERDIGUNG' | 'MASSNAHMEN_OFFEN' | 'NACHKONTROLLE') =>
      im(A.bearbeiter, (ctx) => schalteFeststellungWeiter(ctx, { ...z, von }));
    const massnahme = (beschreibung: string) =>
      im(A.bearbeiter, (ctx) =>
        legeMassnahmeAn(ctx, {
          ...z,
          beschreibung,
          verantwortlich: { id: f.p.bearbeiter, art: 'KANZLEI' },
          frist,
        }),
      );
    const erledige = (massnahmeId: string) =>
      im(A.bearbeiter, (ctx) =>
        erledigeMassnahme(ctx, {
          mandantId: f.mandant,
          massnahmeId,
          nachweis: 'Umgesetzt laut Beleg 4711.',
        }),
      );
    const neueNachkontrolle = () =>
      im(A.bearbeiter, (ctx) =>
        legeNachkontrolleAn(ctx, { ...z, kontrolleId: f.k1.id, faelligAm: frist }),
      );
    const detail = async (stand?: string) => {
      const d = await im(A.bt, (ctx) => ladeFeststellung(ctx, { ...z, stand }));
      if (d.maskiert) throw new Error('unerwartet maskiert');
      return d;
    };
    /** Durchführen, einreichen und durch die zweite Person gegenzeichnen. */
    const fuehreDurch = async (durchfuehrungId: string, ergebnis: Ergebnis) => {
      const d = { mandantId: f.mandant, durchfuehrungId };
      await im(A.bearbeiter, (ctx) => beginneDurchfuehrung(ctx, d));
      await im(A.bearbeiter, (ctx) =>
        speichere(ctx, {
          ...d,
          schritte: [
            { erledigt: true, kommentar: 'erledigt' },
            { erledigt: true, kommentar: '' },
          ],
          werte: [
            { key: 'saldoShop', wert: 100, bemerkung: '', erklaert: false },
            { key: 'saldoFibu', wert: 100, bemerkung: '', erklaert: false },
          ],
          ergebnis,
          ergebnisKommentar: ergebnis === 'MIT_BEFUND' ? 'Saldo weiterhin offen.' : null,
        }),
      );
      await im(A.bearbeiter, (ctx) => haengeNachweisAn(ctx, { ...d, verweis: verweis() }));
      await im(A.bearbeiter, (ctx) => reicheEin(ctx, d));
      const { fassung } = await im(A.pruefer, (ctx) => ladeDurchfuehrung(ctx, d));
      await im(A.pruefer, (ctx) =>
        gegenzeichneDurchfuehrung(ctx, {
          ...d,
          bisher: fassung,
          ...(ergebnis === 'MIT_BEFUND'
            ? {
                feststellung: {
                  titel: 'Befund der Nachkontrolle',
                  sachverhalt: 'Clearingkonto weiterhin nicht abgestimmt.',
                  klasse: 'DURCHFUEHRUNGSMANGEL' as const,
                  schwere: 'MITTEL' as const,
                  auswirkung: 'UNKLAR' as const,
                  risikoIds: [f.risiko],
                },
              }
            : {}),
        }),
      );
    };
    const nachtrag = (durchfuehrungId: string) =>
      im(A.bearbeiter, (ctx) =>
        legeNachtragAn(ctx, {
          mandantId: f.mandant,
          durchfuehrungId,
          begruendung: 'Die Saldenliste wurde nach dem Abschluss berichtigt.',
        }),
      );
    await weiter('ERFASST');
    const { id: m1 } = await massnahme('Konto abstimmen');
    await weiter('IN_WUERDIGUNG');
    return {
      id,
      im,
      uhr,
      m1,
      weiter,
      massnahme,
      erledige,
      neueNachkontrolle,
      detail,
      fuehreDurch,
      nachtrag,
    };
  }

  it('Maßnahme nach der Nachkontrolle: schließen gesperrt, neue Nachkontrolle möglich (Befund 10)', async () => {
    const x = await aufbau(await baueFall());
    await x.erledige(x.m1);
    await x.weiter('MASSNAHMEN_OFFEN');
    const erste = await x.neueNachkontrolle();
    await x.fuehreDurch(erste.durchfuehrungId, 'OHNE_BEFUND');
    expect((await x.detail()).nachkontrolle).toMatchObject({
      anzeige: 'OHNE_BEFUND',
      ueberholt: false,
      ohneBefund: true,
      ersetzbar: false,
    });
    expect(await fehlerVon(x.neueNachkontrolle())).toMatchObject({ code: 'KONFLIKT' });

    x.uhr.tag = '2026-10-20';
    const m2 = await x.massnahme('PayPal-Konto abstimmen');
    x.uhr.tag = '2026-10-28';
    await x.erledige(m2.id);
    await expect(x.weiter('MASSNAHMEN_OFFEN')).resolves.toMatchObject({ status: 'NACHKONTROLLE' });
    expect(await fehlerVon(x.weiter('NACHKONTROLLE'))).toMatchObject({
      code: 'UNGUELTIG',
      felder: { von: [expect.stringMatching(/erneute Nachkontrolle fehlt/)] },
    });
    expect((await x.detail()).nachkontrolle).toMatchObject({
      anzeige: 'OHNE_BEFUND',
      ueberholt: true,
      ohneBefund: false,
      ersetzbar: true,
    });
    // Zum Stichtag vor der zweiten Maßnahme galt die Nachkontrolle.
    expect((await x.detail('2026-10-17')).nachkontrolle).toMatchObject({ ueberholt: false });

    const zweite = await x.neueNachkontrolle();
    expect(await fehlerVon(x.weiter('NACHKONTROLLE'))).toMatchObject({ code: 'UNGUELTIG' });
    await x.fuehreDurch(zweite.durchfuehrungId, 'OHNE_BEFUND');
    await expect(x.weiter('NACHKONTROLLE')).resolves.toMatchObject({ status: 'GESCHLOSSEN' });
  });

  it('Nachkontrolle vor der Erledigung der einzigen Maßnahme zählt nicht (Befund 10)', async () => {
    const x = await aufbau(await baueFall());
    const nk = await x.neueNachkontrolle();
    await x.fuehreDurch(nk.durchfuehrungId, 'OHNE_BEFUND');
    x.uhr.tag = '2026-10-28';
    await x.erledige(x.m1);
    await x.weiter('MASSNAHMEN_OFFEN');
    expect(await fehlerVon(x.weiter('NACHKONTROLLE'))).toMatchObject({ code: 'UNGUELTIG' });
    // Ein Nachtrag berichtigt nur die alte Durchführung.
    const nachtrag = await x.nachtrag(nk.durchfuehrungId);
    await x.fuehreDurch(nachtrag.durchfuehrungId, 'OHNE_BEFUND');
    expect(await fehlerVon(x.weiter('NACHKONTROLLE'))).toMatchObject({ code: 'UNGUELTIG' });
    await expect(x.neueNachkontrolle()).resolves.toMatchObject({
      durchfuehrungId: expect.any(String),
    });
  });

  it('Nachtrag „mit Befund“: Detail zeigt ihn, eine neue Nachkontrolle ist möglich (Befunde 11, 20)', async () => {
    const x = await aufbau(await baueFall());
    await x.erledige(x.m1);
    await x.weiter('MASSNAHMEN_OFFEN');
    const nk = await x.neueNachkontrolle();
    await x.fuehreDurch(nk.durchfuehrungId, 'OHNE_BEFUND');

    x.uhr.tag = '2026-10-20';
    const nachtrag = await x.nachtrag(nk.durchfuehrungId);
    // Offener Nachtrag: Ergebnis offen – weder schließen noch ersetzen, das Detail sagt es.
    expect((await x.detail()).nachkontrolle).toMatchObject({
      id: nk.durchfuehrungId,
      anzeige: 'FAELLIG',
      nachtrag: { id: nachtrag.durchfuehrungId },
      ohneBefund: false,
      ersetzbar: false,
    });
    expect(await fehlerVon(x.weiter('NACHKONTROLLE'))).toMatchObject({ code: 'UNGUELTIG' });
    expect(await fehlerVon(x.neueNachkontrolle())).toMatchObject({
      code: 'KONFLIKT',
      message: expect.stringMatching(/Nachtrag/),
    });

    await x.fuehreDurch(nachtrag.durchfuehrungId, 'MIT_BEFUND');
    expect((await x.detail()).nachkontrolle).toMatchObject({
      id: nk.durchfuehrungId,
      anzeige: 'MIT_BEFUND',
      nachtrag: { id: nachtrag.durchfuehrungId },
      ohneBefund: false,
      ersetzbar: true,
    });
    expect(await fehlerVon(x.weiter('NACHKONTROLLE'))).toMatchObject({ code: 'UNGUELTIG' });
    // Vor dem Nachtrag galt die Nachkontrolle selbst.
    expect((await x.detail('2026-10-17')).nachkontrolle).toMatchObject({
      anzeige: 'OHNE_BEFUND',
      nachtrag: null,
      ohneBefund: true,
    });

    const neu = await x.neueNachkontrolle();
    await x.fuehreDurch(neu.durchfuehrungId, 'OHNE_BEFUND');
    await expect(x.weiter('NACHKONTROLLE')).resolves.toMatchObject({ status: 'GESCHLOSSEN' });
  });

  it('Nachtrag „ohne Befund“ zu einer Nachkontrolle mit Befund: Detail und Schließen stimmen überein (Befund 20)', async () => {
    const x = await aufbau(await baueFall());
    await x.erledige(x.m1);
    await x.weiter('MASSNAHMEN_OFFEN');
    const nk = await x.neueNachkontrolle();
    await x.fuehreDurch(nk.durchfuehrungId, 'MIT_BEFUND');
    const nachtrag = await x.nachtrag(nk.durchfuehrungId);
    await x.fuehreDurch(nachtrag.durchfuehrungId, 'OHNE_BEFUND');
    expect((await x.detail()).nachkontrolle).toMatchObject({
      anzeige: 'OHNE_BEFUND',
      nachtrag: { id: nachtrag.durchfuehrungId },
      ohneBefund: true,
      ersetzbar: false,
    });
    await expect(x.weiter('NACHKONTROLLE')).resolves.toMatchObject({ status: 'GESCHLOSSEN' });
  });

  it('Rückblick: ersetzte Nachkontrolle und Nachtrag nach dem Schließen', async () => {
    // Audit-Zeitstempel sind echte Zeit: Der Rückblick braucht eine Uhr ab dem echten Heute.
    const heute = kalendertag(new Date());
    const x = await aufbau(await baueFall(), heute);
    await x.erledige(x.m1);
    await x.weiter('MASSNAHMEN_OFFEN');
    const erste = await x.neueNachkontrolle();
    await x.fuehreDurch(erste.durchfuehrungId, 'MIT_BEFUND');
    x.uhr.tag = nach(heute, 2);
    const zweite = await x.neueNachkontrolle();
    expect((await x.detail()).nachkontrolle).toMatchObject({ id: zweite.durchfuehrungId });
    expect((await x.detail(heute)).nachkontrolle).toMatchObject({
      id: erste.durchfuehrungId,
      anzeige: 'MIT_BEFUND',
    });

    await x.fuehreDurch(zweite.durchfuehrungId, 'OHNE_BEFUND');
    await x.weiter('NACHKONTROLLE');
    x.uhr.tag = nach(heute, 4);
    await x.nachtrag(zweite.durchfuehrungId);
    x.uhr.tag = nach(heute, 6);
    const d = await x.detail(nach(heute, 5));
    expect(d.nachkontrolle).toMatchObject({ ohneBefund: false });
    expect(d.status).toBe('GESCHLOSSEN');
  });

  it('Portal nennt die Nummer der (vertraulichen) Feststellung nicht, auch nicht bei älteren Einträgen (Befund 41)', async () => {
    const f = await baueFall();
    const A = akteure(f);
    const x = await aufbau(f);
    const { nummer } = await x.detail();
    const z = { mandantId: f.mandant, feststellungId: x.id };
    await x.im(A.bt, (ctx) => setzeVertraulich(ctx, { ...z, vertraulich: true }));
    const nk = await x.im(A.bt, (ctx) =>
      legeNachkontrolleAn(ctx, { ...z, kontrolleId: f.k2.id, faelligAm: '2026-11-30' }),
    );
    const d = { mandantId: f.mandant, durchfuehrungId: nk.durchfuehrungId };
    const portal = async (a: Akteur) => {
      const [liste, uebersicht, aufgabe] = [
        await x.im(a, (ctx) => listeKontrollaufgaben(ctx, { mandantId: f.mandant })),
        await x.im(a, (ctx) => ladePortalUebersicht(ctx, { mandantId: f.mandant })),
        await x.im(a, (ctx) => ladeKontrollaufgabe(ctx, d)),
      ];
      expect(JSON.stringify([liste, uebersicht, aufgabe])).not.toContain(nummer);
      return [
        liste.aufgaben.find((y) => y.id === d.durchfuehrungId)?.periodeLabel,
        uebersicht.aufgaben.find((y) => y.durchfuehrungId === d.durchfuehrungId)?.periodeLabel,
        aufgabe.periodeLabel,
      ];
    };
    const neutral = 'außerplanmäßig (Nachkontrolle)';
    for (const a of [A.ma, A.gv]) expect(await portal(a)).toEqual([neutral, neutral, neutral]);
    // Altbestand trägt die Nummer in der Bezeichnung (auch als Original eines Nachtrags).
    const alt = `außerplanmäßig (Nachkontrolle ${nummer})`;
    await f.tx((tx) =>
      tx.durchfuehrung.update({ where: { id: d.durchfuehrungId }, data: { periodeLabel: alt } }),
    );
    for (const a of [A.ma, A.gv]) expect(await portal(a)).toEqual([neutral, neutral, neutral]);
    // Die Kanzlei sieht den Bezug weiter.
    const kanzlei = await x.im(A.bearbeiter, (ctx) => ladeDurchfuehrung(ctx, d));
    expect(kanzlei.anlass).toBe(`Nachkontrolle ${nummer}`);
  });

  it('Kanzlei: Arbeitskorb, Portfolio und frühere Durchführungen nennen die Nummer weiter (Befund 41)', async () => {
    const f = await baueFall();
    const A = akteure(f);
    const x = await aufbau(f);
    const { nummer } = await x.detail();
    const nk = await x.im(A.bt, (ctx) =>
      legeNachkontrolleAn(ctx, {
        mandantId: f.mandant,
        feststellungId: x.id,
        kontrolleId: f.k1.id,
        faelligAm: x.uhr.tag,
      }),
    );
    const korb = await x.im(A.bearbeiter, (ctx) =>
      ladeArbeitskorb(ctx, { mandantIds: [f.mandant], bt: [], hb: [f.mandant] }),
    );
    const label = `außerplanmäßig (Nachkontrolle ${nummer})`;
    expect(korb.durchfuehrungen.find((d) => d.id === nk.durchfuehrungId)?.periode).toBe(label);
    const { zeilen } = await x.im(A.bearbeiter, (ctx) =>
      ladePortfolio(ctx, { mandantIds: [f.mandant], bt: [], hb: [f.mandant] }),
    );
    expect(zeilen[0]?.naechsterTermin).toMatchObject({
      durchfuehrungId: nk.durchfuehrungId,
      periode: label,
    });
    const spaetere = await f.durchfuehrung('k1', {
      periodeVon: new Date(`${nach(x.uhr.tag, 10)}T00:00:00Z`),
      periodeBis: new Date(`${nach(x.uhr.tag, 40)}T00:00:00Z`),
    });
    const detail = await x.im(A.bearbeiter, (ctx) =>
      ladeDurchfuehrung(ctx, { mandantId: f.mandant, durchfuehrungId: spaetere }),
    );
    expect(detail.letzte.find((d) => d.id === nk.durchfuehrungId)?.periodeLabel).toBe(label);
    // Eine Feststellung, die aus der Nachkontrolle entstanden ist, nennt ihn in der Quelle.
    await f.tx((tx) =>
      tx.feststellung.update({
        where: { id: x.id },
        data: { durchfuehrungId: nk.durchfuehrungId },
      }),
    );
    expect((await x.detail()).durchfuehrung?.periodeLabel).toBe(label);
  });

  it('Portal: Nachtrag zu einem älteren Eintrag nennt die Nummer weder selbst noch im Original (Befund 41)', async () => {
    const f = await baueFall();
    const A = akteure(f);
    const x = await aufbau(f);
    const { nummer } = await x.detail();
    const original = await f.durchfuehrung('k2', {
      periodeLabel: `außerplanmäßig (Nachkontrolle ${nummer})`,
    });
    const nachtrag = await f.durchfuehrung('k2', {
      periodeLabel: `außerplanmäßig (Nachkontrolle ${nummer}) · Nachtrag`,
    });
    await f.tx((tx) =>
      tx.durchfuehrung.update({ where: { id: nachtrag }, data: { nachtragZuId: original } }),
    );
    const aufgabe = await x.im(A.ma, (ctx) =>
      ladeKontrollaufgabe(ctx, { mandantId: f.mandant, durchfuehrungId: nachtrag }),
    );
    expect(aufgabe.periodeLabel).toBe('außerplanmäßig (Nachkontrolle) · Nachtrag');
    expect(aufgabe.original?.periodeLabel).toBe('außerplanmäßig (Nachkontrolle)');
  });
});
