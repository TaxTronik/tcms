import { describe, expect, it } from 'vitest';
import {
  betriebsStand,
  ereignisErledigt,
  naechsterFeststellungsschritt,
  p153Abschliessend,
  p153Offen,
  statusAm,
  turnusVerstrichenSeit,
  utc,
  type Turnus,
} from '../index';

const basis = {
  periodeVon: utc(2026, 9, 1),
  periodeBis: utc(2026, 9, 30),
  faelligAm: utc(2026, 10, 10),
  zurueckgewiesenAm: null,
};

const planmaessig = {
  ausserplanmaessig: false,
  nachkontrollen: [],
  eigeneNachkontrollen: [],
  gegengezeichnetVon: 'pruefer',
};
/** Plan einer monatlichen Kontrolle, deren Turnus nicht verstrichen ist. */
const MONATLICH = { turnus: 'MONATLICH', verstrichen: false } as const;

describe('Abgeleiteter Status einer Durchführung', () => {
  it('geplant → fällig → überfällig nach Datum', () => {
    const d = { ...basis, status: 'GEPLANT' as const };
    expect(statusAm(d, utc(2026, 9, 15))).toBe('GEPLANT');
    expect(statusAm(d, utc(2026, 9, 30))).toBe('FAELLIG');
    expect(statusAm(d, utc(2026, 10, 10))).toBe('FAELLIG');
    expect(statusAm(d, utc(2026, 10, 11))).toBe('UEBERFAELLIG');
  });

  it('eingereicht ist nicht überfällig, auch nach Fälligkeit', () => {
    const d = { ...basis, status: 'ZUR_GEGENZEICHNUNG' as const, eingereichtAm: utc(2026, 10, 9) };
    expect(statusAm(d, utc(2026, 10, 16))).toBe('ZUR_GEGENZEICHNUNG');
  });

  it('zeigt zum historischen Stichtag den damaligen Status', () => {
    const d = {
      ...basis,
      status: 'OHNE_BEFUND' as const,
      begonnenAm: utc(2026, 10, 2),
      eingereichtAm: utc(2026, 10, 5),
      abgeschlossenAm: utc(2026, 10, 8),
    };
    expect(statusAm(d, utc(2026, 10, 3))).toBe('IN_DURCHFUEHRUNG');
    expect(statusAm(d, utc(2026, 10, 6))).toBe('ZUR_GEGENZEICHNUNG');
    expect(statusAm(d, utc(2026, 10, 8))).toBe('OHNE_BEFUND');
  });
});

describe('Abgeleiteter Status: Zeitpunkte nach Berliner Kalendertag', () => {
  // 2026-11-17T23:30Z ist der 18.11. um 00:30 Uhr (MEZ), 2026-07-17T22:30Z der 18.07. um 00:30 Uhr (MESZ).
  const nov = {
    periodeVon: utc(2026, 10, 1),
    periodeBis: utc(2026, 10, 31),
    faelligAm: utc(2026, 11, 30),
    zurueckgewiesenAm: null,
  };
  it('eine Gegenzeichnung um 00:30 Uhr zählt zum neuen Tag (Winter)', () => {
    const d = {
      ...nov,
      status: 'OHNE_BEFUND' as const,
      begonnenAm: utc(2026, 11, 2),
      eingereichtAm: utc(2026, 11, 5),
      abgeschlossenAm: new Date('2026-11-17T23:30:00Z'),
    };
    expect(statusAm(d, utc(2026, 11, 17))).toBe('ZUR_GEGENZEICHNUNG');
    expect(statusAm(d, utc(2026, 11, 18))).toBe('OHNE_BEFUND');
  });
  it('eine Gegenzeichnung um 00:30 Uhr zählt zum neuen Tag (Sommer)', () => {
    const d = {
      periodeVon: utc(2026, 6, 1),
      periodeBis: utc(2026, 6, 30),
      faelligAm: utc(2026, 7, 31),
      zurueckgewiesenAm: null,
      status: 'MIT_BEFUND' as const,
      eingereichtAm: utc(2026, 7, 5),
      abgeschlossenAm: new Date('2026-07-17T22:30:00Z'),
    };
    expect(statusAm(d, utc(2026, 7, 17))).toBe('ZUR_GEGENZEICHNUNG');
    expect(statusAm(d, utc(2026, 7, 18))).toBe('MIT_BEFUND');
  });
  it('23:59 Uhr Berliner Zeit bleibt am selben Tag', () => {
    const d = {
      ...nov,
      status: 'OHNE_BEFUND' as const,
      eingereichtAm: utc(2026, 11, 5),
      abgeschlossenAm: new Date('2026-11-17T22:59:59.999Z'),
    };
    expect(statusAm(d, utc(2026, 11, 17))).toBe('OHNE_BEFUND');
  });
});

