// =============================================================================
// Kontexte der mandantenübergreifenden Listen gegen PostgreSQL (DB_TESTS=1,
// Demo-Seed): Der schlanke Lader liefert je Mandant dieselben Werte wie der
// vollständige Kontext – für den Seed und für viele verschiedene Mandanten aus
// fester Saat, für Personen mit und ohne Zugang zu vertraulichen Feststellungen.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { Akteur, MandantenListe } from '@tcms/contract';
import { mitTenant, Prisma } from '@tcms/db';
import { tageZwischen } from '@tcms/domain';
import { DEMO_IDS, DEMO_MANDANTEN } from '@tcms/db/demo';
import { ladeArbeitskorb } from '../bereiche/lesepfade/arbeitskorb';
import { im, kanzlei, kontakt } from '../bereiche/lesepfade/testhilfen';
import {
  jeAufgabenKontext,
  jeUeberblickKontext,
  type AufgabenKontext,
  type KontextZugang,
  type UeberblickKontext,
} from './kontext-ueberblick';
import { ladeKontext, type TcmsKontext } from './tcms-kontext';
import {
  HEUTE,
  legeMandantenAn,
  legeNachkontrollLagenAn,
  NACHKONTROLL_LAGEN,
  type ZufallsTenant,
} from './ueberblick-testhilfe';

const AKTIV = process.env['DB_TESTS'] === '1';
const FRIST_MS = 120_000;

const nur = <T, K extends keyof T>(x: T, ...felder: K[]): Pick<T, K> =>
  Object.fromEntries(felder.map((f) => [f, x[f]])) as Pick<T, K>;

/** Genau die Felder von `UeberblickKontext` aus einem Kontext. */
function ueberblick(k: UeberblickKontext): UeberblickKontext {
  return {
    ...nur(k, 'mandant', 'appetit', 'aktivePhase', 'prueflast'),
    programm:
      k.programm &&
      nur(k.programm, 'id', 'status', 'paketVersion', 'version1Am', 'wirksamAb', 'wirksamBis'),
    teilbereich: k.teilbereich && nur(k.teilbereich, 'name'),
    zeitraum: k.zeitraum && nur(k.zeitraum, 'monat', 'monate'),
    risiken: k.risiken.map((r) => nur(r, 'id', 'code', 'ueberAppetit')),
    durchfuehrungen: k.durchfuehrungen.map((d) =>
      nur(d, 'id', 'code', 'titel', 'periodeLabel', 'anlass', 'faelligAm', 'anzeige'),
    ),
    feststellungen: k.feststellungen.map((f) =>
      f.maskiert ? f : nur(f, 'maskiert', 'id', 'status', 'schwere', 'p153Offen'),
    ),
    ereignisse: k.ereignisse.filter((e) => e.status === 'NEU').map((e) => nur(e, 'id', 'status')),
  };
}

const FERTIG: readonly string[] = ['OHNE_BEFUND', 'MIT_BEFUND', 'ENTFALLEN'];

/** Genau die Felder und Zeilen von `AufgabenKontext` aus einem Kontext. */
function aufgaben(k: AufgabenKontext): AufgabenKontext {
  return {
    mandant: k.mandant,
    programm: k.programm && nur(k.programm, 'id'),
    risiken: k.risiken.map((r) => ({
      ...nur(r, 'id', 'code', 'titel', 'freigabe', 'freigabeEingereichtVon'),
      uebersteuerungen: r.uebersteuerungen.map((u) => ({ ...u, ueberholt: undefined })),
    })),
    kontrollen: k.kontrollen.map((x) =>
      nur(
        x,
        'id',
        'code',
        'titel',
        'standId',
        'version',
        'partei',
        'durchfuehrendId',
        'vertretungId',
        'gegenzeichnerId',
        'gegenzeichnungMandant',
        'abweichung',
        'ableitung',
      ),
    ),
    durchfuehrungen: k.durchfuehrungen
      .filter(
        (d) =>
          !FERTIG.includes(d.anzeige) &&
          (d.anzeige !== 'GEPLANT' || tageZwischen(HEUTE, d.faelligAm) <= 14),
      )
      .map((d) =>
        nur(
          d,
          'id',
          'kontrolleId',
          'code',
          'titel',
          'periodeLabel',
          'periodeBis',
          'faelligAm',
          'status',
          'anzeige',
          'anlass',
          'durchfuehrendId',
          'durchgefuehrtVon',
          'mandantBestaetigtVon',
          'eingereichtAm',
          'mindestNachweise',
          'schluessel',
        ),
      ),
    feststellungen: k.feststellungen.map((f) =>
      f.maskiert
        ? f
        : nur(
            f,
            'maskiert',
            'id',
            'nummer',
            'titel',
            'schwere',
            'auswirkung',
            'vertraulich',
            'erfasstAm',
            'p153Offen',
          ),
    ),
    ereignisse: k.ereignisse
      .filter((e) => e.status === 'NEU')
      .map((e) =>
        nur(e, 'id', 'nummer', 'typ', 'titel', 'quelle', 'gemeldetVon', 'gemeldetAm', 'status'),
      ),
    beschreibungen: k.beschreibungen.map((b) =>
      nur(b, 'id', 'nummer', 'status', 'reviewAngefordertVon', 'reviewAngefordertAm'),
    ),
  };
}

