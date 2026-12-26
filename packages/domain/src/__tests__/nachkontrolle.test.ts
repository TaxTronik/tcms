import { describe, expect, it } from 'vitest';
import {
  nachkontrolleLage,
  naechsterFeststellungsschritt,
  type NachkontrolleZeile,
} from '../index';

const am = (tag: number, stunde = 10) => new Date(Date.UTC(2026, 9, tag, stunde));

const zeile = (id: string, z: Partial<NachkontrolleZeile> = {}): NachkontrolleZeile => ({
  id,
  nachtragZuId: null,
  status: 'OHNE_BEFUND',
  gegengezeichnetVon: 'pruefer',
  eingereichtAm: am(16),
  abgeschlossenAm: am(17),
  angelegtAm: am(15),
  ...z,
});
const massnahme = (angelegt: number, erledigt: number | null) => ({
  angelegtAm: am(angelegt),
  erledigtAm: erledigt === null ? null : am(erledigt),
});

describe('Maßgeblicher Stand der Nachkontrolle', () => {
  const nk = zeile('nk');

  it('ohne Befund, gegengezeichnet und nach der letzten Maßnahme: schließbar, nicht ersetzbar', () => {
    expect(nachkontrolleLage(nk, [nk], [massnahme(1, 14)])).toEqual({
      massgeblichId: 'nk',
      status: 'OHNE_BEFUND',
      ueberholt: false,
      ohneBefund: true,
      ersetzbar: false,
    });
    expect(nachkontrolleLage({ ...nk, gegengezeichnetVon: null }, [], []).ohneBefund).toBe(false);
  });

  it('Maßnahme nach der Ausführung angelegt oder erledigt: überholt, neue Nachkontrolle möglich', () => {
    for (const m of [massnahme(20, null), massnahme(20, 28), massnahme(1, 17)]) {
      expect(nachkontrolleLage(nk, [nk], [massnahme(1, 14), m])).toMatchObject({
        ueberholt: true,
        ohneBefund: false,
        ersetzbar: true,
      });
    }
    // Es zählt die Ausführung (Einreichung), nicht die spätere Gegenzeichnung; gleicher Zeitpunkt genügt.
    expect(nachkontrolleLage(nk, [nk], [massnahme(1, 16)]).ueberholt).toBe(false);
  });

  it('noch nicht ausgeführt oder zurückgewiesen: nie überholt; eingereicht: überholt, aber erst nach dem Abschluss ersetzbar', () => {
    const m = [massnahme(20, 28)];
    for (const status of ['GEPLANT', 'FAELLIG', 'IN_DURCHFUEHRUNG', 'ZURUECKGEWIESEN'] as const) {
      expect(nachkontrolleLage({ ...nk, status }, [], m)).toMatchObject({
        ueberholt: false,
        ersetzbar: false,
      });
    }
    expect(nachkontrolleLage({ ...nk, status: 'ZUR_GEGENZEICHNUNG' }, [], m)).toMatchObject({
      ueberholt: true,
      ersetzbar: false,
    });
  });

  it('der letzte Nachtrag ist maßgeblich, auch über Stufen und unabhängig von der Reihenfolge', () => {
    const n1 = zeile('n1', { nachtragZuId: 'nk', status: 'MIT_BEFUND', angelegtAm: am(18) });
    const n2 = zeile('n2', { nachtragZuId: 'n1', status: 'OHNE_BEFUND', angelegtAm: am(19) });
    const fremd = zeile('x', { nachtragZuId: 'y', status: 'MIT_BEFUND', angelegtAm: am(30) });
    expect(nachkontrolleLage(nk, [fremd, n1, nk], [])).toMatchObject({
      massgeblichId: 'n1',
      status: 'MIT_BEFUND',
      ohneBefund: false,
      ersetzbar: true,
    });
    for (const zeilen of [
      [nk, n1, n2],
      [n2, n1, fremd, nk],
    ]) {
      expect(nachkontrolleLage(nk, zeilen, [])).toMatchObject({
        massgeblichId: 'n2',
        ohneBefund: true,
        ersetzbar: false,
      });
    }
  });

  it('verzweigter Altbestand: der zuletzt abgeschlossene Nachtrag zählt, nicht Stufe oder Anlage', () => {
    const n1 = zeile('n1', { nachtragZuId: 'nk', angelegtAm: am(18), abgeschlossenAm: am(19) });
    const zweig = (zweiter: number, dritter: number) => [
      zeile('n2', { nachtragZuId: 'n1', angelegtAm: am(20), abgeschlossenAm: am(zweiter) }),
      n1,
      zeile('n3', {
        nachtragZuId: 'nk',
        status: 'MIT_BEFUND',
        angelegtAm: am(21),
        abgeschlossenAm: am(dritter),
      }),
    ];
    for (const [zweiter, dritter, id] of [
      [22, 23, 'n3'],
      [24, 23, 'n2'],
    ] as const) {
      const zeilen = zweig(zweiter, dritter);
      expect(nachkontrolleLage(nk, zeilen, []).massgeblichId).toBe(id);
      expect(nachkontrolleLage(nk, zeilen.reverse(), []).massgeblichId).toBe(id);
    }
    // Ein Nachtrag zählt nie vor seinem Vorgänger, auch wenn die Uhr zurücklief.
    const zurueck = zeile('n2', {
      nachtragZuId: 'n1',
      status: 'MIT_BEFUND',
      angelegtAm: am(18, 1),
      abgeschlossenAm: am(18, 2),
    });
    expect(nachkontrolleLage(nk, [n1, zurueck], []).massgeblichId).toBe('n2');
  });

  it('ein offener Nachtrag geht allen vor; ein Nachtrag heilt eine überholte Nachkontrolle nicht', () => {
    const offen = zeile('n1', { nachtragZuId: 'nk', status: 'FAELLIG', angelegtAm: am(18) });
    const spaeter = zeile('n2', { nachtragZuId: 'nk', angelegtAm: am(19) });
    expect(nachkontrolleLage(nk, [offen, spaeter], [])).toMatchObject({
      massgeblichId: 'n1',
      ohneBefund: false,
      ersetzbar: false,
    });
    const nachtrag = zeile('n3', { nachtragZuId: 'nk', angelegtAm: am(29), eingereichtAm: am(30) });
    expect(nachkontrolleLage(nk, [nachtrag], [massnahme(20, 28)])).toMatchObject({
      massgeblichId: 'n3',
      ueberholt: true,
      ohneBefund: false,
      ersetzbar: true,
    });
  });

  it('ein entfallener Nachtrag verdrängt weder das Original noch einen früheren Nachtrag', () => {
    const entfallen = zeile('n1', {
      nachtragZuId: 'nk',
      status: 'ENTFALLEN',
      angelegtAm: am(19),
      gegengezeichnetVon: null,
      eingereichtAm: null,
    });
    expect(nachkontrolleLage(nk, [entfallen], [])).toMatchObject({
      massgeblichId: 'nk',
      status: 'OHNE_BEFUND',
      ohneBefund: true,
      ersetzbar: false,
    });
    const frueher = zeile('n0', { nachtragZuId: 'nk', status: 'MIT_BEFUND', angelegtAm: am(18) });
    expect(nachkontrolleLage(nk, [entfallen, frueher], [])).toMatchObject({
      massgeblichId: 'n0',
      ohneBefund: false,
      ersetzbar: true,
    });
    // Entfallen ist die Nachkontrolle selbst: kein Ergebnis, eine neue tritt an ihre Stelle.
    expect(nachkontrolleLage({ ...nk, status: 'ENTFALLEN' }, [], [])).toMatchObject({
      status: 'ENTFALLEN',
      ohneBefund: false,
      ersetzbar: true,
    });
  });

  it('ein Kreis in den Daten beendet die Suche', () => {
    const a = zeile('a', { nachtragZuId: 'b' });
    const b = zeile('b', { nachtragZuId: 'a' });
    expect(nachkontrolleLage(a, [a, b], []).massgeblichId).toBe('b');
  });

  it('der Sperrgrund nennt die überholte Nachkontrolle', () => {
    const f = {
      status: 'NACHKONTROLLE' as const,
      auswirkung: 'NEIN' as const,
      p153Entschieden: false,
      massnahmen: 1,
      massnahmenOffen: 0,
      nachkontrolleOhneBefund: false,
    };
    expect(naechsterFeststellungsschritt({ ...f, nachkontrolleUeberholt: true }).blockiert).toMatch(
      /erneute Nachkontrolle/,
    );
    expect(naechsterFeststellungsschritt(f).blockiert).toMatch(/gegengezeichnet fehlt/);
  });
});