describe('Abgeleiteter Status nach Zurückweisung', () => {
  // fällig 10.10., eingereicht 05.10., zurückgewiesen 12.10.
  const zurueck = {
    ...basis,
    status: 'ZURUECKGEWIESEN' as const,
    begonnenAm: utc(2026, 10, 2),
    eingereichtAm: new Date('2026-10-05T09:00:00Z'),
    zurueckgewiesenAm: new Date('2026-10-12T09:00:00Z'),
  };
  it('zwischen Einreichung und Zurückweisung: zur Gegenzeichnung', () => {
    expect(statusAm(zurueck, utc(2026, 10, 3))).toBe('IN_DURCHFUEHRUNG');
    expect(statusAm(zurueck, utc(2026, 10, 7))).toBe('ZUR_GEGENZEICHNUNG');
    expect(statusAm(zurueck, utc(2026, 10, 11))).toBe('ZUR_GEGENZEICHNUNG');
    expect(statusAm(zurueck, utc(2026, 10, 12))).toBe('UEBERFAELLIG');
  });
  it('vor der Fälligkeit zurückgewiesen: zurückgewiesen ab dem Tag der Zurückweisung', () => {
    const d = { ...zurueck, zurueckgewiesenAm: new Date('2026-10-08T09:00:00Z') };
    expect(statusAm(d, utc(2026, 10, 7))).toBe('ZUR_GEGENZEICHNUNG');
    expect(statusAm(d, utc(2026, 10, 8))).toBe('ZURUECKGEWIESEN');
    expect(statusAm(d, utc(2026, 10, 11))).toBe('UEBERFAELLIG');
  });
  it('ohne gespeicherte Zurückweisung (Altbestand): zurückgewiesen ab der Einreichung', () => {
    const d = { ...zurueck, zurueckgewiesenAm: null };
    expect(statusAm(d, utc(2026, 10, 7))).toBe('ZURUECKGEWIESEN');
  });
  it('erneut eingereicht: zurückgewiesen bis zur erneuten Einreichung', () => {
    const d = {
      ...zurueck,
      status: 'ZUR_GEGENZEICHNUNG' as const,
      eingereichtAm: new Date('2026-10-14T09:00:00Z'),
    };
    expect(statusAm(d, utc(2026, 10, 12))).toBe('UEBERFAELLIG');
    expect(statusAm(d, utc(2026, 10, 14))).toBe('ZUR_GEGENZEICHNUNG');
    const frueh = { ...d, faelligAm: utc(2026, 10, 31) };
    expect(statusAm(frueh, utc(2026, 10, 13))).toBe('ZURUECKGEWIESEN');
  });
  it('erneut eingereicht in einer früheren Prüfrunde: der spätere Schritt zählt', () => {
    // Zeitpunkte der zweiten Runde (aus dem Audit), die Zeile ist heute wieder zurückgewiesen.
    const runde = {
      eingereichtAm: new Date('2026-10-13T09:00:00Z'),
      faelligAm: utc(2026, 10, 31),
      frueherePruefrunde: true,
    };
    for (const status of ['ZURUECKGEWIESEN', 'ENTFALLEN', 'OHNE_BEFUND'] as const) {
      const d = { ...zurueck, ...runde, status, entfallenAm: null };
      expect(statusAm(d, utc(2026, 10, 12))).toBe('ZURUECKGEWIESEN');
      expect(statusAm(d, utc(2026, 10, 14))).toBe('ZUR_GEGENZEICHNUNG');
    }
  });
  it('beide Schritte an einem stehenden Demotag: der Status zählt, nicht die Uhrzeit', () => {
    // Abends eingereicht, am nächsten Morgen zurückgewiesen, bei gleichem Demotag.
    const morgens = new Date('2026-10-12T07:00:00Z');
    const abends = new Date('2026-10-12T19:00:00Z');
    const d = { ...zurueck, faelligAm: utc(2026, 10, 31) };
    for (const [eingereichtAm, zurueckgewiesenAm] of [
      [abends, morgens],
      [morgens, abends],
      [morgens, morgens],
    ] as const) {
      const zeiten = { ...d, eingereichtAm, zurueckgewiesenAm };
      const am = (status: 'ZURUECKGEWIESEN' | 'ZUR_GEGENZEICHNUNG') =>
        statusAm({ ...zeiten, status }, utc(2026, 10, 12));
      expect(am('ZURUECKGEWIESEN')).toBe('ZURUECKGEWIESEN');
      expect(am('ZUR_GEGENZEICHNUNG')).toBe('ZUR_GEGENZEICHNUNG');
    }
  });
  it('nach der Zurückweisung entfallen: davor zur Gegenzeichnung bzw. zurückgewiesen', () => {
    const d = {
      ...zurueck,
      faelligAm: utc(2026, 10, 31),
      status: 'ENTFALLEN' as const,
      entfallenAm: new Date('2026-10-20T09:00:00Z'),
    };
    expect(statusAm(d, utc(2026, 10, 3))).toBe('IN_DURCHFUEHRUNG');
    expect(statusAm(d, utc(2026, 10, 7))).toBe('ZUR_GEGENZEICHNUNG');
    expect(statusAm(d, utc(2026, 10, 12))).toBe('ZURUECKGEWIESEN');
    expect(statusAm(d, utc(2026, 10, 20))).toBe('ENTFALLEN');
    // Altbestand ohne Zeitpunkt der Zurückweisung: zurückgewiesen ab der Einreichung.
    expect(statusAm({ ...d, zurueckgewiesenAm: null }, utc(2026, 10, 7))).toBe('ZURUECKGEWIESEN');
    // Ohne Einreichung entfallen: Es bleibt beim Stand nach Datum und Beginn.
    const nie = { ...d, eingereichtAm: null, zurueckgewiesenAm: null };
    expect(statusAm(nie, utc(2026, 10, 7))).toBe('IN_DURCHFUEHRUNG');
  });
  it('Betriebsstand überspringt die eingereichte Durchführung bis zur Zurückweisung', () => {
    const aug = {
      id: 'a',
      angelegtAm: utc(2026, 7, 1),
      nachtragZuId: null,
      ...planmaessig,
      periodeVon: utc(2026, 8, 1),
      periodeBis: utc(2026, 8, 31),
      faelligAm: utc(2026, 9, 10),
      zurueckgewiesenAm: null,
      status: 'OHNE_BEFUND' as const,
      abgeschlossenAm: utc(2026, 9, 9),
    };
    const sep = {
      ...zurueck,
      id: 's',
      nachtragZuId: null,
      ...planmaessig,
      angelegtAm: utc(2026, 7, 1),
    };
    expect(betriebsStand([aug, sep], utc(2026, 10, 11), MONATLICH)).toBe('OK');
    expect(betriebsStand([aug, sep], utc(2026, 10, 12), MONATLICH)).toBe('UEBERFAELLIG');
  });
});