const proMandant = <T extends { mandant: { id: string } }>(liste: readonly T[]) =>
  new Map(liste.map((k) => [k.mandant.id, k]));

/** Vergleicht beide Lader mit `ladeKontext` und liefert die vollständigen Kontexte. */
async function vergleiche(
  akteur: Akteur,
  zugaenge: readonly KontextZugang[],
  blockGroesse?: number,
): Promise<TcmsKontext[]> {
  const voll: TcmsKontext[] = [];
  for (const z of zugaenge)
    voll.push(await im(z.akteur, (ctx) => ladeKontext(ctx, { mandantId: z.mandantId })));
  const a: UeberblickKontext[] = [];
  const b: AufgabenKontext[] = [];
  await im(akteur, async (ctx) => {
    await jeUeberblickKontext(ctx, zugaenge, (k) => a.push(ueberblick(k)), { blockGroesse });
    await jeAufgabenKontext(ctx, zugaenge, (k) => b.push(aufgaben(k)), { blockGroesse });
  });
  expect(a).toHaveLength(voll.length);
  expect(b).toHaveLength(voll.length);
  const jeA = proMandant(a);
  const jeB = proMandant(b);
  for (const k of voll) {
    expect(jeA.get(k.mandant.id)).toEqual(ueberblick(k));
    expect(jeB.get(k.mandant.id)).toEqual(aufgaben(k));
  }
  return voll;
}

