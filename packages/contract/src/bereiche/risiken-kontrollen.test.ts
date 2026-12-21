// =============================================================================
// Vertrag „risiken-kontrollen“: Inventar freigeben mit gesehenem Stand
// (Befund 20) und Übersteuerung aufheben (Befund 4) – Eingaben strikt,
// Begründung ≥ 30 Zeichen; Antworten mit Aufhebung und Kennzeichen „überholt“;
// Registereinträge.
// =============================================================================

import { describe, expect, it } from 'vitest';
import { ENDPUNKTE } from '../endpunkte';
import {
  AbweichungEntscheidenBodySchema,
  AbweichungEntscheidenSchema,
  RisikenFreigabeSchrittBodySchema,
  RisikenFreigebenBodySchema,
  RisikenFreigebenSchema,
  RisikoAblehnenBodySchema,
  UebersteuerungAufgehobenSchema,
  UebersteuerungAufhebenBodySchema,
  UebersteuerungAufhebenSchema,
  UebersteuerungEintragSchema,
  UebersteuerungEntscheidenBodySchema,
  UebersteuerungEntscheidenSchema,
  WirksamkeitszeitraumFortsetzenBodySchema,
} from './risiken-kontrollen';

const BEGRUENDUNG = 'Begründung mit ausreichend vielen Zeichen für die Prüfung.';
const MANDANT = '0b5f0c1e-8f9a-4a39-9d0e-6d3c3c1f2a10';

