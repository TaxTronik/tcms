import { describe, expect, it } from 'vitest';
import { beschreibungZumStand, reviewVorher, zielFreigabeZumStand } from './rueckrechnung-programm';

const ende = new Date('2026-10-15T21:59:59.999Z');
const ALT = new Date('2026-03-07T09:00:00Z');
const NEU = new Date('2026-10-20T09:00:00Z');

describe('Freigabe eines Ziels zum Stichtag (rein)', () => {
  const ziel = { id: 'z1', freigabe: 'FREIGEGEBEN' as const, freigegebenVon: 'gv' };
  const angefordert = (ziele?: string[]) => [
    { aktion: 'tcms.ziele.freigabe_angefordert', objektId: 'tb', detail: ziele ? { ziele } : {} },
  ];
  const offen = { freigegebenAm: null, freigegebenVon: null };

  it('gilt nur mit Freigabe bis zum Stichtag, sonst ausstehend', () => {
    expect(zielFreigabeZumStand({ ...ziel, freigegebenAm: ALT }, [], ende)).toEqual({
      freigabe: 'FREIGEGEBEN',
      freigegebenAm: ALT,
      freigegebenVon: 'gv',
    });
    const spaeter = { ...ziel, freigegebenAm: NEU };
    expect(zielFreigabeZumStand(spaeter, [], ende)).toEqual({ freigabe: 'AUSSTEHEND', ...offen });
  });

  it('ist vor der Anforderung ein Entwurf, auch ohne Angabe der Ziele (Altbestand)', () => {
    const spaeter = { ...ziel, freigegebenAm: NEU };
    for (const eintraege of [angefordert(), angefordert(['z1'])])
      expect(zielFreigabeZumStand(spaeter, eintraege, ende)).toEqual({
        freigabe: 'ENTWURF',
        ...offen,
      });
    expect(zielFreigabeZumStand(spaeter, angefordert(['z2']), ende).freigabe).toBe('AUSSTEHEND');
    // Eine spätere Anforderung für andere Ziele berührt freigegebene nicht.
    expect(
      zielFreigabeZumStand({ ...ziel, freigegebenAm: ALT }, angefordert(), ende).freigabe,
    ).toBe('FREIGEGEBEN');
    const entwurf = { id: 'z1', freigabe: 'ENTWURF' as const, ...offen };
    expect(zielFreigabeZumStand(entwurf, [], ende)).toEqual({ freigabe: 'ENTWURF', ...offen });
  });
});

describe('Beschreibungsversion zum Stichtag (rein)', () => {
  const LEER = {
    reviewAngefordertVon: null,
    reviewAngefordertAm: null,
    reviewVon: null,
    reviewAm: null,
    freigabeAngefordertAm: null,
    freigegebenVon: null,
    freigegebenAm: null,
  };
  const version = (x: Partial<Parameters<typeof beschreibungZumStand>[0]> = {}) => ({
    id: 'v1',
    createdAt: ALT,
    status: 'ENTWURF' as const,
    ...LEER,
    ...x,
  });
  const spaeter = (aktion: string, detail = {}) => ({
    aktion: `tcms.beschreibung.${aktion}`,
    objektId: 'v1',
    detail,
  });
  const davor = (aktion: string, actorId: string, at = ALT) => ({
    ...spaeter(aktion),
    actorId,
    at,
  });
  const stand = (
    v: ReturnType<typeof version>,
    danach: ReturnType<typeof spaeter>[] = [],
    frueher: ReturnType<typeof davor>[] = [],
    alle = [v],
  ) => beschreibungZumStand(v, alle, danach, frueher, ende);
  const inReview = {
    ...LEER,
    status: 'KANZLEI_REVIEW',
    reviewAngefordertVon: 'hb',
    reviewAngefordertAm: ALT,
  };

  it('eine später zurückgewiesene Review läuft am Stichtag noch', () => {
    const detail = {
      review: reviewVorher({ ...LEER, reviewAngefordertVon: 'hb', reviewAngefordertAm: ALT }),
    };
    const zurueck = spaeter('review_zurueckgewiesen', detail);
    expect(stand(version(), [zurueck])).toEqual(inReview);
    // Erneut eingereicht: Die Zeile nennt nur die neue Einreichung.
    const erneut = version({
      status: 'KANZLEI_REVIEW',
      reviewAngefordertVon: 'neu',
      reviewAngefordertAm: NEU,
    });
    expect(stand(erneut, [zurueck, spaeter('review_angefordert')])).toEqual(inReview);
    expect(stand(erneut, [spaeter('review_angefordert')])).toEqual({ ...LEER, status: 'ENTWURF' });
    // Der Abschluss nach dem Stichtag zählt nicht, auch wenn das Detail ihn nennt.
    const abgeschlossen = reviewVorher({
      reviewAngefordertVon: 'hb',
      reviewAngefordertAm: ALT,
      reviewVon: 'bt',
      reviewAm: NEU,
    });
    expect(
      stand(version(), [spaeter('review_zurueckgewiesen', { review: abgeschlossen })]),
    ).toEqual(inReview);
  });

  it('Altbestand: Personen aus den Einträgen bis zum Stichtag, sonst unbekannt in Review', () => {
    const zurueck = [spaeter('review_zurueckgewiesen')];
    expect(stand(version(), zurueck, [davor('review_angefordert', 'hb')])).toEqual(inReview);
    expect(
      stand(version(), zurueck, [
        davor('review_angefordert', 'hb'),
        davor('review_abgeschlossen', 'bt'),
      ]),
    ).toEqual({ ...inReview, reviewVon: 'bt', reviewAm: ALT });
    expect(stand(version(), zurueck)).toEqual({ ...LEER, status: 'KANZLEI_REVIEW' });
  });

  it('Ablösung: durch eine neuere Freigabe bzw. zurückgezogene Anforderung bis zum Stichtag', () => {
    const v = version({ status: 'ABGELOEST', freigabeAngefordertAm: ALT });
    expect(stand(v).status).toBe('ABGELOEST');
    expect(stand(v, [spaeter('freigabe_zurueckgezogen')]).status).toBe('BEIM_MANDANTEN');
    const frei = version({
      status: 'ABGELOEST',
      freigabeAngefordertAm: ALT,
      freigegebenVon: 'gv',
      freigegebenAm: ALT,
    });
    const neuere = (freigegebenAm: Date) =>
      version({ id: 'v2', createdAt: new Date(ALT.getTime() + 1), freigegebenAm });
    expect(stand(frei, [], [], [frei, neuere(NEU)])).toMatchObject({
      status: 'FREIGEGEBEN',
      freigegebenVon: 'gv',
    });
    expect(stand(frei, [], [], [frei, neuere(ALT)]).status).toBe('ABGELOEST');
    const spaeterFrei = version({
      status: 'FREIGEGEBEN',
      freigegebenVon: 'gv',
      freigegebenAm: NEU,
    });
    expect(stand(spaeterFrei)).toEqual({ ...LEER, status: 'ENTWURF' });
  });
});