describe.skipIf(!AKTIV)('Kontexte der mandantenübergreifenden Listen', () => {
  const leitung = kanzlei(DEMO_IDS.anna, null, { admin: true });
  const demo = DEMO_MANDANTEN.map((m) => ({
    mandantId: m.id,
    akteur: kanzlei(DEMO_IDS.anna, m.id, { bt: true, zustaendig: true }),
  }));

  it(
    'Demo-Seed: dieselben Werte wie der vollständige Kontext, auch über Blockgrenzen',
    async () => {
      await vergleiche(leitung, demo, 2);
    },
    FRIST_MS,
  );

  it('ohne Leserecht und unbekannte Mandanten entfallen', async () => {
    const zugaenge = [
      // Bezug auf einen anderen Mandanten als den angefragten: kein Leserecht.
      { mandantId: DEMO_IDS.outdoor, akteur: kanzlei(DEMO_IDS.anna, DEMO_IDS.wohnen) },
      { mandantId: randomUUID(), akteur: kanzlei(DEMO_IDS.anna, null) },
      { mandantId: DEMO_IDS.manufaktur, akteur: kontakt(DEMO_IDS.jana, DEMO_IDS.outdoor) },
      { mandantId: DEMO_IDS.wohnen, akteur: kanzlei(DEMO_IDS.anna, DEMO_IDS.wohnen) },
    ];
    for (const je of [jeUeberblickKontext, jeAufgabenKontext]) {
      const liste: string[] = [];
      await im(leitung, (ctx) => je(ctx, zugaenge, (k) => liste.push(k.mandant.id)));
      expect(liste).toEqual([DEMO_IDS.wohnen]);
    }
  });

  it('endet nach einem Fehler des Aufrufers erst mit der laufenden Abfrage', async () => {
    const fehler = new Error('Abbruch im Aufrufer');
    const aufruf = im(leitung, (ctx) =>
      jeUeberblickKontext(
        ctx,
        demo,
        () => {
          throw fehler;
        },
        { blockGroesse: 1 },
      ),
    );
    await expect(aufruf).rejects.toBe(fehler);
  });

  it('bricht vor dem nächsten Block ab, wenn niemand mehr auf das Ergebnis wartet', async () => {
    const abbruch = new AbortController();
    const grund = new Error('Aufrufer weg');
    const gelesen: string[] = [];
    const aufruf = im(leitung, (ctx) =>
      jeUeberblickKontext(
        { ...ctx, abbruch: abbruch.signal },
        demo,
        (k) => {
          gelesen.push(k.mandant.id);
          abbruch.abort(grund);
        },
        { blockGroesse: 1 },
      ),
    );
    await expect(aufruf).rejects.toBe(grund);
    expect(gelesen).toHaveLength(1);
  });

  it(
    'Nachkontrollen und Nachträge bestimmen, ob ein Risiko über dem Appetit liegt',
    async () => {
      const { tenant, mandanten } = await legeNachkontrollLagenAn();
      const wer = { tenantId: tenant, admin: true };
      const ich = randomUUID();
      const zugaenge = mandanten.map((id) => ({ mandantId: id, akteur: kanzlei(ich, id, wer) }));
      const kopf = kanzlei(ich, null, wer);
      await vergleiche(kopf, zugaenge);
      const schlank = new Map<string, boolean[]>();
      await im(kopf, (ctx) =>
        jeUeberblickKontext(ctx, zugaenge, (k) => {
          schlank.set(
            k.mandant.id,
            k.risiken.map((r) => r.ueberAppetit),
          );
        }),
      );
      expect(
        NACHKONTROLL_LAGEN.map(({ lage }, i) => ({ lage, ueber: schlank.get(mandanten[i]!) })),
      ).toEqual(
        NACHKONTROLL_LAGEN.map(({ lage, ueberAppetit }) => ({ lage, ueber: [ueberAppetit] })),
      );
    },
    FRIST_MS,
  );

  it(
    'Kontrollen ohne Schritte sind eine Lücke, gespeichert als leere Liste oder als JSON-null',
    async () => {
      const { tenant, mandanten } = await legeMandantenAn(12, 3);
      const wer = { tenantId: tenant, admin: true };
      const ich = randomUUID();
      const zugaenge = mandanten.map((id) => ({ mandantId: id, akteur: kanzlei(ich, id, wer) }));
      const nachPhase3 = async () =>
        (await vergleiche(kanzlei(ich, null, wer), zugaenge)).filter(
          (k) => k.kontrollen.length > 0 && k.aktivePhase > 3,
        ).length;
      expect(await nachPhase3()).toBeGreaterThan(0);
      for (const schritte of [[], Prisma.JsonNull]) {
        await mitTenant(tenant, (tx) => tx.kontrolleStand.updateMany({ data: { schritte } }));
        expect(await nachPhase3()).toBe(0);
      }
    },
    FRIST_MS,
  );

  describe('viele verschiedene Mandanten aus fester Saat', () => {
    let t: ZufallsTenant;
    beforeAll(async () => {
      t = await legeMandantenAn(60, 20261222);
    }, FRIST_MS);

    it.each(['Kanzleileitung', 'beteiligte Personen ohne Leitung'])(
      'dieselben Werte wie der vollständige Kontext: %s',
      async (wer) => {
        const leitet = wer === 'Kanzleileitung';
        const person = (i: number) => t.personen[i % t.personen.length]!;
        const zugaenge = t.mandanten.map((id, i) => ({
          mandantId: id,
          akteur: kanzlei(person(i), id, {
            tenantId: t.tenant,
            admin: leitet,
            bt: i % 2 === 0,
            zustaendig: i % 5 === 0,
            hb: i % 7 === 0,
          }),
        }));
        const voll = await vergleiche(
          kanzlei(person(0), null, { tenantId: t.tenant, admin: leitet }),
          zugaenge,
          25,
        );
        // Die Saat deckt ab, worin sich die Mandanten unterscheiden können.
        const d = voll.flatMap((k) => k.durchfuehrungen);
        const kontrollen = voll.flatMap((k) => k.kontrollen);
        const uebersteuerungen = voll.flatMap((k) => k.risiken.flatMap((r) => r.uebersteuerungen));
        expect({
          ohneProgramm: voll.some((k) => !k.programm),
          einrichtung: voll.some((k) => k.programm && !k.programm.version1Am),
          maskiert: voll.some((k) => k.feststellungen.some((f) => f.maskiert)),
          vertraulichLesbar: voll.some((k) =>
            k.feststellungen.some((f) => !f.maskiert && f.vertraulich),
          ),
          p153Offen: voll.some((k) => k.feststellungen.some((f) => !f.maskiert && f.p153Offen)),
          anzeigen: new Set(d.map((x) => x.anzeige)).size,
          ausserplanmaessig: d.some((x) => x.ausserplanmaessig),
          betrieb: new Set(kontrollen.map((k) => k.betrieb)).size,
          turnusVerstrichen: kontrollen.some((k) => k.turnusVerstrichenSeit),
          abweichungOffen: kontrollen.some((k) => k.abweichung && !k.abweichung.freigegebenVon),
          vorschlagOffen: voll.some((k) =>
            k.vorschlaege.some((v) => v.entscheidung === 'VORGESCHLAGEN'),
          ),
          ueberholt: uebersteuerungen.some((u) => u.ueberholt),
          beantragt: uebersteuerungen.some((u) => u.status === 'BEANTRAGT'),
          ueberAppetit: voll.some((k) => k.risiken.some((r) => r.ueberAppetit)),
          nichtAktiv: voll.some((k) => k.ausgeblendet > 0),
          phasen: new Set(voll.map((k) => k.aktivePhase)).size > 3,
        }).toEqual({
          ohneProgramm: true,
          einrichtung: true,
          maskiert: !leitet,
          vertraulichLesbar: true,
          p153Offen: true,
          anzeigen: 9,
          ausserplanmaessig: true,
          betrieb: 4,
          turnusVerstrichen: true,
          abweichungOffen: true,
          vorschlagOffen: true,
          ueberholt: true,
          beantragt: true,
          ueberAppetit: true,
          nichtAktiv: true,
          phasen: true,
        });
      },
      FRIST_MS,
    );

    it(
      'je Mandant einmal: Ein doppelter Eintrag zählt mit dem ersten Akteur',
      async () => {
        const wer = { tenantId: t.tenant };
        const kopf = kanzlei(randomUUID(), null, { ...wer, admin: true });
        const fremde = t.mandanten.map((id) => ({
          mandantId: id,
          akteur: kanzlei(randomUUID(), id, wer),
        }));
        const doppelt = t.mandanten.map((id) => ({ mandantId: id.toUpperCase(), akteur: kopf }));
        const ids: string[] = [];
        let maskiert = 0;
        await im(kopf, (ctx) =>
          jeAufgabenKontext(ctx, [...fremde, ...doppelt], (k, akteur) => {
            ids.push(k.mandant.id);
            expect(akteur.id).toBe(fremde.find((f) => f.mandantId === k.mandant.id)!.akteur.id);
            expect(k.feststellungen.some((f) => !f.maskiert && f.vertraulich)).toBe(false);
            maskiert += k.feststellungen.filter((f) => f.maskiert).length;
          }),
        );
        expect(ids.sort()).toEqual([...t.mandanten].sort());
        expect(maskiert).toBeGreaterThan(0);
      },
      FRIST_MS,
    );

    it(
      'Arbeitskorb: genau die eigenen offenen und bald fälligen Durchführungen',
      async () => {
        const ich = t.personen[0]!;
        const akteur = kanzlei(ich, null, { tenantId: t.tenant, admin: true, bt: true });
        const liste: MandantenListe = { mandantIds: t.mandanten, bt: t.mandanten };
        const korb = await im(akteur, (ctx) => ladeArbeitskorb(ctx, liste));
        const erwartet = new Map<string, number>();
        for (const id of t.mandanten) {
          const k = await im(
            kanzlei(ich, id, { tenantId: t.tenant, admin: true, bt: true, zustaendig: true }),
            (ctx) => ladeKontext(ctx, { mandantId: id }),
          );
          for (const d of k.durchfuehrungen) {
            const eigene = (d.durchgefuehrtVon ?? d.durchfuehrendId) === ich;
            const jetzt = ['FAELLIG', 'UEBERFAELLIG', 'IN_DURCHFUEHRUNG', 'ZURUECKGEWIESEN'];
            const bald = d.anzeige === 'GEPLANT' && tageZwischen(HEUTE, d.faelligAm) <= 14;
            if (eigene && (jetzt.includes(d.anzeige) || bald)) erwartet.set(d.id, d.nachweise);
          }
        }
        expect(erwartet.size).toBeGreaterThan(20);
        expect(korb.durchfuehrungen.some((d) => d.anzeige === 'GEPLANT')).toBe(true);
        expect(new Map(korb.durchfuehrungen.map((d) => [d.id, d.nachweise]))).toEqual(erwartet);
        expect(korb.gegenzeichnungen.length).toBeGreaterThan(0);
        expect(korb.vierAugen.length).toBeGreaterThan(0);
        expect(korb.p153.length).toBeGreaterThan(0);
      },
      FRIST_MS,
    );
  });
});