describe('Inventar freigeben mit gesehenem Stand (Befund 20)', () => {
  it('je Risiko risikoId und standId, ohne Dubletten; Einreichen bleibt bei risikoIds', () => {
    const ok = {
      risiken: [
        { risikoId: 'r1', standId: 's1' },
        { risikoId: 'r2', standId: 's2' },
      ],
    };
    expect(RisikenFreigebenBodySchema.safeParse(ok).success).toBe(true);
    expect(RisikenFreigebenSchema.safeParse({ mandantId: MANDANT, ...ok }).success).toBe(true);
    for (const body of [
      { risikoIds: ['r1'] },
      { risiken: [] },
      { risiken: [{ risikoId: 'r1' }] },
      { risiken: [{ risikoId: 'r1', standId: '../s' }] },
      { risiken: [{ risikoId: 'r1', standId: 's1', klasse: 'GERING' }] },
      {
        risiken: [
          { risikoId: 'r1', standId: 's1' },
          { risikoId: 'r1', standId: 's2' },
        ],
      },
      { ...ok, risikoIds: ['r1'] },
    ]) {
      expect(RisikenFreigebenBodySchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
    expect(ENDPUNKTE.risikenFreigeben.bodySchema).toBe(RisikenFreigebenBodySchema);
    expect(ENDPUNKTE.risikenFreigabeEinreichen.bodySchema).toBe(RisikenFreigabeSchrittBodySchema);
  });
});

describe('Über eine Frequenzabweichung entscheiden (Befund 18)', () => {
  it('nennt Kontrollstand und gesehene Mindestfrequenz', () => {
    const body = {
      standId: 's1',
      mindestBisher: { turnus: 'MONATLICH', anlass: false },
      entscheidung: 'FREIGEBEN',
    };
    const ziel = { mandantId: MANDANT, kontrolleId: 'k1' };
    expect(AbweichungEntscheidenBodySchema.safeParse(body).success).toBe(true);
    expect(AbweichungEntscheidenSchema.safeParse({ ...ziel, ...body }).success).toBe(true);
    for (const schlecht of [
      { ...body, mindestBisher: undefined },
      { ...body, mindestBisher: null },
      { ...body, mindestBisher: { turnus: 'MONATLICH' } },
      { ...body, mindestBisher: { turnus: 'WOECHENTLICH', anlass: false } },
      { ...body, mindestBisher: { turnus: 'MONATLICH', anlass: false, gt: 'FF' } },
      { ...body, entscheidung: 'ABLEHNEN' },
    ]) {
      const text = JSON.stringify(schlecht);
      expect(AbweichungEntscheidenBodySchema.safeParse(schlecht).success, text).toBe(false);
    }
    expect(ENDPUNKTE.frequenzAbweichungEntscheiden.bodySchema).toBe(
      AbweichungEntscheidenBodySchema,
    );
  });
});

describe('Übersteuerung aufheben', () => {
  it('Eingabe: nur Begründung (≥ 30 Zeichen), Mandant und Objekt-ID', () => {
    expect(UebersteuerungAufhebenBodySchema.safeParse({ begruendung: BEGRUENDUNG }).success).toBe(
      true,
    );
    expect(
      UebersteuerungAufhebenSchema.safeParse({
        mandantId: MANDANT,
        uebersteuerungId: 'cuid_123',
        begruendung: BEGRUENDUNG,
      }).success,
    ).toBe(true);
    for (const body of [
      {},
      { begruendung: 'zu kurz' },
      { begruendung: `${BEGRUENDUNG}\u0000` },
      { begruendung: BEGRUENDUNG, klasse: 'GERING' },
      { begruendung: BEGRUENDUNG, status: 'AUFGEHOBEN' },
    ]) {
      expect(UebersteuerungAufhebenBodySchema.safeParse(body).success, JSON.stringify(body)).toBe(
        false,
      );
    }
    for (const eingabe of [
      { mandantId: 'kein-uuid', uebersteuerungId: 'x', begruendung: BEGRUENDUNG },
      { mandantId: MANDANT, uebersteuerungId: '../x', begruendung: BEGRUENDUNG },
      { mandantId: MANDANT, begruendung: BEGRUENDUNG },
    ]) {
      expect(UebersteuerungAufhebenSchema.safeParse(eingabe).success).toBe(false);
    }
  });

  it('Antwort: Status nur AUFGEHOBEN, strikt', () => {
    const ok = { uebersteuerungId: 'u1', risikoId: 'r1', status: 'AUFGEHOBEN' };
    expect(UebersteuerungAufgehobenSchema.safeParse(ok).success).toBe(true);
    expect(UebersteuerungAufgehobenSchema.safeParse({ ...ok, status: 'FREIGEGEBEN' }).success).toBe(
      false,
    );
    expect(UebersteuerungAufgehobenSchema.safeParse({ ...ok, begruendung: 'x' }).success).toBe(
      false,
    );
  });

  it('Eintrag: Aufhebung und „überholt“ sind Pflichtfelder', () => {
    const eintrag = {
      id: 'u1',
      sicht: 'DESIGN',
      klasse: 'MITTEL',
      berechnet: 'HOCH',
      begruendung: BEGRUENDUNG,
      status: 'AUFGEHOBEN',
      beantragtVon: MANDANT,
      beantragtAm: '2026-11-17T08:00:00.000Z',
      entschiedenVon: MANDANT,
      entschiedenAm: '2026-11-17T09:00:00.000Z',
      aufgehobenVon: MANDANT,
      aufgehobenAm: '2026-11-17T10:00:00.000Z',
      ueberholt: false,
    };
    expect(UebersteuerungEintragSchema.safeParse(eintrag).success).toBe(true);
    const { ueberholt: _u, ...ohne } = eintrag;
    expect(UebersteuerungEintragSchema.safeParse(ohne).success).toBe(false);
    expect(UebersteuerungEintragSchema.safeParse({ ...eintrag, ueberholt: 'ja' }).success).toBe(
      false,
    );
  });

  it('Registereintrag: POST unter dem Mandanten, nur Kanzlei, Body-Schema', () => {
    const e = ENDPUNKTE.uebersteuerungAufheben;
    expect([e.methode, e.pfad]).toEqual([
      'POST',
      '/v1/mandanten/:mandantId/uebersteuerungen/:uebersteuerungId/aufheben',
    ]);
    expect(e.akteure).toEqual(['KANZLEI']);
    expect(e.bodySchema).toBe(UebersteuerungAufhebenBodySchema);
    expect(e.konflikte).toEqual([]);
  });
});

describe('Ablehnung braucht eine sichtbare Begründung', () => {
  const stand = { standId: 's1', mindestBisher: { turnus: 'QUARTALSWEISE', anlass: false } };
  it.each([
    ['Übersteuerung (Body)', UebersteuerungEntscheidenBodySchema, {}],
    [
      'Übersteuerung (Eingabe)',
      UebersteuerungEntscheidenSchema,
      { mandantId: MANDANT, uebersteuerungId: 'u1' },
    ],
    ['Frequenzabweichung (Body)', AbweichungEntscheidenBodySchema, stand],
    [
      'Frequenzabweichung (Eingabe)',
      AbweichungEntscheidenSchema,
      { mandantId: MANDANT, kontrolleId: 'k1', ...stand },
    ],
  ])('%s', (_name, schema, basis) => {
    const ok = (e: object) => schema.safeParse({ ...basis, ...e }).success;
    expect(ok({ entscheidung: 'ABLEHNEN', begruendung: BEGRUENDUNG })).toBe(true);
    expect(ok({ entscheidung: 'FREIGEBEN' })).toBe(true);
    for (const begruendung of [
      undefined,
      'zu kurz',
      '\u2800'.repeat(30),
      `a${'\u200b'.repeat(28)}b`,
    ]) {
      expect(ok({ entscheidung: 'ABLEHNEN', begruendung }), JSON.stringify(begruendung)).toBe(
        false,
      );
    }
  });
});

describe('Wirksamkeitszeitraum fortsetzen (Befund 19)', () => {
  it('nur mit gesehenem und neuem Ende als Kalendertag', () => {
    const ok = { bisher: '2027-03-31', wirksamBis: '2027-09-30' };
    const body = (x: unknown) => WirksamkeitszeitraumFortsetzenBodySchema.safeParse(x).success;
    expect(body(ok)).toBe(true);
    expect(body({ wirksamBis: ok.wirksamBis })).toBe(false);
    expect(body({ bisher: ok.bisher })).toBe(false);
    expect(body({ ...ok, wirksamBis: '2027-02-30' })).toBe(false);
    expect(body({ ...ok, bisher: '2027-03-31T00:00:00Z' })).toBe(false);
    expect(body({ ...ok, wirksamAb: '2026-04-01' })).toBe(false);
  });

  it('Registereintrag: POST unter dem Mandanten, nur Kanzlei, Body-Schema', () => {
    const e = ENDPUNKTE.wirksamkeitszeitraumFortsetzen;
    expect([e.methode, e.pfad]).toEqual([
      'POST',
      '/v1/mandanten/:mandantId/programm/wirksamkeitszeitraum/fortsetzen',
    ]);
    expect(e.akteure).toEqual(['KANZLEI']);
    expect(e.bodySchema).toBe(WirksamkeitszeitraumFortsetzenBodySchema);
  });
});

describe('Vorschlag nach Version 1 ablehnen (Befund 21)', () => {
  it('nur mit gesehenem Profilstand, Katalogcode und Begründung', () => {
    const ok = { profilStandId: 'p1', code: 'EC-UST-14', begruendung: BEGRUENDUNG };
    const body = (x: unknown) => RisikoAblehnenBodySchema.safeParse(x).success;
    expect(body(ok)).toBe(true);
    const { profilStandId: _s, ...ohne } = ok;
    expect(body(ohne)).toBe(false);
    expect(body({ ...ok, begruendung: 'zu kurz' })).toBe(false);
    expect(body({ ...ok, code: 'UST-14' })).toBe(false);
    expect(body({ ...ok, risikoId: 'r1' })).toBe(false);
  });

  it('Registereintrag: POST unter dem Mandanten, nur Kanzlei, Body-Schema', () => {
    const e = ENDPUNKTE.profilRisikoAblehnen;
    expect([e.methode, e.pfad]).toEqual([
      'POST',
      '/v1/mandanten/:mandantId/profil/risiko-ablehnen',
    ]);
    expect(e.akteure).toEqual(['KANZLEI']);
    expect(e.bodySchema).toBe(RisikoAblehnenBodySchema);
  });
});
