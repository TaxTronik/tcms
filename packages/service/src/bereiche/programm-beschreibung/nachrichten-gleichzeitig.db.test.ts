// =============================================================================
// Zwei gleichzeitige Abrufe des Postausgangs (DB_TESTS=1): Jeder ändert mehrere
// Nachrichten in einer Anweisung, und die Datenbank sperrt sie in der
// Reihenfolge ihres Plans – über den Index nach Schlüssel, beim Durchlesen der
// Tabelle nach Ablageort. Der Test erzwingt beide Pläne und eine dritte Sitzung,
// die die mittlere Nachricht hält: Ohne feste Reihenfolge der Abrufe hält danach
// jeder die Nachricht, auf die der andere wartet.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient, Tx } from '@tcms/db';
import { bisBlockiertDurch, halteOffen } from '../../__tests__/sperr-hilfen';
import { bestaetigeNachrichtZustellung, ladeOffeneNachrichten } from './nachrichten';
import {
  auditZu,
  baueWelt,
  imSystem,
  inWelt,
  neuerMandant,
  system,
  zweiteVerbindung,
  type Welt,
} from './testwelt';

const AKTIV = process.env['DB_TESTS'] === '1';

/** Planarten der Sitzung für den Rest der Transaktion. */
const nurIndex = async (tx: Tx) => {
  await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
  await tx.$executeRaw`SET LOCAL enable_bitmapscan = off`;
};
const nurTabelle = async (tx: Tx) => {
  await tx.$executeRaw`SET LOCAL enable_indexscan = off`;
  await tx.$executeRaw`SET LOCAL enable_bitmapscan = off`;
};

/**
 * Welt mit drei offenen Hinweisen, deren Reihenfolge in jedem Index (Schlüssel,
 * Zeitpunkt, Mandant) die Umkehrung ihres Ablageorts in der Tabelle ist.
 */
async function weltMitGegenlaeufigerAblage(): Promise<{ w: Welt; ids: string[] }> {
  for (let versuch = 0; versuch < 20; versuch += 1) {
    const w = await baueWelt();
    const dritter = await neuerMandant(w);
    const mandanten = [w.mandantA, w.mandantB, dritter.mandantId].sort();
    const ids = ['a', 'm', 'z'].map((x) => `${x}${randomUUID().replaceAll('-', '')}`.slice(0, 24));
    const basis = Date.now() - 60_000;
    const ablage = await inWelt(w, async (tx) => {
      for (const i of [2, 1, 0]) {
        await tx.nachricht.create({
          data: {
            id: ids[i]!,
            mandantId: mandanten[i]!,
            empfaengerId: w.gv,
            empfaengerArt: 'KONTAKT',
            zweck: 'FREIGABE_ANGEFORDERT',
            betreff: 'Freigabe angefordert',
            text: 'Text',
            daten: {
              freigabeId: 'ckfreigabe0000000000000y',
              art: 'ZIELE',
              titel: 'Z',
              version: null,
            },
            createdAt: new Date(basis + i * 1000),
          },
        });
      }
      return tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Nachricht" ORDER BY ctid`;
    });
    // Freie Plätze früherer Zeilen kann die Datenbank in anderer Folge vergeben.
    if (ablage.map((z) => z.id).join() === [...ids].reverse().join()) return { w, ids };
  }
  throw new Error('Keine gegenläufige Ablage der Nachrichten erreicht');
}

describe.skipIf(!AKTIV)('Gleichzeitige Abrufe des Postausgangs (Service, PostgreSQL)', () => {
  let zweite: PrismaClient;
  let dritte: PrismaClient;

  beforeAll(() => {
    zweite = zweiteVerbindung();
    dritte = zweiteVerbindung();
  });
  afterAll(async () => {
    await zweite?.$disconnect();
    await dritte?.$disconnect();
  });

  it('verklemmen sich nicht, auch wenn die Datenbank die Nachrichten verschieden sperrt', async () => {
    const { w, ids } = await weltMitGegenlaeufigerAblage();
    const halter = await halteOffen({
      tenantId: w.tenantId,
      client: dritte,
      halte: (tx) => tx.$queryRaw`SELECT id FROM "Nachricht" WHERE id = ${ids[1]!} FOR UPDATE`,
    });
    const abruf = (plan: (tx: Tx) => Promise<unknown>, client?: PrismaClient) =>
      imSystem(
        system(w),
        async (ctx) => {
          await plan(ctx.tx);
          return ladeOffeneNachrichten(ctx, {});
        },
        client,
      );
    const erster = abruf(nurIndex);
    let zweiter: ReturnType<typeof abruf> | undefined;
    try {
      await bisBlockiertDurch(w.tenantId, halter.pid);
      zweiter = abruf(nurTabelle, zweite);
      // Der zweite Abruf wartet am ersten oder ebenfalls an der dritten Sitzung.
      await new Promise((r) => setTimeout(r, 300));
    } finally {
      halter.loslassen();
      await halter.ende;
    }
    const laeufe = await Promise.allSettled([erster, zweiter]);
    expect(laeufe.map((l) => (l.status === 'rejected' ? l.reason : l.status))).toEqual([
      'fulfilled',
      'fulfilled',
    ]);
    for (const l of laeufe) {
      if (l.status !== 'fulfilled') continue;
      expect(l.value!.nachrichten.map((n) => n.id)).toEqual(ids);
    }
  });

  it('eine Zustellmeldung wartet nicht auf einen Abruf, der diese Nachricht nicht berührt', async () => {
    const { w, ids } = await weltMitGegenlaeufigerAblage();
    const halter = await halteOffen({
      tenantId: w.tenantId,
      client: dritte,
      halte: (tx) => tx.$queryRaw`SELECT id FROM "Nachricht" WHERE id = ${ids[0]!} FOR UPDATE`,
    });
    const abruf = imSystem(system(w), (ctx) => ladeOffeneNachrichten(ctx, { limit: 1 }), zweite);
    try {
      await bisBlockiertDurch(w.tenantId, halter.pid);
      await imSystem(system(w), (ctx) =>
        bestaetigeNachrichtZustellung(ctx, { nachrichtId: ids[2]! }),
      );
    } finally {
      halter.loslassen();
      await halter.ende;
    }
    expect((await abruf).nachrichten.map((n) => n.id)).toEqual([ids[0]]);
    expect((await auditZu(w, ids[2]!)).map((a) => a.aktion)).toEqual(['tcms.nachricht.zugestellt']);
  });
});