describe('Betriebsstand einer Kontrolle', () => {
  it('nimmt die jüngste abgeschlossene oder überfällige Durchführung', () => {
    const aug = {
      id: 'a',
      angelegtAm: utc(2026, 7, 1),
      nachtragZuId: null,
      ...planmaessig,
      periodeVon: utc(2026, 8, 1),
      periodeBis: utc(2026, 8, 31),
      faelligAm: utc(2026, 9, 10),
      zurueckgewiesenAm: null,
      status: 'OHNE_BEFUND' as const,
      abgeschlossenAm: utc(2026, 9, 9),
    };
    const sep = {
      ...basis,
      id: 's',
      nachtragZuId: null,
      ...planmaessig,
      angelegtAm: utc(2026, 7, 1),
      status: 'GEPLANT' as const,
    };
    expect(betriebsStand([aug, sep], utc(2026, 10, 5), MONATLICH)).toBe('OK');
    expect(betriebsStand([aug, sep], utc(2026, 10, 16), MONATLICH)).toBe('UEBERFAELLIG');
    expect(betriebsStand([], utc(2026, 10, 16), MONATLICH)).toBe('KEINE');
  });

  // September ohne Befund abgeschlossen, danach Nachtrag derselben Periode.
  const original = {
    ...basis,
    id: 'z-original',
    nachtragZuId: null,
    ...planmaessig,
    angelegtAm: new Date('2026-08-01T08:00:00Z'),
    status: 'OHNE_BEFUND' as const,
    eingereichtAm: utc(2026, 10, 5),
    abgeschlossenAm: utc(2026, 10, 8),
  };
  const nachtrag = {
    ...basis,
    id: 'a-nachtrag',
    nachtragZuId: 'z-original',
    ausserplanmaessig: true,
    nachkontrollen: [],
    eigeneNachkontrollen: [],
    gegengezeichnetVon: 'pruefer',
    angelegtAm: new Date('2026-10-20T08:00:00Z'),
    faelligAm: utc(2026, 11, 3),
    status: 'MIT_BEFUND' as const,
    eingereichtAm: utc(2026, 10, 25),
    abgeschlossenAm: utc(2026, 10, 27),
  };

  it('ein Nachtrag mit Befund geht vor sein Original – unabhängig von der Eingabereihenfolge', () => {
    expect(betriebsStand([original, nachtrag], utc(2026, 10, 28), MONATLICH)).toBe('MIT_BEFUND');
    expect(betriebsStand([nachtrag, original], utc(2026, 10, 28), MONATLICH)).toBe('MIT_BEFUND');
    // Vor dem Abschluss des Nachtrags gilt das Original.
    expect(betriebsStand([original, nachtrag], utc(2026, 10, 21), MONATLICH)).toBe('OK');
  });

  it('ein überfälliger Nachtrag wirkt wie jede überfällige Durchführung', () => {
    const offen = {
      ...nachtrag,
      status: 'IN_DURCHFUEHRUNG' as const,
      eingereichtAm: null,
      abgeschlossenAm: null,
    };
    expect(betriebsStand([original, offen], utc(2026, 11, 4), MONATLICH)).toBe('UEBERFAELLIG');
    expect(betriebsStand([offen, original], utc(2026, 11, 4), MONATLICH)).toBe('UEBERFAELLIG');
  });

  it('der Nachtrag geht vor, auch wenn sein Anlagezeitpunkt älter erscheint (andere Uhr)', () => {
    const frueh = { ...nachtrag, angelegtAm: new Date('2026-07-01T08:00:00Z') };
    expect(betriebsStand([original, frueh], utc(2026, 10, 28), MONATLICH)).toBe('MIT_BEFUND');
    expect(betriebsStand([frueh, original], utc(2026, 10, 28), MONATLICH)).toBe('MIT_BEFUND');
  });

  it('Nachtrag zum Nachtrag: die letzte Korrektur zählt', () => {
    const zweiter = {
      ...nachtrag,
      id: '0-zweiter',
      nachtragZuId: nachtrag.id,
      angelegtAm: new Date('2026-07-01T08:00:00Z'),
      status: 'OHNE_BEFUND' as const,
    };
    for (const xs of [
      [original, nachtrag, zweiter],
      [zweiter, nachtrag, original],
      [nachtrag, zweiter, original],
    ]) {
      expect(betriebsStand(xs, utc(2026, 10, 28), MONATLICH)).toBe('OK');
    }
  });

  describe('Altbestand mit verzweigten Nachträgen (zwei Nachträge zu einer Fassung)', () => {
    const fassung = (
      id: string,
      nachtragZuId: string,
      angelegt: number,
      status: 'OHNE_BEFUND' | 'MIT_BEFUND' | 'IN_DURCHFUEHRUNG',
      abgeschlossen: number | null,
    ) => ({
      ...nachtrag,
      id,
      nachtragZuId,
      status,
      angelegtAm: new Date(Date.UTC(2026, 9, angelegt, 8)),
      eingereichtAm: abgeschlossen === null ? null : utc(2026, 10, abgeschlossen),
      abgeschlossenAm: abgeschlossen === null ? null : utc(2026, 10, abgeschlossen),
    });
    const n1 = fassung('n1', 'z-original', 9, 'OHNE_BEFUND', 10);
    /** Unabhängig von der Eingabereihenfolge. */
    const stand = (tag: Date, ...xs: Parameters<typeof betriebsStand>[0][number][]) => {
      const vor = betriebsStand([original, n1, ...xs], tag, MONATLICH);
      expect(betriebsStand([...xs, n1, original].reverse(), tag, MONATLICH)).toBe(vor);
      expect(betriebsStand([...xs, original, n1], tag, MONATLICH)).toBe(vor);
      return vor;
    };

    it('ein späterer Befund zum Original zählt trotz höherer Stufe daneben', () => {
      const n2 = fassung('n2', 'n1', 11, 'OHNE_BEFUND', 12);
      const n3 = fassung('n3', 'z-original', 13, 'MIT_BEFUND', 20);
      expect(stand(utc(2026, 10, 19), n2, n3)).toBe('OK');
      expect(stand(utc(2026, 10, 20), n2, n3)).toBe('MIT_BEFUND');
      // Die nächste Korrektur, gleich zu welchem Zweig, löst ihn wieder ab.
      for (const zu of ['n2', 'n3']) {
        const n4 = fassung('n4', zu, 21, 'OHNE_BEFUND', 22);
        expect(stand(utc(2026, 10, 22), n2, n3, n4)).toBe('OK');
      }
    });

    it('waren beide zugleich offen, zählt der Abschluss, nicht die Anlage', () => {
      const n2 = fassung('n2', 'n1', 11, 'MIT_BEFUND', 21);
      const n3 = fassung('n3', 'z-original', 13, 'OHNE_BEFUND', 20);
      expect(stand(utc(2026, 10, 20), n2, n3)).toBe('OK');
      expect(stand(utc(2026, 10, 21), n2, n3)).toBe('MIT_BEFUND');
    });

    it('ein überfälliger Nachtrag bleibt sichtbar, auch wenn ein anderer abgeschlossen ist', () => {
      const n2 = fassung('n2', 'z-original', 11, 'IN_DURCHFUEHRUNG', null);
      const n3 = fassung('n3', 'n1', 13, 'OHNE_BEFUND', 20);
      expect(stand(utc(2026, 11, 3), n2, n3)).toBe('OK');
      expect(stand(utc(2026, 11, 4), n2, n3)).toBe('UEBERFAELLIG');
    });
  });

  it('ein Nachtrag zählt nach seinem Vorgänger, auch wenn sein Abschluss früher erscheint (andere Uhr)', () => {
    const zweiter = {
      ...nachtrag,
      id: '0-zweiter',
      nachtragZuId: nachtrag.id,
      status: 'OHNE_BEFUND' as const,
      eingereichtAm: utc(2026, 10, 9),
      abgeschlossenAm: utc(2026, 10, 9),
    };
    expect(betriebsStand([original, nachtrag, zweiter], utc(2026, 10, 28), MONATLICH)).toBe('OK');
    expect(betriebsStand([zweiter, nachtrag, original], utc(2026, 10, 28), MONATLICH)).toBe('OK');
  });

  it('gleiche Periode ohne Nachtrag, gleicher Anlagezeitpunkt: die ID entscheidet, nicht die Reihenfolge', () => {
    const a = { ...original, id: 'a' };
    const b = {
      ...nachtrag,
      ...planmaessig,
      id: 'b',
      nachtragZuId: null,
      angelegtAm: original.angelegtAm,
    };
    expect(betriebsStand([a, b], utc(2026, 10, 28), MONATLICH)).toBe('MIT_BEFUND');
    expect(betriebsStand([b, a], utc(2026, 10, 28), MONATLICH)).toBe('MIT_BEFUND');
    // Später angelegt geht vor.
    const spaeter = { ...a, angelegtAm: new Date('2026-09-02T08:00:00Z') };
    expect(betriebsStand([spaeter, b], utc(2026, 10, 28), MONATLICH)).toBe('OK');
    expect(betriebsStand([b, spaeter], utc(2026, 10, 28), MONATLICH)).toBe('OK');
  });

  describe('planmäßige und außerplanmäßige Durchführungen getrennt', () => {
    const tage = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
    type Nachkontrolle = Parameters<typeof betriebsStand>[0][number]['nachkontrollen'][number];
    /** Nachkontrolle einer Feststellung; Maßnahmen als [angelegt, erledigt]. */
    const nach = (id: string | null, ...m: [Date, Date | null][]): Nachkontrolle => ({
      id,
      massnahmen: m.map(([angelegtAm, erledigtAm]) => ({ angelegtAm, erledigtAm })),
    });
    /** Planmäßige Monatsdurchführung; ohne Ergebnis bleibt sie geplant. */
    const monat = (m: number, ergebnis?: 'OHNE_BEFUND' | 'MIT_BEFUND', am?: Date) => ({
      id: `monat-${m}`,
      nachtragZuId: null as string | null,
      ausserplanmaessig: false,
      nachkontrollen: [] as Nachkontrolle[],
      eigeneNachkontrollen: [] as string[],
      gegengezeichnetVon: ergebnis ? 'pruefer' : null,
      angelegtAm: utc(2026, 1, 1),
      periodeVon: utc(2026, m, 1),
      periodeBis: utc(2026, m + 1, 0),
      faelligAm: utc(2026, m + 1, 10),
      zurueckgewiesenAm: null,
      status: ergebnis ?? ('GEPLANT' as const),
      abgeschlossenAm: ergebnis ? (am ?? utc(2026, m + 1, 5)) : null,
    });
    /** Außerplanmäßige Durchführung: Periode = Tag der Anlage. */
    const zusatz = (id: string, tag: Date, ergebnis?: 'OHNE_BEFUND' | 'MIT_BEFUND') => ({
      ...monat(1),
      id,
      ausserplanmaessig: true,
      angelegtAm: tag,
      periodeVon: tag,
      periodeBis: tag,
      faelligAm: tage(tag, 10),
      status: ergebnis ?? ('GEPLANT' as const),
      gegengezeichnetVon: ergebnis ? 'pruefer' : null,
      abgeschlossenAm: ergebnis ? tage(tag, 2) : null,
    });
    /** Beide Eingabereihenfolgen liefern dasselbe. */
    const betrieb = (
      xs: Parameters<typeof betriebsStand>[0],
      am: Date,
      alle?: Parameters<typeof betriebsStand>[3],
      turnus: Turnus = 'MONATLICH',
    ) => {
      const plan = { ...MONATLICH, turnus };
      const a = betriebsStand(xs, am, plan, alle);
      expect(betriebsStand([...xs].reverse(), am, plan, alle)).toBe(a);
      return a;
    };

    it('eine Zusatzkontrolle ohne Befund verdeckt keine überfällige planmäßige', () => {
      const xs = [monat(8, 'OHNE_BEFUND'), monat(9), zusatz('z', utc(2026, 10, 16), 'OHNE_BEFUND')];
      expect(betrieb(xs, utc(2026, 10, 10))).toBe('OK');
      expect(betrieb(xs, utc(2026, 10, 20))).toBe('UEBERFAELLIG');
    });

    it('… und keinen Befund einer planmäßigen; nur ihre Nachkontrolle hebt ihn auf', () => {
      const befund = { ...monat(9, 'MIT_BEFUND'), nachkontrollen: [nach('nk')] };
      const fremd = zusatz('fremd', utc(2026, 10, 16), 'OHNE_BEFUND');
      expect(betrieb([befund, fremd], utc(2026, 10, 20))).toBe('MIT_BEFUND');
      const nk = zusatz('nk', utc(2026, 10, 18), 'OHNE_BEFUND');
      expect(betrieb([befund, fremd, nk], utc(2026, 10, 19))).toBe('MIT_BEFUND');
      expect(betrieb([befund, fremd, nk], utc(2026, 10, 20))).toBe('OK');
      // Mehrere Feststellungen: erst wenn jede nachkontrolliert ist.
      const zwei = { ...befund, nachkontrollen: [nach('nk'), nach(null)] };
      expect(betrieb([zwei, nk], utc(2026, 10, 20))).toBe('MIT_BEFUND');
    });

    it('die Nachkontrolle gilt auch an einer anderen Kontrolle und samt ihrem Nachtrag', () => {
      const befund = { ...monat(9, 'MIT_BEFUND'), nachkontrollen: [nach('nk')] };
      const nk = zusatz('nk', utc(2026, 10, 18), 'OHNE_BEFUND');
      expect(betrieb([befund], utc(2026, 10, 25), [nk, befund])).toBe('OK');
      const berichtigt = {
        ...nk,
        id: 'nk-nachtrag',
        nachtragZuId: 'nk',
        angelegtAm: utc(2026, 10, 21),
        status: 'MIT_BEFUND' as const,
        abgeschlossenAm: utc(2026, 10, 23),
      };
      // Ein offener Nachtrag lässt das Ergebnis offen (`nachkontrolleLage`).
      expect(betrieb([befund], utc(2026, 10, 22), [nk, befund, berichtigt])).toBe('MIT_BEFUND');
      expect(betrieb([befund], utc(2026, 10, 25), [nk, befund, berichtigt])).toBe('MIT_BEFUND');
    });

    it('eine durch spätere Maßnahmen überholte Nachkontrolle hebt den Befund nicht auf', () => {
      const nk = zusatz('nk', utc(2026, 10, 18), 'OHNE_BEFUND');
      const erledigt: [Date, Date] = [utc(2026, 10, 12), utc(2026, 10, 17)];
      const befund = (...m: [Date, Date | null][]) => ({
        ...monat(9, 'MIT_BEFUND'),
        nachkontrollen: [nach('nk', erledigt, ...m)],
      });
      const am = utc(2026, 10, 25);
      expect(betrieb([befund(), nk], am)).toBe('OK');
      expect(betrieb([befund([utc(2026, 10, 21), null]), nk], am)).toBe('MIT_BEFUND');
      expect(betrieb([befund([utc(2026, 10, 12), utc(2026, 10, 21)]), nk], am)).toBe('MIT_BEFUND');
    });

    it('ein entfallener Nachtrag lässt Durchführung und Nachkontrolle, wie sie waren', () => {
      const nk = zusatz('nk', utc(2026, 10, 18), 'OHNE_BEFUND');
      const entfallen = {
        ...nk,
        id: 'nt',
        nachtragZuId: 'nk',
        angelegtAm: utc(2026, 10, 21),
        status: 'ENTFALLEN' as const,
        abgeschlossenAm: null,
        entfallenAm: utc(2026, 10, 22),
        gegengezeichnetVon: null,
      };
      const befund = { ...monat(9, 'MIT_BEFUND'), nachkontrollen: [nach('nk')] };
      expect(betrieb([befund, nk, entfallen], utc(2026, 10, 23))).toBe('OK');
      const ohne = monat(9, 'OHNE_BEFUND');
      const zuOhne = { ...entfallen, nachtragZuId: ohne.id };
      expect(betrieb([ohne, zuOhne], utc(2026, 10, 23))).toBe('OK');
    });

    it('die Nachkontrolle eines alten Befunds deckt spätere planmäßige nicht', () => {
      const april = { ...monat(4, 'MIT_BEFUND'), nachkontrollen: [nach('nk')] };
      const nk = zusatz('nk', utc(2026, 5, 18), 'OHNE_BEFUND');
      expect(betrieb([april, nk, monat(5)], utc(2026, 5, 25))).toBe('OK');
      expect(betrieb([april, nk, monat(5)], utc(2026, 6, 25))).toBe('UEBERFAELLIG');
      const mai = monat(5, 'MIT_BEFUND', utc(2026, 6, 28));
      expect(betrieb([april, nk, mai], utc(2026, 6, 29))).toBe('MIT_BEFUND');
    });

    it('eine Zusatzkontrolle mit Befund verschlechtert, bis sie nachkontrolliert oder überholt ist', () => {
      const z = { ...zusatz('z', utc(2026, 10, 16), 'MIT_BEFUND'), nachkontrollen: [nach('nk')] };
      const xs = [monat(9, 'OHNE_BEFUND'), z];
      expect(betrieb(xs, utc(2026, 10, 17))).toBe('OK');
      expect(betrieb(xs, utc(2026, 10, 20))).toBe('MIT_BEFUND');
      expect(
        betrieb([...xs, zusatz('nk', utc(2026, 10, 22), 'OHNE_BEFUND')], utc(2026, 10, 25)),
      ).toBe('OK');
      // Eine weitere Zusatzkontrolle ohne Befund ändert nichts.
      expect(
        betrieb([...xs, zusatz('andere', utc(2026, 10, 22), 'OHNE_BEFUND')], utc(2026, 10, 25)),
      ).toBe('MIT_BEFUND');
      // Die planmäßige Durchführung über denselben Tag, danach abgeschlossen, überholt sie …
      expect(betrieb([...xs, monat(10, 'OHNE_BEFUND')], utc(2026, 11, 6))).toBe('OK');
      // … eine vorher abgeschlossene nicht.
      const spaet = { ...z, abgeschlossenAm: utc(2026, 11, 20) };
      expect(betrieb([monat(10, 'OHNE_BEFUND'), spaet], utc(2026, 11, 21))).toBe('MIT_BEFUND');
    });

    it('eine überfällige Zusatzkontrolle zählt wie jede überfällige Durchführung', () => {
      const xs = [monat(9, 'OHNE_BEFUND'), zusatz('z', utc(2026, 10, 16))];
      expect(betrieb(xs, utc(2026, 10, 26))).toBe('OK');
      expect(betrieb(xs, utc(2026, 10, 27))).toBe('UEBERFAELLIG');
    });

    it('vor der ersten planmäßigen Durchführung verbessert eine Zusatzkontrolle nichts', () => {
      const xs = [monat(10), zusatz('z', utc(2026, 10, 16), 'OHNE_BEFUND')];
      expect(betrieb(xs, utc(2026, 10, 20))).toBe('KEINE');
      expect(
        betrieb([monat(10), zusatz('z', utc(2026, 10, 16), 'MIT_BEFUND')], utc(2026, 10, 20)),
      ).toBe('MIT_BEFUND');
    });

    it('nur ereignisbezogene Kontrolle: maßgeblich ist die jüngste Durchführung', () => {
      const a = zusatz('a', utc(2026, 9, 1), 'OHNE_BEFUND');
      const b = { ...zusatz('b', utc(2026, 10, 1), 'MIT_BEFUND'), nachkontrollen: [nach('nk')] };
      const nk = zusatz('nk', utc(2026, 10, 8), 'OHNE_BEFUND');
      const nurEreignis = (xs: Parameters<typeof betriebsStand>[0], am: Date) =>
        betrieb(xs, am, undefined, 'KEIN');
      expect(nurEreignis([a], utc(2026, 9, 5))).toBe('OK');
      expect(nurEreignis([a, b], utc(2026, 10, 5))).toBe('MIT_BEFUND');
      expect(nurEreignis([a, b, nk], utc(2026, 10, 12))).toBe('OK');
      expect(nurEreignis([a, b, zusatz('c', utc(2026, 11, 1))], utc(2026, 11, 20))).toBe(
        'UEBERFAELLIG',
      );
      expect(nurEreignis([], utc(2026, 11, 20))).toBe('KEINE');
    });

    it('nach dem Wechsel vom Turnus zur Prüfung bei Anlass zählt die jüngste Durchführung', () => {
      const ohneTurnus = (xs: Parameters<typeof betriebsStand>[0], am = utc(2026, 12, 26)) =>
        betrieb(xs, am, undefined, 'KEIN');
      const sep = monat(9, 'OHNE_BEFUND');
      const nov = zusatz('nov', utc(2026, 11, 3), 'MIT_BEFUND');
      const dez = zusatz('dez', utc(2026, 12, 1), 'OHNE_BEFUND');
      expect(ohneTurnus([sep])).toBe('OK');
      expect(ohneTurnus([sep, nov])).toBe('MIT_BEFUND');
      expect(ohneTurnus([sep, nov, dez])).toBe('OK');
      // Am Stichtag dazwischen und mit Turnus bleibt der Befund.
      expect(ohneTurnus([sep, nov, dez], utc(2026, 11, 20))).toBe('MIT_BEFUND');
      expect(betrieb([sep, nov, dez], utc(2026, 10, 20))).toBe('OK');
      expect(betrieb([monat(11, 'MIT_BEFUND'), dez], utc(2026, 12, 26))).toBe('MIT_BEFUND');

      // Ebenso der Befund der letzten planmäßigen; entfallene zählen nicht.
      const befund = monat(9, 'MIT_BEFUND');
      expect(ohneTurnus([befund])).toBe('MIT_BEFUND');
      expect(ohneTurnus([befund, dez])).toBe('OK');
      const entfallen = {
        ...monat(9),
        status: 'ENTFALLEN' as const,
        entfallenAm: utc(2026, 10, 5),
      };
      expect(ohneTurnus([entfallen, dez])).toBe('OK');
      expect(ohneTurnus([entfallen])).toBe('KEINE');

      // Verzug bleibt auf beiden Seiten sichtbar.
      expect(ohneTurnus([monat(9), dez])).toBe('UEBERFAELLIG');
      expect(ohneTurnus([sep, zusatz('offen', utc(2026, 12, 1))])).toBe('UEBERFAELLIG');
    });

    /** Ohne Turnus; geltende Nachkontrollen gehören wie im Dienst immer zu den eigenen. */
    const ohneTurnusAm = (am: Date, ...xs: Parameters<typeof betriebsStand>[0]) =>
      betrieb(
        xs.map((x) => ({
          ...x,
          eigeneNachkontrollen: [
            ...x.eigeneNachkontrollen,
            ...x.nachkontrollen.flatMap((n) => n.id ?? []),
          ],
        })),
        am,
        undefined,
        'KEIN',
      );

    it('… ohne einen Befund zu verdecken, der danach festgestellt wurde', () => {
      const am = utc(2027, 2, 28);
      const okt = zusatz('okt', utc(2026, 10, 2), 'OHNE_BEFUND'); // abgeschlossen am 04.10.
      expect(ohneTurnusAm(am, monat(9, 'MIT_BEFUND', utc(2026, 10, 5)), okt)).toBe('MIT_BEFUND');
      expect(ohneTurnusAm(am, monat(9, 'MIT_BEFUND', utc(2026, 10, 3)), okt)).toBe('OK');
      // Eine ältere Periode, spät ohne Befund abgeschlossen, löst keinen jüngeren Befund ab …
      const nov = zusatz('nov', utc(2026, 11, 3), 'MIT_BEFUND');
      expect(ohneTurnusAm(am, monat(9, 'OHNE_BEFUND', utc(2026, 11, 25)), nov)).toBe('MIT_BEFUND');
      // … eine planmäßige über seinen Tag schon, auch wenn sie nicht die jüngste ist.
      const mitNov = monat(11, 'OHNE_BEFUND', utc(2026, 12, 5));
      expect(ohneTurnusAm(am, mitNov, nov)).toBe('OK');
      const dez = monat(12, 'OHNE_BEFUND', utc(2026, 11, 4));
      expect(ohneTurnusAm(am, mitNov, dez, nov)).toBe('OK');
      // Mehrere Anlässe: Eine früher abgeschlossene verdeckt weder den späteren Befund noch
      // einen Verzug, der erst danach eintritt.
      const spaet = { ...nov, abgeschlossenAm: utc(2026, 12, 10) };
      const spaeter = zusatz('dez', utc(2026, 12, 1), 'OHNE_BEFUND'); // abgeschlossen am 03.12.
      expect(ohneTurnusAm(utc(2026, 12, 9), spaet, spaeter)).toBe('OK');
      const offen = { ...zusatz('offen', utc(2026, 11, 3)), faelligAm: utc(2026, 12, 5) };
      expect(ohneTurnusAm(utc(2026, 12, 5), offen, spaeter)).toBe('OK');
      expect(ohneTurnusAm(utc(2026, 12, 6), offen, spaeter)).toBe('UEBERFAELLIG');
      expect(ohneTurnusAm(utc(2026, 12, 10), spaet, spaeter)).toBe('MIT_BEFUND');
      const naechste = zusatz('jan', utc(2027, 1, 7), 'OHNE_BEFUND');
      expect(ohneTurnusAm(am, spaet, spaeter, naechste)).toBe('OK');
    });

    it('… auch keinen neben einer nachkontrollierten planmäßigen', () => {
      const y = zusatz('y', utc(2026, 9, 15), 'MIT_BEFUND');
      const sep = { ...monat(9, 'MIT_BEFUND'), nachkontrollen: [nach('nk')] };
      const fremd = zusatz('nk', utc(2026, 10, 10), 'OHNE_BEFUND');
      expect(betrieb([sep], utc(2026, 10, 15), [sep, fremd], 'KEIN')).toBe('OK');
      expect(betrieb([sep, y], utc(2026, 10, 15), [sep, y, fremd], 'KEIN')).toBe('MIT_BEFUND');
    });

    it('… und die Nachkontrolle löst ihren eigenen Befund nur ab, solange sie gilt', () => {
      const am = utc(2026, 11, 30);
      const nk = zusatz('nk', utc(2026, 10, 18), 'OHNE_BEFUND');
      const mit = (n: Nachkontrolle, basis = monat(9, 'MIT_BEFUND')) => ({
        ...basis,
        nachkontrollen: [n],
      });
      const anlass = zusatz('anlass', utc(2026, 10, 1), 'MIT_BEFUND');
      const spaetere: [Date, Date | null] = [utc(2026, 10, 25), null];
      for (const basis of [monat(9, 'MIT_BEFUND'), anlass]) {
        expect(ohneTurnusAm(am, mit(nach('nk'), basis), nk)).toBe('OK');
        // Durch eine spätere Maßnahme überholt, dann durch eine neue ersetzt.
        expect(ohneTurnusAm(am, mit(nach('nk', spaetere), basis), nk)).toBe('MIT_BEFUND');
        const ersetzt = { ...mit(nach('nk2', spaetere), basis), eigeneNachkontrollen: ['nk'] };
        const nk2 = { ...zusatz('nk2', utc(2026, 11, 25)), faelligAm: utc(2026, 12, 31) };
        expect(ohneTurnusAm(am, ersetzt, nk, nk2)).toBe('MIT_BEFUND');
        // Ebenso die Nachkontrolle einer weiteren, verworfenen Feststellung.
        const verworfen = { ...mit(nach(null), basis), eigeneNachkontrollen: ['nk'] };
        expect(ohneTurnusAm(am, verworfen, nk)).toBe('MIT_BEFUND');
        // Eine andere Prüfung ohne Befund zählt.
        const andere = zusatz('andere', utc(2026, 11, 3), 'OHNE_BEFUND');
        expect(ohneTurnusAm(am, ersetzt, nk, nk2, andere)).toBe('OK');
      }
      // Für einen früheren Befund ist sie eine Prüfung wie jede andere.
      const aug = zusatz('aug', utc(2026, 8, 5), 'MIT_BEFUND');
      expect(ohneTurnusAm(am, aug, mit(nach('nk')), nk)).toBe('OK');
    });

    it('… und ein Nachtrag mit Befund zählt ab seinem Abschluss', () => {
      const sep = monat(9, 'MIT_BEFUND');
      const nachtrag = {
        ...sep,
        id: 'nt',
        nachtragZuId: sep.id,
        angelegtAm: utc(2026, 11, 10),
        faelligAm: utc(2026, 11, 20),
        abgeschlossenAm: utc(2026, 11, 25),
      };
      const nov = zusatz('nov', utc(2026, 11, 3), 'OHNE_BEFUND');
      expect(ohneTurnusAm(utc(2026, 11, 9), sep, nachtrag, nov)).toBe('OK');
      expect(ohneTurnusAm(utc(2026, 11, 25), sep, nachtrag, nov)).toBe('MIT_BEFUND');
      const danach = zusatz('dez', utc(2026, 12, 1), 'OHNE_BEFUND');
      expect(ohneTurnusAm(utc(2026, 12, 5), sep, nachtrag, nov, danach)).toBe('OK');
    });

    /** Prüfung mit eigenem Abschluss bzw. Nachtrag dazu. */
    const am = (d: ReturnType<typeof monat>, abgeschlossenAm: Date) => ({ ...d, abgeschlossenAm });
    const nachtragZu = (
      d: ReturnType<typeof monat>,
      ergebnis: 'OHNE_BEFUND' | 'MIT_BEFUND',
      abgeschlossenAm: Date,
    ) => ({
      ...d,
      id: `${d.id}-nt`,
      nachtragZuId: d.id,
      nachkontrollen: [] as Nachkontrolle[],
      eigeneNachkontrollen: [] as string[],
      angelegtAm: tage(abgeschlossenAm, -1),
      faelligAm: tage(abgeschlossenAm, 10),
      status: ergebnis,
      abgeschlossenAm,
    });
    const spaeter = utc(2026, 11, 30);

    it('… ein Nachtrag ohne Befund prüft nicht neu, die Nachkontrolle gilt auch über Nachträge', () => {
      // Befund am 10.10. festgestellt, nachdem die spätere Prüfung (04.10.) abgeschlossen war.
      const a = am(zusatz('a', utc(2026, 9, 28), 'MIT_BEFUND'), utc(2026, 10, 10));
      const b = zusatz('b', utc(2026, 10, 2), 'OHNE_BEFUND');
      const okt12 = utc(2026, 10, 12);
      expect(ohneTurnusAm(spaeter, a, b)).toBe('MIT_BEFUND');
      expect(ohneTurnusAm(spaeter, a, b, nachtragZu(b, 'OHNE_BEFUND', okt12))).toBe('MIT_BEFUND');
      // Berichtigt ein Nachtrag den Befund selbst, ist er weg.
      expect(ohneTurnusAm(spaeter, a, b, nachtragZu(a, 'OHNE_BEFUND', okt12))).toBe('OK');

      // Überholte Nachkontrolle zum Original: Ein Nachtrag mit Befund oder in Verzug macht sie
      // nicht zu einer fremden Prüfung, ihr eigener Nachtrag nicht gültig.
      const nk = zusatz('nk', utc(2026, 10, 18), 'OHNE_BEFUND');
      for (const basis of [monat(9, 'MIT_BEFUND'), zusatz('x', utc(2026, 10, 1), 'MIT_BEFUND')]) {
        const x = { ...basis, nachkontrollen: [nach('nk', [utc(2026, 10, 25), null])] };
        const nt = nachtragZu(x, 'MIT_BEFUND', okt12);
        const nt2 = nachtragZu(nt, 'MIT_BEFUND', utc(2026, 10, 14));
        expect(ohneTurnusAm(spaeter, x, nk)).toBe('MIT_BEFUND');
        expect(ohneTurnusAm(spaeter, x, nk, nt)).toBe('MIT_BEFUND');
        expect(ohneTurnusAm(spaeter, x, nk, nt, nt2)).toBe('MIT_BEFUND');
        const verzug = { ...nt, status: 'GEPLANT' as const, abgeschlossenAm: null };
        expect(ohneTurnusAm(spaeter, x, nk, { ...verzug, faelligAm: utc(2026, 10, 15) })).toBe(
          'UEBERFAELLIG',
        );
        // Verzug des Nachtrags zählt ab seiner eigenen Fälligkeit.
        const ohneNk = { ...verzug, nachtragZuId: basis.id, faelligAm: utc(2026, 10, 26) };
        expect(ohneTurnusAm(spaeter, basis, nk, ohneNk)).toBe('UEBERFAELLIG');
        const berichtigt = nachtragZu(nk, 'OHNE_BEFUND', utc(2026, 10, 27));
        expect(ohneTurnusAm(spaeter, x, nk, berichtigt)).toBe('MIT_BEFUND');

        // Nachkontrolle zur Feststellung des Nachtrags, auch solange dieser noch offen ist.
        const eigene = { ...nt, nachkontrollen: [nach('nk', [utc(2026, 10, 25), null])] };
        expect(ohneTurnusAm(spaeter, basis, nk, eigene)).toBe('MIT_BEFUND');
        expect(ohneTurnusAm(spaeter, basis, nk, { ...nt, nachkontrollen: [nach('nk')] })).toBe(
          'OK',
        );
        const offen = { ...eigene, ...verzug, nachkontrollen: [nach('nk')] };
        expect(ohneTurnusAm(spaeter, basis, nk, { ...offen, faelligAm: utc(2026, 12, 9) })).toBe(
          'MIT_BEFUND',
        );
      }
    });

    it('… Grenzen: Tag der Fälligkeit, gleicher Prüftag, Anlass in der beanstandeten Periode', () => {
      const offen = zusatz('offen', utc(2026, 10, 1)); // fällig am 11.10., in Verzug ab dem 12.10.
      const b = zusatz('b', utc(2026, 10, 2), 'OHNE_BEFUND');
      for (const [abschluss, erwartet] of [
        ['2026-10-11T09:00:00Z', 'UEBERFAELLIG'],
        ['2026-10-12T09:00:00Z', 'OK'],
        ['2026-10-11T22:30:00Z', 'OK'], // Berliner Kalendertag: 12.10., 00:30 Uhr
      ] as const)
        expect(ohneTurnusAm(spaeter, offen, am(b, new Date(abschluss)))).toBe(erwartet);

      // Zwei Prüfungen über denselben Tag: Die zuletzt abgeschlossene zählt.
      const y = zusatz('y', utc(2026, 10, 2), 'MIT_BEFUND');
      expect(ohneTurnusAm(spaeter, am(b, utc(2026, 10, 5)), y)).toBe('OK');
      expect(ohneTurnusAm(spaeter, b, am(y, utc(2026, 10, 6)))).toBe('MIT_BEFUND');
      expect(ohneTurnusAm(spaeter, b, y)).toBe('OK');
      expect(ohneTurnusAm(spaeter, b, am(y, new Date('2026-10-04T13:00:00Z')))).toBe('MIT_BEFUND');

      // Die Monatsprüfung reicht weiter als ein Anlass mitten in ihrer Periode.
      const okt = monat(10, 'MIT_BEFUND', utc(2026, 11, 5));
      const mitten = am(zusatz('m', utc(2026, 10, 14), 'OHNE_BEFUND'), utc(2026, 11, 9));
      expect(ohneTurnusAm(spaeter, okt, mitten)).toBe('MIT_BEFUND');

      // Zwei Feststellungen, nur eine nachkontrolliert: Der Befund bleibt.
      const nk = zusatz('nk', utc(2026, 11, 10), 'OHNE_BEFUND');
      for (const nachkontrollen of [
        [nach(null), nach('nk')],
        [nach('nk'), nach(null)],
      ])
        expect(ohneTurnusAm(spaeter, { ...okt, nachkontrollen }, nk)).toBe('MIT_BEFUND');
    });

    it('… auch ältere planmäßige: Ein später festgestellter Befund bleibt sichtbar', () => {
      const aug = (ergebnis?: 'MIT_BEFUND', abschluss?: Date) => monat(8, ergebnis, abschluss);
      const anlass = zusatz('anlass', utc(2026, 10, 14), 'OHNE_BEFUND'); // abgeschlossen am 16.10.
      for (const sep of [monat(9, 'OHNE_BEFUND'), monat(9, 'MIT_BEFUND')]) {
        // Der Verzug des August (seit dem 11.09.) ist durch die spätere Prüfung abgelöst …
        expect(ohneTurnusAm(spaeter, aug(), sep, anlass)).toBe('OK');
        // … ein danach festgestellter Befund nicht, erst wieder durch die nächste Prüfung.
        const befund = aug('MIT_BEFUND', utc(2026, 10, 20));
        expect(ohneTurnusAm(spaeter, befund, sep, anlass)).toBe('MIT_BEFUND');
        const nov = zusatz('nov', utc(2026, 11, 3), 'OHNE_BEFUND');
        expect(ohneTurnusAm(spaeter, befund, sep, anlass, nov)).toBe('OK');
        expect(ohneTurnusAm(spaeter, aug('MIT_BEFUND'), sep, anlass)).toBe('OK');
      }
      // Ein weiterer Befund bessert den Stand nie; mit Turnus zählt nur die letzte planmäßige.
      const nov = zusatz('nov', utc(2026, 11, 3), 'MIT_BEFUND');
      expect(ohneTurnusAm(spaeter, monat(9, 'MIT_BEFUND'), anlass, nov)).toBe('MIT_BEFUND');
      const spaet = aug('MIT_BEFUND', utc(2026, 10, 20));
      expect(betrieb([spaet, monat(9, 'OHNE_BEFUND')], utc(2026, 10, 25))).toBe('OK');
    });

    it('mit Turnus zählt für einen Zusatzbefund auch der Nachtrag der planmäßigen', () => {
      const okt = monat(10, 'OHNE_BEFUND', utc(2026, 11, 5));
      const y = am(zusatz('y', utc(2026, 10, 12), 'MIT_BEFUND'), utc(2026, 11, 8));
      const nt = nachtragZu(okt, 'OHNE_BEFUND', utc(2026, 11, 12));
      expect(betrieb([okt, y], utc(2026, 11, 20))).toBe('MIT_BEFUND');
      expect(betrieb([okt, y, nt], utc(2026, 11, 20))).toBe('OK');
      expect(ohneTurnusAm(utc(2026, 11, 20), okt, y, nt)).toBe('MIT_BEFUND');
    });

    it('mit Turnus, aber ohne Plan ersetzt eine Zusatzkontrolle die planmäßige nicht', () => {
      const a = zusatz('a', utc(2026, 9, 1), 'OHNE_BEFUND');
      const b = { ...zusatz('b', utc(2026, 10, 1), 'MIT_BEFUND'), nachkontrollen: [nach('nk')] };
      const nk = zusatz('nk', utc(2026, 10, 8), 'OHNE_BEFUND');
      expect(betrieb([a], utc(2026, 9, 5))).toBe('KEINE');
      expect(betrieb([a], utc(2028, 9, 5))).toBe('KEINE');
      // Befund und Verzug bleiben sichtbar, auch neben einer späteren ohne Befund.
      expect(betrieb([a, b], utc(2026, 10, 5))).toBe('MIT_BEFUND');
      expect(betrieb([b, zusatz('c', utc(2026, 11, 1), 'OHNE_BEFUND')], utc(2026, 11, 5))).toBe(
        'MIT_BEFUND',
      );
      expect(betrieb([a, zusatz('c', utc(2026, 11, 1))], utc(2026, 11, 20))).toBe('UEBERFAELLIG');
      // Nachkontrolliert ist der Befund aufgehoben, die planmäßige Durchführung fehlt weiter.
      expect(betrieb([a, b, nk], utc(2026, 10, 12))).toBe('KEINE');
    });

    it('verstrichener Turnus: ein früheres „ohne Befund“ trägt nicht mehr, ein Befund bleibt', () => {
      const am = utc(2027, 6, 30);
      const verstrichen = { ...MONATLICH, verstrichen: true };
      const ok = [monat(12, 'OHNE_BEFUND', utc(2027, 1, 5))];
      expect(betriebsStand(ok, am, MONATLICH)).toBe('OK');
      expect(betriebsStand(ok, am, verstrichen)).toBe('KEINE');
      const befund = [monat(12, 'MIT_BEFUND', utc(2027, 1, 5))];
      expect(betriebsStand(befund, am, verstrichen)).toBe('MIT_BEFUND');
    });
  });

  it('Turnus verstrichen: ab der Fälligkeit der nächsten, nie geplanten Durchführung', () => {
    const letzte = [{ periodeBis: utc(2026, 9, 30) }, { periodeBis: utc(2026, 12, 31) }];
    const seit = (turnus: 'KEIN' | 'JAEHRLICH' | 'QUARTALSWEISE' | 'MONATLICH', am: Date) =>
      turnusVerstrichenSeit(letzte, { turnus, faelligNachTagen: 10 }, am);
    // Bis zur Fälligkeit zählt die letzte Durchführung, wie bei einer geplanten.
    expect(seit('MONATLICH', utc(2027, 2, 10))).toBeNull();
    expect(seit('MONATLICH', utc(2027, 2, 11))).toEqual(utc(2027, 2, 10));
    expect(seit('MONATLICH', utc(2028, 6, 30))).toEqual(utc(2027, 2, 10));
    expect(seit('QUARTALSWEISE', utc(2027, 4, 10))).toBeNull();
    expect(seit('QUARTALSWEISE', utc(2027, 4, 11))).toEqual(utc(2027, 4, 10));
    expect(seit('JAEHRLICH', utc(2028, 1, 10))).toBeNull();
    expect(seit('JAEHRLICH', utc(2028, 1, 11))).toEqual(utc(2028, 1, 10));
    // Weiter geplante Perioden, ohne Turnus, ohne planmäßige Durchführung: kein Verstreichen.
    expect(seit('MONATLICH', utc(2026, 11, 30))).toBeNull();
    expect(seit('KEIN', utc(2028, 6, 30))).toBeNull();
    const nie = { turnus: 'MONATLICH' as const, faelligNachTagen: 10 };
    expect(turnusVerstrichenSeit([], nie, utc(2028, 6, 30))).toBeNull();
  });
});

