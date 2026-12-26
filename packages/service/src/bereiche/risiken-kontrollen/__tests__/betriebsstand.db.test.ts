// Betriebsstand über echte Operationen: Mit Turnus verdecken Zusatz- und
// Nachkontrollen keine überfällige oder beanstandete planmäßige Durchführung,
// nach dem Wechsel zur Prüfung bei Anlass zählt die jüngste.
import { beforeEach, describe, expect, it } from 'vitest';
import * as D from '../../durchfuehrung/operationen';
import { gibFrei } from '../../durchfuehrung/testfall';
import * as F from '../../feststellungen-ereignisse/feststellungen';
import { ladeFeststellung } from '../../feststellungen-ereignisse/feststellungen-lesen';
import { legeAusserplanmaessigeDurchfuehrungAn } from '../../feststellungen-ereignisse/gemeinsam';
import {
  designBeurteilen,
  frequenzAbweichungBeantragen,
  frequenzAbweichungEntscheiden,
} from '../kontrollen';
import {
  btVon,
  durchfuehrungId,
  hbVon,
  im,
  kontext,
  kontrolleVon,
  lies,
  richteEin,
  risikoVon,
  schliesseAb,
  type Ablauf,
} from './ablauf';
import { BEGRUENDUNG } from './fixture';

