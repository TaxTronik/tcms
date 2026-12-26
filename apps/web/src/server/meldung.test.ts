// Fehler des Dienstkerns als Meldung der Durchführungs-Actions: die deutschen Hinweise des
// Vertrags in einem Satz.
import { DienstFehler, eingabeMeldung, GegenzeichnungFeststellungSchema } from '@tcms/contract';
import { describe, expect, it } from 'vitest';
import { alsErgebnis } from './durchfuehrung-daten';

const NICHT_GEFUNDEN = 'Durchführung nicht gefunden.';

/** Fehler, wie ihn der Dienstkern aus dem Vertragsschema bildet. */
function schemaFehler(aenderung: Record<string, unknown>): DienstFehler {
  const p = GegenzeichnungFeststellungSchema.safeParse(
    {
      titel: 'Restsaldo Klarna',
      sachverhalt: 'Das Clearingkonto weist einen Restsaldo aus.',
      klasse: 'HINWEIS',
      schwere: 'GERING',
      auswirkung: 'UNKLAR',
      risikoIds: [],
      ...aenderung,
    },
    { error: eingabeMeldung },
  );
  const felder: Record<string, string[]> = {};
  for (const i of p.error?.issues ?? []) (felder[i.path.join('.')] ??= []).push(i.message);
  return new DienstFehler('UNGUELTIG', 'Eingabe ungültig.', felder);
}

describe('alsErgebnis', () => {
  it('nennt bei Überlänge die Grenze auf Deutsch', () => {
    expect(alsErgebnis(schemaFehler({ sachverhalt: 'a'.repeat(4001) }), NICHT_GEFUNDEN)).toEqual({
      fehler: 'Eingabe ungültig: Höchstens 4.000 Zeichen.',
    });
  });

  it('reiht die Hinweise des Vertrags zu einem Satz', () => {
    expect(
      alsErgebnis(
        schemaFehler({ klasse: '', sachverhalt: 'a'.repeat(4001), titel: undefined }),
        NICHT_GEFUNDEN,
      ),
    ).toEqual({
      fehler: 'Eingabe ungültig: Pflichtfeld, Höchstens 4.000 Zeichen, Klasse wählen.',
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