describe('Feststellung', () => {
  it('blockiert Maßnahmen, solange die §-153-Würdigung aussteht', () => {
    const r = naechsterFeststellungsschritt({
      status: 'IN_WUERDIGUNG',
      auswirkung: 'JA',
      p153Entschieden: false,
      massnahmen: 1,
      massnahmenOffen: 1,
      nachkontrolleOhneBefund: false,
    });
    expect(r.blockiert).toContain('§-153');
  });
  it('schließt nur mit Nachkontrolle ohne Befund', () => {
    const f = {
      status: 'NACHKONTROLLE' as const,
      auswirkung: 'NEIN' as const,
      p153Entschieden: false,
      massnahmen: 1,
      massnahmenOffen: 0,
      nachkontrolleOhneBefund: false,
    };
    expect(naechsterFeststellungsschritt(f).blockiert).not.toBeNull();
    expect(
      naechsterFeststellungsschritt({ ...f, nachkontrolleOhneBefund: true }).blockiert,
    ).toBeNull();
  });
});

describe('Ereignis', () => {
  it('ist erst erledigt, wenn jede Folge erledigt oder verworfen ist', () => {
    expect(ereignisErledigt([])).toBe(false);
    expect(ereignisErledigt([{ status: 'ERLEDIGT' }, { status: 'ANGELEGT' }])).toBe(false);
    expect(ereignisErledigt([{ status: 'ERLEDIGT' }, { status: 'VERWORFEN' }])).toBe(true);
  });
});

