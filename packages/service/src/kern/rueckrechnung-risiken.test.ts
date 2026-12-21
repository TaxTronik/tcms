import { describe, expect, it } from 'vitest';
import type { FruehererEintrag, SpaeterEintrag } from './rueckrechnung';
import {
  freigabeVorher,
  risikoFreigabeZumStand,
  type RisikoFreigabe,
} from './rueckrechnung-risiken';

const ALT = new Date('2026-03-07T09:00:00Z');
const NEU = new Date('2026-10-20T09:00:00Z');
const e = (aktion: string, detail: Record<string, unknown> = {}): SpaeterEintrag => ({
  aktion,
  objektId: 'r',
  detail,
});
const f = (
  aktion: string,
  actorId: string,
  detail: Record<string, unknown> = {},
): FruehererEintrag => ({ ...e(aktion, detail), actorId, at: ALT });

describe('Freigabe eines Risikos zum Stichtag (rein)', () => {
  const damals: RisikoFreigabe = {
    freigabe: 'FREIGEGEBEN',
    freigabeEingereichtVon: 'hb',
    freigegebenVon: 'bt',
    freigegebenAm: ALT,
  };
  const heute: RisikoFreigabe = {
    freigabe: 'FREIGEGEBEN',
    freigabeEingereichtVon: 'neu',
    freigegebenVon: 'zwei',
    freigegebenAm: NEU,
  };
  const neuBewertet = e('tcms.risiko.neu_bewertet', {
    freigabe: { vorher: 'FREIGEGEBEN', nachher: 'BEWERTET' },
  });

  it('nimmt den genannten Stand vor dem ersten späteren Schritt, ohne Schritt die Zeile', () => {
    const erster = e('tcms.risiko.neu_bewertet', { freigabeVorher: freigabeVorher(damals) });
    expect(risikoFreigabeZumStand(heute, [erster, e('tcms.risiko.freigegeben')], [])).toEqual(
      damals,
    );
    expect(risikoFreigabeZumStand(heute, [], [])).toEqual(heute);
    // Eine bloße Bestätigung ändert die Freigabe nicht.
    expect(risikoFreigabeZumStand(heute, [e('tcms.risiko.bewertung_bestaetigt')], [])).toEqual(
      heute,
    );
  });

  it('Altbestand: Status aus dem Schritt, Personen nur aus Belegen bis zum Stichtag', () => {
    const schritte = [
      neuBewertet,
      e('tcms.risiko.zur_freigabe'),
      e('tcms.risiko.freigegeben', { eingereichtVon: 'neu' }),
    ];
    expect(
      risikoFreigabeZumStand(heute, schritte, [
        f('tcms.risiko.zur_freigabe', 'hb'),
        f('tcms.risiko.freigegeben', 'bt', { eingereichtVon: 'hb' }),
      ]),
    ).toEqual(damals);
    // Ohne Beleg unbekannt, nie die spätere Freigabe.
    expect(risikoFreigabeZumStand(heute, schritte, [])).toEqual({
      freigabe: 'FREIGEGEBEN',
      freigabeEingereichtVon: null,
      freigegebenVon: null,
      freigegebenAm: null,
    });
    // Ohne erneute Freigabe steht die letzte Freigabe noch in der Zeile.
    expect(
      risikoFreigabeZumStand(
        { ...damals, freigabe: 'BEWERTET', freigabeEingereichtVon: null },
        [neuBewertet],
        [],
      ),
    ).toEqual({ ...damals, freigabeEingereichtVon: null });
    // Der nächste Schritt mit vollständiger Angabe nennt sie ebenfalls.
    expect(
      risikoFreigabeZumStand(
        heute,
        [
          neuBewertet,
          e('tcms.risiko.zur_freigabe', {
            freigabeVorher: freigabeVorher({ ...damals, freigabe: 'BEWERTET' }),
          }),
          e('tcms.risiko.freigegeben'),
        ],
        [],
      ),
    ).toMatchObject({ freigabe: 'FREIGEGEBEN', freigegebenVon: 'bt', freigegebenAm: ALT });
  });

  it('Altbestand: offene Einreichung vor Freigabe und Zurückweisung, davor „bewertet“', () => {
    for (const aktion of ['tcms.risiko.freigegeben', 'tcms.risiko.zurueckgewiesen'])
      expect(
        risikoFreigabeZumStand(heute, [e(aktion, { eingereichtVon: 'hb' })], []),
      ).toMatchObject({ freigabe: 'ZUR_FREIGABE', freigabeEingereichtVon: 'hb' });
    expect(risikoFreigabeZumStand(heute, [e('tcms.risiko.zur_freigabe')], [])).toMatchObject({
      freigabe: 'BEWERTET',
      freigabeEingereichtVon: null,
    });
  });
});
