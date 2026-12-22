// =============================================================================
// Datenbankfehler ungültiger Texteingaben im Dienstkern (RT4-T-08): `imDienst`
// und `imSystemdienst` übersetzen 22021 (NUL in TEXT), 22P05 (NUL in JSONB)
// und 22P02 (ungültige Darstellung), dazu 22007 und 22008 (kein Kalendertag,
// Befund 50) in `UNGUELTIG` ohne Werte in der Meldung;
// andere Datenbankfehler bleiben unverändert (fail closed, kein Verschleiern).
// Die Eingaben selbst weist schon der Vertrag ab; dies ist die zweite Linie.
// =============================================================================

import { dbAbgewiesen } from '@tcms/db/testhilfe';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  baueWelt,
  btA,
  fehlerVon,
  im,
  imSystem,
  system,
  type Welt,
} from '../bereiche/programm-beschreibung/testwelt';
import type { DienstKontext, SystemKontext } from '../kontext';

const AKTIV = process.env['DB_TESTS'] === '1';
const WERT = 'Geheimer Wert \u0000';

/** Code und Meldung des `DienstFehler`; jeder andere Fehler schlägt durch. */
const eingabefehler = async (p: Promise<unknown>) => {
  const f = await fehlerVon(p);
  return [f.code, f.message];
};

describe.skipIf(!AKTIV)('Dienstkern: Datenbankfehler ungültiger Texteingaben', () => {
  let w: Welt;
  beforeAll(async () => {
    w = await baueWelt();
  });

  const ZEICHEN = 'Die Eingabe enthält Zeichen, die nicht gespeichert werden können.';
  const DATUM = 'Die Eingabe enthält ein ungültiges Datum.';
  const laeufe: [string, string, (tx: DienstKontext['tx']) => Promise<unknown>][] = [
    ['22021 NUL in TEXT', ZEICHEN, (tx) => tx.$queryRaw`SELECT ${WERT}::text AS x`],
    [
      '22P05 NUL in JSONB',
      ZEICHEN,
      (tx) => tx.$queryRaw`SELECT ${JSON.stringify({ a: WERT })}::jsonb AS x`,
    ],
    [
      '22P02 ungültige Darstellung',
      ZEICHEN,
      (tx) => tx.$queryRaw`SELECT ${'Geheimer Wert'}::uuid AS x`,
    ],
    ['22007 kein Datum', DATUM, (tx) => tx.$queryRaw`SELECT ${'Geheimer Wert'}::text::date AS x`],
    [
      '22008 Jahr 0000 (Befund 50)',
      DATUM,
      (tx) => tx.$queryRaw`SELECT ${'0000-01-01'}::text::date AS x`,
    ],
  ];

  it.each(laeufe)('Person: %s → UNGUELTIG „%s“', async (_n, meldung, lauf) => {
    expect(await eingabefehler(im(btA(w), (ctx) => lauf(ctx.tx)))).toEqual(['UNGUELTIG', meldung]);
  });

  it.each(laeufe)('Systemakteur: %s → UNGUELTIG „%s“', async (_n, meldung, lauf) => {
    expect(await eingabefehler(imSystem(system(w), (ctx: SystemKontext) => lauf(ctx.tx)))).toEqual([
      'UNGUELTIG',
      meldung,
    ]);
  });

  it('andere Datenbankfehler bleiben unverändert (Division durch null)', async () => {
    await dbAbgewiesen(
      im(btA(w), (ctx) => ctx.tx.$queryRaw`SELECT 1 / ${0}::int AS x`),
      { sqlstate: '22012', meldung: 'division by zero' },
    );
  });
});
