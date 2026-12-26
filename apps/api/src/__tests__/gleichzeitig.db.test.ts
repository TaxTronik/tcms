// =============================================================================
// Gleichzeitige Anfragen über den Dienst (DB_TESTS=1, FP-A8-04): Der Dienst nennt
// `mitTenant` den Mandanten der Anfrage. Langsame Anfragen eines Mandanten belegen
// höchstens die Plätze eines Mandanten (3 von 5), nie alle der Kanzlei.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { mitTenant, type Tx } from '@tcms/db';
import { describe, expect, it } from 'vitest';
import type { Routen } from '../routen';
import { aufbau, bestaetigtSenden } from './hilfen';

const AKTIV = process.env['DB_TESTS'] === '1';

describe.skipIf(!AKTIV)('FP-A8-04: Plätze je Mandant', () => {
  it('zwölf langsame Anfragen halten den anderen Mandanten der Kanzlei nicht auf', async () => {
    const tenant = randomUUID();
    const langsamer = randomUUID();
    const anderer = randomUUID();
    let schluss!: () => void;
    const ende = new Promise<void>((r) => (schluss = r));
    const offen: string[] = [];
    const t = aufbau({
      routen: ((r: Routen<Tx>) =>
        r.route({
          methode: 'POST',
          pfad: '/v1/mandanten/:mandantId/warten',
          handler: async ({ tx, params }) => {
            const { mandantId } = params as { mandantId: string };
            offen.push(mandantId);
            if (mandantId === langsamer) await ende;
            return tx.mandant.count();
          },
        })) as (r: Routen<unknown>) => void,
      daten: { mitTenant, ping: async () => undefined },
    });
    const sende = async (mandantId: string) =>
      (
        await bestaetigtSenden(t.app, {
          methode: 'POST',
          ziel: `/v1/mandanten/${mandantId}/warten`,
          claims: { tnt: tenant, cli: { id: mandantId, bt: true, hb: false } },
        })
      ).status;

    const langsame = Array.from({ length: 12 }, () => sende(langsamer));
    try {
      await expect.poll(() => offen.length, { timeout: 8_000 }).toBeGreaterThanOrEqual(3);
      expect(await sende(anderer)).toBe(200);
      expect(offen).toEqual([langsamer, langsamer, langsamer, anderer]);
    } finally {
      schluss();
    }
    expect(await Promise.all(langsame)).toEqual(Array.from({ length: 12 }, () => 200));
  });
});
