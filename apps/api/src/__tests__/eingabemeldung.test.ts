// =============================================================================
// `felder` einer 400-Antwort (ohne Datenbank): Pfadparameter, Query und Body melden
// Fehler auf Deutsch, nie mit dem englischen Standardtext von zod. Jede Fehlerart jedes
// Endpunkts prüft `packages/contract/src/__tests__/eingabemeldungen.test.ts`; hier, dass
// der HTTP-Dienst die Meldungen an allen drei Stellen verwendet.
// =============================================================================

import { ENDPUNKTE } from '@tcms/contract';
import { describe, expect, it } from 'vitest';
import { aufbau, bestaetigtSenden, json, MANDANT } from './hilfen';

const nie = async (): Promise<never> => {
  throw new Error('Die Route darf ungültige Eingaben nie sehen');
};
const t = aufbau({
  routen: (r) => {
    r.endpunkt(ENDPUNKTE.kontextLesen, nie);
    r.endpunkt(ENDPUNKTE.feststellungVerwerfenBeantragen, nie);
  },
});

describe('Feldmeldungen des HTTP-Dienstes', () => {
  it('Query, Body und Pfadparameter: deutsche Meldungen', async () => {
    const basis = `/v1/mandanten/${MANDANT}`;
    const verwerfen = (feststellungId: string, body: unknown) => ({
      methode: 'POST' as const,
      ziel: ENDPUNKTE.feststellungVerwerfenBeantragen.pfad
        .replace(':mandantId', MANDANT)
        .replace(':feststellungId', feststellungId),
      body: JSON.stringify(body),
    });
    const id = 'ckfeststellung0000000001';
    for (const [anfrage, felder] of [
      [
        { ziel: `${basis}/kontext?stand=gestern` },
        { stand: ['Bitte ein gültiges Datum angeben.'] },
      ],
      [{ ziel: `${basis}/kontext?zeit=1` }, { _: ['Unbekannte Felder: zeit.'] }],
      [
        verwerfen(id, { begruendung: 'a'.repeat(100_001) }),
        { begruendung: [expect.stringMatching(/^Höchstens [\d.]+ Zeichen\.$/)] },
      ],
      [verwerfen(id, {}), { begruendung: ['Pflichtfeld.'] }],
      [verwerfen(id, []), { _: ['Ungültige Eingabe.'] }],
      [
        verwerfen('x', { begruendung: 'Doppelt erfasst, bereits an anderer Stelle geführt.' }),
        { feststellungId: ['Ungültige ID'] },
      ],
    ] as const) {
      const r = await bestaetigtSenden(t.app, anfrage);
      expect(r.status, anfrage.ziel).toBe(400);
      expect(await json(r)).toEqual({ ok: false, fehler: { code: 'UNGUELTIG', felder } });
    }
  });
});
