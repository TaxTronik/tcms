// =============================================================================
// Last am Tor mit echter Datenbank (DB_TESTS=1, Demo-Seed; Befund 4): zehn
// gleichzeitige Portfolio-Anfragen gegen einen Pool mit drei Verbindungen. Der
// Test hält die laufenden Transaktionen fest und zählt sie, statt Zeiten zu
// messen: Nur zwei Portfolios belegen eine Verbindung, eine kleine Anfrage
// kommt währenddessen durch, und danach sind alle zehn beantwortet.
// =============================================================================

import type { PortfolioAntwort } from '@tcms/contract';
import { erzeugeClient, mitTenant, type Tx } from '@tcms/db';
import { DEMO_IDS, DEMO_MANDANTEN, DEMO_TENANT_ID } from '@tcms/db/demo';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { Datenzugriff } from '../app';
import type { Routen } from '../routen';
import { registriereAlle } from '../routen/index';
import { TOR_GRENZEN } from '../tor';
import { aufbau, bestaetigtSenden, json, TEST_CODES } from './hilfen';

const AKTIV = process.env['DB_TESTS'] === '1';
const ANFRAGEN = 10;

describe.skipIf(!AKTIV)('Portfolio unter Last', () => {
  // Fünf Verbindungen: drei Plätze je Kanzlei, zwei für Listen (Tor), einer für die kleine Anfrage.
  const client = AKTIV ? erzeugeClient(process.env['DATABASE_URL'], { max: 5 }) : null;
  afterAll(() => client?.$disconnect());

  it('zehn Portfolios und eine kleine Anfrage: alle beantwortet, höchstens zwei zugleich', async () => {
    let freigeben!: () => void;
    const schranke = new Promise<void>((r) => (freigeben = r));
    let offen = 0;
    let hoechstens = 0;
    const daten: Datenzugriff<Tx> = {
      mitTenant: (tenantId, fn) =>
        mitTenant(
          tenantId,
          async (tx) => {
            hoechstens = Math.max(hoechstens, ++offen);
            try {
              return await fn(tx);
            } finally {
              offen--;
            }
          },
          { client: client!, maxWaitMs: 2_000 },
        ),
      ping: async () => undefined,
    };
    const t = aufbau({
      daten: daten as Datenzugriff,
      routen: (r) => {
        const echte = r as unknown as Routen<Tx>;
        registriereAlle(
          {
            ...echte,
            // Das Portfolio wartet mit offener Transaktion, bis der Test es freigibt.
            endpunkt: (e, handler) =>
              echte.endpunkt(
                e,
                e.name === 'portfolioLesen'
                  ? async (rc) => {
                      await schranke;
                      return handler(rc);
                    }
                  : handler,
              ),
          },
          { codes: TEST_CODES },
        );
      },
    });
    const person = { tnt: DEMO_TENANT_ID, sub: DEMO_IDS.anna, rol: { adm: true, bt: true } };
    const mandantIds = DEMO_MANDANTEN.map((m) => m.id);
    const antworten = Array.from({ length: ANFRAGEN }, () =>
      bestaetigtSenden(t.app, {
        methode: 'POST',
        ziel: '/v1/portfolio',
        body: JSON.stringify({ mandantIds }),
        claims: { ...person, cli: undefined },
      }),
    );
    await vi.waitFor(() => expect(offen).toBe(TOR_GRENZEN.gleichzeitig));

    const klein = await bestaetigtSenden(t.app, {
      ziel: `/v1/mandanten/${DEMO_IDS.outdoor}/ereignisse`,
      claims: { ...person, cli: { id: DEMO_IDS.outdoor, bt: true, hb: false } },
    });
    expect(klein.status).toBe(200);
    // Zwei Portfolios und die kleine Anfrage; die übrigen acht warten ohne Verbindung.
    expect(hoechstens).toBe(TOR_GRENZEN.gleichzeitig + 1);

    freigeben();
    for (const r of await Promise.all(antworten)) {
      expect(r.status).toBe(200);
      const { zeilen } = (await json(r))['daten'] as PortfolioAntwort;
      expect(zeilen).toHaveLength(mandantIds.length);
    }
    expect(hoechstens).toBe(TOR_GRENZEN.gleichzeitig + 1);
  }, 60_000);
});