describe('§-153-Würdigung offen (eine Regel für alle Lesepfade)', () => {
  const ende = utc(2026, 10, 31);
  const f = {
    auswirkung: 'JA' as const,
    status: 'IN_WUERDIGUNG' as const,
    p153Entscheidung: null as string | null,
    p153EntschiedenAm: null as Date | null,
  };

  it('„weitere Klärung" ist nicht abschließend: die Würdigung bleibt offen', () => {
    expect(p153Abschliessend('WEITERE_KLAERUNG')).toBe(false);
    expect(p153Abschliessend(null)).toBe(false);
    expect(p153Abschliessend('KEINE_PFLICHT')).toBe(true);
    const klaerung = {
      ...f,
      p153Entscheidung: 'WEITERE_KLAERUNG',
      p153EntschiedenAm: utc(2026, 10, 1),
    };
    expect(p153Offen(klaerung, ende)).toBe(true);
  });

  it('abschließende Entscheidung bis zum Stichtag schließt, danach nicht', () => {
    const entschieden = {
      ...f,
      p153Entscheidung: 'BERICHTIGUNG',
      p153EntschiedenAm: utc(2026, 10, 1),
    };
    expect(p153Offen(entschieden, ende)).toBe(false);
    expect(p153Offen(entschieden, utc(2026, 9, 30))).toBe(true);
  });

  it('ohne Steuerwirkung oder verworfen nie offen', () => {
    expect(p153Offen(f, ende)).toBe(true);
    expect(p153Offen({ ...f, auswirkung: 'NEIN' }, ende)).toBe(false);
    expect(p153Offen({ ...f, auswirkung: 'UNKLAR' }, ende)).toBe(true);
    expect(p153Offen({ ...f, status: 'VERWORFEN' }, ende)).toBe(false);
  });
});