describe.skipIf(process.env['DB_TESTS'] !== '1')('Betriebsstand mit Nachkontrolle', () => {
  const CODE = 'K-EC-01';
  let w: Ablauf;
  let kontrolleId: string;
  let risikoId: string;

  beforeEach(async () => {
    w = await richteEin({
      am: '2026-01-10',
      stichtag: '2026-01-31',
      ab: '2026-02-01',
      bis: '2026-12-31',
    });
    const k = await kontrolleVon(w, CODE);
    kontrolleId = k.id;
    risikoId = (await risikoVon(w, 'EC-UST-01')).id;
    await im(w, btVon(w), (ctx) =>
      designBeurteilen(ctx, {
        mandantId: w.mandant,
        kontrolleId,
        standId: k.staende[0]!.id,
        design: 'ANGEMESSEN',
        begruendung: BEGRUENDUNG,
      }),
    );
  }, 60_000);

  const sicht = async (stand?: string) => {
    const k = await kontext(w, stand);
    const r = k.risiken.find((x) => x.id === risikoId)!;
    return {
      betrieb: k.kontrollen.find((x) => x.id === kontrolleId)!.betrieb,
      netto: r.bewertung.nettoBetrieb.klasse,
      brutto: r.bewertung.brutto.klasse,
    };
  };
  const monat = async (label: string, am: string, ergebnis: 'OHNE_BEFUND' | 'MIT_BEFUND') => {
    w.stelle(am);
    return schliesseAb(w, await durchfuehrungId(w, CODE, label), ergebnis, [risikoId]);
  };

  /** Maßnahme anlegen und erledigen, danach (am 18. des Monats) die Nachkontrolle anlegen. */
  const nachkontrolle = async (feststellungId: string, monat: string) => {
    const ziel = { mandantId: w.mandant, feststellungId };
    const m = await massnahme(feststellungId, `${monat}-12`);
    for (const von of ['ERFASST', 'IN_WUERDIGUNG'] as const)
      await im(w, btVon(w), (ctx) => F.schalteFeststellungWeiter(ctx, { ...ziel, von }));
    w.stelle(`${monat}-11T09:00:00Z`);
    await erledige(m.id);
    w.stelle(`${monat}-18T09:00:00Z`);
    return im(w, hbVon(w), (ctx) =>
      F.legeNachkontrolleAn(ctx, { ...ziel, kontrolleId, faelligAm: `${monat}-28` }),
    );
  };
  const erledige = (massnahmeId: string) =>
    im(w, hbVon(w), (ctx) =>
      F.erledigeMassnahme(ctx, {
        mandantId: w.mandant,
        massnahmeId,
        nachweis: 'Korrektur dokumentiert und getestet.',
      }),
    );
  const massnahme = (feststellungId: string, frist: string) =>
    im(w, btVon(w), (ctx) =>
      F.legeMassnahmeAn(ctx, {
        mandantId: w.mandant,
        feststellungId,
        beschreibung: 'Regelwerk im Shop korrigieren',
        verantwortlich: { art: 'KANZLEI', id: w.hb },
        frist,
      }),
    );

  const legeAnlassAn = (label: string, faellig: string) =>
    im(w, hbVon(w), (ctx) =>
      legeAusserplanmaessigeDurchfuehrungAn(ctx.tx, {
        programmId: w.programm,
        kontrolleId,
        faelligAm: new Date(`${faellig}T00:00:00Z`),
        anlass: 'Neues Lager im Ausland',
        label,
        zeitpunkt: ctx.uhr.jetzt(),
      }),
    );
  /** Prüfung aus einem Anlass am selben Tag anlegen und abschließen. */
  const ausAnlass = async (label: string, tag: string, ergebnis: 'OHNE_BEFUND' | 'MIT_BEFUND') => {
    w.stelle(`${tag}T09:00:00Z`);
    return schliesseAb(w, (await legeAnlassAn(label, tag)).id, ergebnis, [risikoId]);
  };
  /** Freigegebene Abweichung: kein Turnus, nur bei Anlass. */
  const wechsleZuAnlass = async () => {
    const ziel = { mandantId: w.mandant, kontrolleId };
    const { ableitung, standId } = (await kontext(w)).kontrollen.find((k) => k.id === kontrolleId)!;
    const antrag = await im(w, hbVon(w), (ctx) =>
      frequenzAbweichungBeantragen(ctx, {
        ...ziel,
        standId,
        turnus: 'KEIN',
        anlass: true,
        begruendung: BEGRUENDUNG,
      }),
    );
    await im(w, btVon(w), (ctx) =>
      frequenzAbweichungEntscheiden(ctx, {
        ...ziel,
        standId: antrag.standId,
        mindestBisher: ableitung.mindest,
        entscheidung: 'FREIGEBEN',
      }),
    );
  };

  it('die Nachkontrolle hebt nur ihren Befund auf; Verzug und neuer Befund zählen wieder', async () => {
    for (const [label, am] of [
      ['Januar 2026', '2026-02-03T09:00:00Z'],
      ['Februar 2026', '2026-03-03T09:00:00Z'],
      ['März 2026', '2026-04-02T09:00:00Z'],
    ] as const)
      await monat(label, am, 'OHNE_BEFUND');
    const ohneBefund = await sicht();
    expect(ohneBefund).toMatchObject({ betrieb: 'OK', brutto: 'KRITISCH' });
    expect(ohneBefund.netto).not.toBe('KRITISCH');

    const april = await monat('April 2026', '2026-05-05T09:00:00Z', 'MIT_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });

    const nk = await nachkontrolle(april.feststellung!.id, '2026-05');
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
    await schliesseAb(w, nk.durchfuehrungId, 'OHNE_BEFUND');
    expect(await sicht()).toEqual(ohneBefund);

    // Mai überfällig: Die Nachkontrolle vom 18.05. gehört zum April.
    w.stelle('2026-06-25T09:00:00Z');
    expect(await sicht()).toMatchObject({ betrieb: 'UEBERFAELLIG', netto: 'KRITISCH' });
    // Mai mit neuem Befund: ebenso.
    await monat('Mai 2026', '2026-06-26T09:00:00Z', 'MIT_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
    // Im Rückblick gilt der damalige Stand.
    expect(await sicht('2026-05-10')).toMatchObject({ betrieb: 'MIT_BEFUND' });
    expect(await sicht('2026-05-20')).toMatchObject({ betrieb: 'OK' });
  }, 60_000);

  it('Befund nach zwei Nachträgen: nur zur letzten Fassung, im verzweigten Altbestand sichtbar', async () => {
    const nachtragZu = (durchfuehrungId: string) =>
      im(w, hbVon(w), (ctx) =>
        D.legeNachtragAn(ctx, { mandantId: w.mandant, durchfuehrungId, begruendung: BEGRUENDUNG }),
      );
    await monat('Januar 2026', '2026-02-02T09:00:00Z', 'OHNE_BEFUND');
    const januar = await durchfuehrungId(w, CODE, 'Januar 2026');
    w.stelle('2026-02-03T09:00:00Z');
    const n1 = (await nachtragZu(januar)).durchfuehrungId;
    await schliesseAb(w, n1, 'OHNE_BEFUND');
    w.stelle('2026-02-04T09:00:00Z');
    const n2 = (await nachtragZu(n1)).durchfuehrungId;
    await schliesseAb(w, n2, 'OHNE_BEFUND');
    const ohneBefund = await sicht();
    expect(ohneBefund).toMatchObject({ betrieb: 'OK', brutto: 'KRITISCH' });
    expect(ohneBefund.netto).not.toBe('KRITISCH');

    w.stelle('2026-02-05T09:00:00Z');
    await expect(nachtragZu(januar)).rejects.toMatchObject({ code: 'KONFLIKT' });
    await expect(nachtragZu(n1)).rejects.toMatchObject({ code: 'KONFLIKT' });

    // Altbestand: Früher ließ der Dienst hier einen dritten Nachtrag zum Januar zu.
    const { id: n3 } = await lies(w, async (tx) => {
      const d = await tx.durchfuehrung.findUniqueOrThrow({ where: { id: januar } });
      return tx.durchfuehrung.create({
        data: {
          kontrolleId: d.kontrolleId,
          kontrolleStandId: d.kontrolleStandId,
          periodeLabel: `${d.periodeLabel} · Nachtrag`,
          periodeVon: d.periodeVon,
          periodeBis: d.periodeBis,
          faelligAm: new Date('2026-02-19T00:00:00Z'),
          ausserplanmaessig: true,
          nachtragZuId: januar,
          createdAt: w.uhr.jetzt(),
        },
      });
    });
    expect(await sicht()).toEqual(ohneBefund);
    await schliesseAb(w, n3, 'MIT_BEFUND', [risikoId]);
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
    expect(await sicht('2026-02-04')).toEqual(ohneBefund);

    // Die Korrektur zur letzten Fassung löst den Befund ab.
    w.stelle('2026-02-06T09:00:00Z');
    await schliesseAb(w, (await nachtragZu(n3)).durchfuehrungId, 'OHNE_BEFUND');
    expect(await sicht()).toEqual(ohneBefund);
  }, 60_000);

  it('Betriebsstand und Schließen rechnen mit derselben Nachkontrolle (Nachtrag, spätere Maßnahme)', async () => {
    const januar = await monat('Januar 2026', '2026-02-03T09:00:00Z', 'MIT_BEFUND');
    const feststellungId = januar.feststellung!.id;
    const nk = await nachkontrolle(feststellungId, '2026-02');
    await schliesseAb(w, nk.durchfuehrungId, 'OHNE_BEFUND');
    /** Betriebsstand und die Aussage des Feststellungsdetails zum selben Stichtag. */
    const beide = async (stand?: string) => {
      const f = await im(w, btVon(w), (ctx) =>
        ladeFeststellung(ctx, { mandantId: w.mandant, feststellungId, stand }),
      );
      if (f.maskiert) throw new Error('unerwartet maskiert');
      nachkontrolleId = f.nachkontrolle?.id;
      return [(await sicht(stand)).betrieb, f.nachkontrolle?.ohneBefund];
    };
    let nachkontrolleId: string | undefined;
    expect(await beide()).toEqual(['OK', true]);

    // Offener Nachtrag: Ergebnis der Nachkontrolle offen; entfallen berichtigt er nichts (N6).
    w.stelle('2026-02-19T09:00:00Z');
    const nachtrag = await im(w, hbVon(w), (ctx) =>
      D.legeNachtragAn(ctx, {
        mandantId: w.mandant,
        durchfuehrungId: nk.durchfuehrungId,
        begruendung: 'Die Saldenliste wurde nach dem Abschluss berichtigt.',
      }),
    );
    expect(await beide()).toEqual(['MIT_BEFUND', false]);
    const ziel = { mandantId: w.mandant, durchfuehrungId: nachtrag.durchfuehrungId };
    w.stelle('2026-02-20T09:00:00Z');
    await im(w, hbVon(w), (ctx) =>
      D.beantrageEntfallen(ctx, { ...ziel, begruendung: BEGRUENDUNG }),
    );
    await im(w, btVon(w), (ctx) => gibFrei(ctx, ziel));
    expect(await beide()).toEqual(['OK', true]);

    // Eine spätere Maßnahme überholt die Nachkontrolle.
    w.stelle('2026-02-23T09:00:00Z');
    const zweite = await massnahme(feststellungId, '2026-03-10');
    expect(await beide()).toEqual(['MIT_BEFUND', false]);
    expect(await beide('2026-02-19')).toEqual(['MIT_BEFUND', false]);
    expect(await beide('2026-02-21')).toEqual(['OK', true]);

    // Eine neue Nachkontrolle ersetzt die Verknüpfung nur ab ihrer Anlage (N1).
    w.stelle('2026-03-02T09:00:00Z');
    await erledige(zweite.id);
    const neue = await im(w, hbVon(w), (ctx) =>
      F.legeNachkontrolleAn(ctx, {
        mandantId: w.mandant,
        feststellungId,
        kontrolleId,
        faelligAm: '2026-03-20',
      }),
    );
    expect(await beide()).toEqual(['MIT_BEFUND', false]);
    expect(nachkontrolleId).toBe(neue.durchfuehrungId);
    for (const [stand, erwartet] of [
      ['2026-02-19', ['MIT_BEFUND', false]],
      ['2026-02-21', ['OK', true]],
      ['2026-02-25', ['MIT_BEFUND', false]],
    ] as const) {
      expect(await beide(stand)).toEqual(erwartet);
      expect(nachkontrolleId).toBe(nk.durchfuehrungId);
    }
  }, 60_000);

  it('nach dem Wechsel vom Turnus zur Prüfung bei Anlass zählt die jüngste Prüfung', async () => {
    await monat('Januar 2026', '2026-02-03T09:00:00Z', 'OHNE_BEFUND');
    const ohneBefund = await sicht();
    await monat('Februar 2026', '2026-03-03T09:00:00Z', 'MIT_BEFUND');
    // Mit Turnus löst eine Zusatzkontrolle den Befund nicht ab.
    await ausAnlass('Anlass März', '2026-03-05', 'OHNE_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });

    w.stelle('2026-03-10T09:00:00Z');
    await wechsleZuAnlass();
    expect(await sicht()).toEqual(ohneBefund);
    await ausAnlass('Anlass April', '2026-04-07', 'MIT_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
    await ausAnlass('Anlass Mai', '2026-05-12', 'OHNE_BEFUND');
    expect(await sicht()).toEqual(ohneBefund);
    // Im Rückblick gelten der damalige Turnus und die damals jüngste Prüfung (Stichtage vor der
    // Fälligkeit des entfernten März: Audit-Zeitstempel sind echte Zeit).
    expect(await sicht('2026-03-08')).toMatchObject({ betrieb: 'MIT_BEFUND' });
    expect(await sicht('2026-03-12')).toMatchObject({ betrieb: 'OK' });
    expect(await sicht('2026-04-15')).toMatchObject({ betrieb: 'MIT_BEFUND' });
  }, 60_000);

  it('… die Nachkontrolle zum abgelösten Befund zählt nur, solange sie gilt', async () => {
    const januar = await monat('Januar 2026', '2026-02-03T09:00:00Z', 'MIT_BEFUND');
    const feststellungId = januar.feststellung!.id;
    w.stelle('2026-02-04T09:00:00Z');
    await wechsleZuAnlass();
    const nk = await nachkontrolle(feststellungId, '2026-02');
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND' });
    await schliesseAb(w, nk.durchfuehrungId, 'OHNE_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'OK' });

    // Durch eine spätere Maßnahme überholt, danach durch eine neue ersetzt.
    w.stelle('2026-02-23T09:00:00Z');
    const zweite = await massnahme(feststellungId, '2026-03-10');
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
    w.stelle('2026-03-02T09:00:00Z');
    await erledige(zweite.id);
    const neue = await im(w, hbVon(w), (ctx) =>
      F.legeNachkontrolleAn(ctx, {
        mandantId: w.mandant,
        feststellungId,
        kontrolleId,
        faelligAm: '2026-03-20',
      }),
    );
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
    await schliesseAb(w, neue.durchfuehrungId, 'OHNE_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'OK' });
  }, 60_000);

  it('… auch wenn die Feststellung, zu der sie gehört, verworfen ist', async () => {
    await monat('Januar 2026', '2026-02-03T09:00:00Z', 'MIT_BEFUND');
    const januar = await durchfuehrungId(w, CODE, 'Januar 2026');
    w.stelle('2026-02-04T09:00:00Z');
    await wechsleZuAnlass();
    const zweite = await im(w, btVon(w), (ctx) =>
      F.erfasseFeststellung(ctx, {
        mandantId: w.mandant,
        quelle: 'KONTROLLE',
        quelleText: 'Kontrolle',
        durchfuehrungId: januar,
        titel: 'Zweite Feststellung zum Januar',
        sachverhalt: 'Ein weiterer Sachverhalt aus derselben Durchführung.',
        klasse: 'HINWEIS',
        schwere: 'GERING',
        auswirkung: 'NEIN',
      }),
    );
    const nk = await nachkontrolle(zweite.id, '2026-02');
    await schliesseAb(w, nk.durchfuehrungId, 'OHNE_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
    const ziel = { mandantId: w.mandant, feststellungId: zweite.id };
    await im(w, hbVon(w), (ctx) =>
      F.beantrageFeststellungVerwerfen(ctx, { ...ziel, begruendung: BEGRUENDUNG }),
    );
    const { verwerfenAntragId: antragId, auswirkung } = await lies(w, (tx) =>
      tx.feststellung.findUniqueOrThrow({ where: { id: zweite.id } }),
    );
    await im(w, btVon(w), (ctx) =>
      F.bestaetigeFeststellungVerwerfen(ctx, { ...ziel, antragId: antragId!, auswirkung }),
    );
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
  }, 60_000);

  it('… und ein danach festgestellter Befund eines älteren Anlasses bleibt sichtbar', async () => {
    await monat('Januar 2026', '2026-02-03T09:00:00Z', 'OHNE_BEFUND');
    w.stelle('2026-02-10T09:00:00Z');
    await wechsleZuAnlass();
    w.stelle('2026-03-02T09:00:00Z');
    const aelterer = await legeAnlassAn('Anlass A', '2026-03-31');
    await ausAnlass('Anlass B', '2026-03-16', 'OHNE_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'OK' });
    w.stelle('2026-03-25T09:00:00Z');
    await schliesseAb(w, aelterer.id, 'MIT_BEFUND', [risikoId]);
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
    await ausAnlass('Anlass C', '2026-04-07', 'OHNE_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'OK' });
  }, 60_000);

  it('… ebenso der einer älteren planmäßigen, die beim Wechsel schon begonnen war', async () => {
    const januar = await durchfuehrungId(w, CODE, 'Januar 2026');
    w.stelle('2026-02-03T09:00:00Z');
    await im(w, hbVon(w), (ctx) =>
      D.beginneDurchfuehrung(ctx, { mandantId: w.mandant, durchfuehrungId: januar }),
    );
    await monat('Februar 2026', '2026-03-03T09:00:00Z', 'OHNE_BEFUND');
    w.stelle('2026-03-10T09:00:00Z');
    await wechsleZuAnlass();
    await ausAnlass('Anlass März', '2026-03-16', 'OHNE_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'OK' });
    w.stelle('2026-03-20T09:00:00Z');
    await schliesseAb(w, januar, 'MIT_BEFUND', [risikoId]);
    expect(await sicht()).toMatchObject({ betrieb: 'MIT_BEFUND', netto: 'KRITISCH' });
    await ausAnlass('Anlass April', '2026-04-07', 'OHNE_BEFUND');
    expect(await sicht()).toMatchObject({ betrieb: 'OK' });
  }, 60_000);
});
