import { describe, expect, it } from 'vitest';
import { DienstFehler, GegenzeichnungFeststellungSchema } from '@tcms/contract';
import { pruefeEingabe as durchfuehrung } from '../bereiche/durchfuehrung/lage';
import { pruefe as feststellungen } from '../bereiche/feststellungen-ereignisse/gemeinsam';
import { pruefeEingabe as lesepfade } from '../bereiche/lesepfade/hilfen';
import { pruefeEingabe as programm } from '../bereiche/programm-beschreibung/gemeinsam';
import { pruefeEingabe as risiken } from '../bereiche/risiken-kontrollen/gemeinsam';
import { pruefeEingabe, type Schema } from '../kern/eingabe';

describe('Eingaben an den Servicegrenzen', () => {
  it('übernimmt die geprüfte Ausgabe des Vertragsschemas', () => {
    expect(pruefeEingabe({ safeParse: () => ({ success: true, data: 'geprüft' }) }, 'roh')).toBe(
      'geprüft',
    );
  });

  it('meldet Grenzen und fehlende Felder auf Deutsch', () => {
    const gueltig = {
      titel: 'Restsaldo Klarna',
      sachverhalt: 'Das Clearingkonto weist einen Restsaldo aus.',
      klasse: 'HINWEIS',
      schwere: 'GERING',
      auswirkung: 'UNKLAR',
      risikoIds: [],
    };
    const felder = (aenderung: object) => {
      try {
        pruefeEingabe(GegenzeichnungFeststellungSchema, { ...gueltig, ...aenderung });
        return null;
      } catch (e) {
        return (e as DienstFehler).felder;
      }
    };
    expect(felder({})).toBeNull();
    expect(felder({ sachverhalt: 'a'.repeat(4001), titel: undefined, klasse: 'X' })).toEqual({
      sachverhalt: ['Höchstens 4.000 Zeichen.'],
      titel: ['Pflichtfeld.'],
      klasse: ['Klasse wählen'],
    });
  });

  it.each([
    ['Durchführung', durchfuehrung, 51],
    ['Feststellungen', feststellungen, 50],
    ['Lesepfade', lesepfade, 50],
    ['Programm', programm, 50],
    ['Risiken', risiken, 50],
  ] as const)(
    '%s gruppiert Feldfehler in Reihenfolge bis zur bisherigen Grenze',
    (_, pruefe, maximal) => {
      const issues = Array.from({ length: 51 }, (_, i) => ({
        path: i < 2 ? [] : ['schritte', i, 'titel'],
        message: String(i),
      }));
      const schema: Schema<unknown> = { safeParse: () => ({ success: false, error: { issues } }) };
      try {
        pruefe(schema, null);
        expect.unreachable('Das Schema hat die Eingabe abgewiesen');
      } catch (e) {
        expect(e).toBeInstanceOf(DienstFehler);
        expect(e).toMatchObject({ code: 'UNGUELTIG', message: 'Eingabe ungültig.' });
        const felder = (e as DienstFehler).felder ?? {};
        expect(felder['eingabe']).toEqual(['0', '1']);
        expect(felder['schritte.2.titel']).toEqual(['2']);
        expect(Object.values(felder).flat()).toHaveLength(maximal);
      }
    },
  );
});
