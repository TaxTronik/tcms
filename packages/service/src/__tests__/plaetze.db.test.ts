// =============================================================================
// Plätze gleichzeitiger Transaktionen im Dienstkern (ADR 0001 §4): `imDienst`
// nennt `mitTenant` den Mandanten des Akteurs. Anfragen an einen Mandanten, die
// aufeinander warten (Sperren, große Kontexte), belegen damit nie alle Plätze
// der Kanzlei. Die Grenze selbst prüft packages/db (plaetze.db.test.ts).
// =============================================================================

import { randomUUID } from 'node:crypto';
import { DienstFehler, type Akteur } from '@tcms/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  imDienst,
  keinPersonenVerzeichnis,
  echteUhr,
  plaetzeVon,
  type DienstPorts,
} from '../kontext';

const AKTIV = process.env['DB_TESTS'] === '1';

const PORTS: DienstPorts = {
  uhr: echteUhr,
  personen: keinPersonenVerzeichnis,
  ablage: { annehmen: () => Promise.reject(new Error('keine Ablage')) },
};

const tenantId = randomUUID();
const kanzlei = (mandantId: string | null): Akteur => ({
  art: 'KANZLEI',
  tenantId,
  id: randomUUID(),
  name: 'Anna Muster',
  istAdmin: false,
  istBerufstraeger: false,
  mandant: mandantId
    ? { id: mandantId, zustaendigBerufstraeger: false, hauptbearbeitung: false }
    : null,
});
const kontakt = (mandantId: string): Akteur => ({
  art: 'MANDANT',
  tenantId,
  id: randomUUID(),
  name: 'Jana Beispiel',
  mandantId,
});

describe('plaetzeVon', () => {
  it('nennt den Mandanten der Kanzleiperson bzw. des Kontakts, sonst nichts', () => {
    const m = randomUUID();
    expect(plaetzeVon(kanzlei(m))).toEqual({ teilId: m });
    expect(plaetzeVon(kontakt(m))).toEqual({ teilId: m });
    expect(plaetzeVon(kanzlei(null))).toEqual({});
    expect(plaetzeVon({ art: 'SYSTEM', tenantId, id: randomUUID(), name: 'Dienst' })).toEqual({});
  });

  it('Nil-UUID: vertragsgültig, aber kein Mandant → NICHT_GEFUNDEN', () => {
    const nil = '00000000-0000-0000-0000-000000000000';
    const codeVon = (a: Akteur) => {
      try {
        plaetzeVon(a);
        return null;
      } catch (e) {
        return e instanceof DienstFehler ? e.code : e;
      }
    };
    expect(codeVon(kanzlei(nil))).toBe('NICHT_GEFUNDEN');
    expect(codeVon(kontakt(nil))).toBe('NICHT_GEFUNDEN');
  });
});

describe.skipIf(!AKTIV)('imDienst: Plätze je Mandant', () => {
  let los: () => void = () => undefined;
  let laeufe: Promise<void>[] = [];
  afterEach(async () => {
    los();
    await Promise.all(laeufe);
    laeufe = [];
  });

  it('fünf wartende Anfragen an einen Mandanten lassen einem anderen einen Platz', async () => {
    const schranke = new Promise<void>((r) => (los = r));
    const mandant = randomUUID();
    let begonnen = 0;
    // Kanzlei und Portal zählen zum selben Mandanten.
    laeufe = [1, 2, 3, 4, 5].map((i) =>
      imDienst(i % 2 ? kanzlei(mandant) : kontakt(mandant), PORTS, async () => {
        begonnen++;
        await schranke;
      }),
    );
    await vi.waitFor(() => expect(begonnen).toBe(3));
    // Ohne Mandant belegten die fünf alle Plätze der Kanzlei, und diese Anfrage wartete vergeblich.
    const andere = imDienst(kanzlei(randomUUID()), PORTS, async () => 'frei', { maxWaitMs: 1_000 });
    await expect(andere).resolves.toBe('frei');
    expect(begonnen).toBe(3);
  });
});
