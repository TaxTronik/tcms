// Fehler des Dienstkerns als Meldung der Durchführungs-Actions: deutsche Hinweise des Vertrags
// bleiben, Standardtexte von zod erscheinen nie in der Oberfläche.
import { DienstFehler, GegenzeichnungFeststellungSchema } from '@tcms/contract';
import { describe, expect, it } from 'vitest';
import { alsErgebnis } from './durchfuehrung-daten';

const NICHT_GEFUNDEN = 'Durchführung nicht gefunden.';

/** Fehler, wie ihn der Dienstkern aus dem Vertragsschema bildet. */
function schemaFehler(aenderung: Record<string, unknown>): DienstFehler {
  const p = GegenzeichnungFeststellungSchema.safeParse({
    titel: 'Restsaldo Klarna',
    sachverhalt: 'Das Clearingkonto weist einen Restsaldo aus.',
    klasse: 'HINWEIS',
    schwere: 'GERING',
    auswirkung: 'UNKLAR',
    risikoIds: [],
    ...aenderung,
  });
  const felder: Record<string, string[]> = {};
  for (const i of p.error?.issues ?? []) (felder[i.path.join('.')] ??= []).push(i.message);
  return new DienstFehler('UNGUELTIG', 'Eingabe ungültig.', felder);
}

describe('alsErgebnis', () => {
  it('nennt bei Überlänge die Grenze auf Deutsch', () => {
    expect(alsErgebnis(schemaFehler({ sachverhalt: 'a'.repeat(4001) }), NICHT_GEFUNDEN)).toEqual({
      fehler: 'Eingabe ungültig: Text zu lang (höchstens 4.000 Zeichen).',
    });
  });

  it('behält die Hinweise des Vertrags und lässt Standardtexte weg', () => {
    expect(
      alsErgebnis(
        schemaFehler({ klasse: '', sachverhalt: 'kurz', risikoIds: [1] }),
        NICHT_GEFUNDEN,
      ),
    ).toEqual({
      fehler: 'Eingabe ungültig: Sachverhalt: mindestens 20 Zeichen, Klasse wählen.',
    });
    expect(alsErgebnis(schemaFehler({ risikoIds: [1] }), NICHT_GEFUNDEN)).toEqual({
      fehler: 'Bitte die Eingaben prüfen.',
    });
  });

  it('fachliche Fehler und nicht sichtbare Objekte bleiben unverändert', () => {
    expect(
      alsErgebnis(
        new DienstFehler('UNGUELTIG', 'Feststellung unvollständig.', { risiko: ['Risiko wählen'] }),
        NICHT_GEFUNDEN,
      ),
    ).toEqual({ fehler: 'Feststellung unvollständig: Risiko wählen.' });
    expect(alsErgebnis(new DienstFehler('NICHT_GEFUNDEN'), NICHT_GEFUNDEN)).toEqual({
      fehler: NICHT_GEFUNDEN,
    });
  });
});
