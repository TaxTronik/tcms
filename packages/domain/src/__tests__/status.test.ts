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

const planmaessig = { ausserplanmaessig: false, nachkontrollen: [], gegengezeichnetVon: 'pruefer' };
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

  describe('planmäßige und außerplanmäßige Durchführungen getrennt (Befund 2)', () => {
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

    it('verstrichener Turnus: ein früheres „ohne Befund“ trägt nicht mehr, ein Befund bleibt (Befund 19)', () => {
      const am = utc(2027, 6, 30);
      const verstrichen = { ...MONATLICH, verstrichen: true };
      const ok = [monat(12, 'OHNE_BEFUND', utc(2027, 1, 5))];
      expect(betriebsStand(ok, am, MONATLICH)).toBe('OK');
      expect(betriebsStand(ok, am, verstrichen)).toBe('KEINE');
      const befund = [monat(12, 'MIT_BEFUND', utc(2027, 1, 5))];
      expect(betriebsStand(befund, am, verstrichen)).toBe('MIT_BEFUND');
    });
  });

  it('Turnus verstrichen: ab der Fälligkeit der nächsten, nie geplanten Durchführung (Befund 19)', () => {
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
