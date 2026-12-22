// Gesehener Stand als Pflichtfeld (TS-05): Eingaben, die einen Stand ersetzen oder
// abschließen, nennen sein Merkmal. Fehlt es oder ist es kein SHA-256, weist der
// Vertrag die Eingabe ab; den Vergleich unter der Zeilensperre prüft der Dienst.
import { describe, expect, it } from 'vitest';
import {
  AbschnittSpeichernBodySchema,
  DurchfuehrungBestaetigenBodySchema,
  ENDPUNKTE,
  GegenzeichnenBodySchema,
  WuerdigungBodySchema,
} from '../index';

const SHA = 'a'.repeat(64);

const faelle = [
  {
    name: 'Abschnitt der CMS-Beschreibung speichern',
    schema: AbschnittSpeichernBodySchema,
    endpunkt: ENDPUNKTE.beschreibungsabschnittSpeichern,
    ohne: { key: 'kultur', bloecke: [{ typ: 'text', text: 'Kultur' }] },
  },
  {
    name: 'Durchführung gegenzeichnen',
    schema: GegenzeichnenBodySchema,
    endpunkt: ENDPUNKTE.durchfuehrungGegenzeichnen,
    ohne: {},
  },
  {
    name: 'Kontrollaufgabe beim Mandanten bestätigen',
    schema: DurchfuehrungBestaetigenBodySchema,
    endpunkt: ENDPUNKTE.portalAufgabeBestaetigen,
    ohne: {},
  },
  {
    name: 'Würdigungsangaben ändern',
    schema: WuerdigungBodySchema,
    endpunkt: ENDPUNKTE.wuerdigungAktualisieren,
    ohne: { schwere: 'HOCH', auswirkung: 'JA', ursache: null },
  },
];

describe('Gesehener Stand als Pflichtfeld (TS-05)', () => {
  it.each(faelle)('$name: `bisher` ist Pflicht und ein SHA-256', ({ schema, endpunkt, ohne }) => {
    expect(endpunkt.bodySchema).toBe(schema);
    expect(schema.parse({ ...ohne, bisher: SHA })).toEqual({ ...ohne, bisher: SHA });
    expect(schema.safeParse(ohne).success).toBe(false);
    for (const bisher of [null, '', 'gesehen', SHA.toUpperCase(), SHA.slice(1), `${SHA}0`]) {
      expect(schema.safeParse({ ...ohne, bisher }).success, String(bisher)).toBe(false);
    }
  });
});
