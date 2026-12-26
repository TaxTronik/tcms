// =============================================================================
// Nachweis-Zählung gegen PostgreSQL (DB_TESTS=1, DATABASE_URL = tcms_app, mit
// Demo-Seed): Lesepfade eines Mandanten und die Neuplanung lesen nur dessen
// Nachweise, nicht den Bestand der Kanzlei. Gemessen wird ohne Zeit an den
// Zeilenzugriffen der Transaktion (`pg_stat_xact_user_tables`); ohne Seq Scan,
// damit nicht die Größe der Testtabelle den Plan bestimmt, und mit Statistik:
// Direkt nach dem Seed kennt der Planer keine, schätzt den Bestand der Kanzlei
// auf wenige Zeilen und läse ihn ganz (im Betrieb hält Autovacuum sie aktuell).
// Dasselbe geschähe, wenn andere Testdateien vorher viele kleine Kanzleien
// anlegten; die Statistik nimmt deshalb fest nur eine an.
// =============================================================================

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { erzeugeClient, type Tx } from '@tcms/db';
import { DEMO_IDS } from '@tcms/db/demo';
import { DEMODATEN_FRIST_MS, sperreDemodaten } from '../__tests__/demodaten-sperre';
import { listeKontrollaufgaben } from '../bereiche/durchfuehrung/lesen';
import { im, kanzlei, kontakt } from '../bereiche/lesepfade/testhilfen';
import { planeDurchfuehrungenNeu } from '../bereiche/risiken-kontrollen/planung';
import { zaehleNachweise } from './nachweis-zahl';
import { ladeKontext } from './tcms-kontext';

const AKTIV = process.env['DB_TESTS'] === '1';
const FREMDE = 400;

class Zurueck extends Error {}

async function gelesen(tx: Tx): Promise<number> {
  const [z] = await tx.$queryRaw<{ n: number }[]>`
    SELECT (seq_tup_read + coalesce(idx_tup_fetch, 0))::int AS n
      FROM pg_stat_xact_user_tables WHERE relname = 'Nachweis'`;
  return z!.n;
}

/** Statistik der Tabelle erneuern; das darf nur ihr Eigentümer (`DATABASE_OWNER_URL`). */
async function erneuereStatistik(): Promise<void> {
  const eigentuemer = erzeugeClient(process.env['DATABASE_OWNER_URL']);
  try {
    await eigentuemer.$executeRaw`ANALYZE "Nachweis"`;
    await eigentuemer.$queryRaw`
      SELECT pg_restore_attribute_stats(
        'schemaname', 'public', 'relname', 'Nachweis', 'attname', 'tenant_id',
        'inherited', false, 'null_frac', 0::real, 'avg_width', 16, 'n_distinct', 1::real)`;
  } finally {
    await eigentuemer.$disconnect();
  }
}

/** Legt `FREMDE` Nachweise beim Mandanten „Beispiel Elektronik“ an, misst `fn` und verwirft alles. */
async function zugriffe(
  akteur: Parameters<typeof im>[0],
  fn: (ctx: Parameters<Parameters<typeof im>[1]>[0]) => Promise<unknown>,
): Promise<{ vorher: number; danach: number }> {
  let ergebnis: { vorher: number; danach: number } | null = null;
  await im(akteur, async (ctx) => {
    await ctx.tx.$executeRaw`SET LOCAL enable_seqscan = off`;
    const messe = async () => {
      const start = await gelesen(ctx.tx);
      await fn(ctx);
      return (await gelesen(ctx.tx)) - start;
    };
    const vorher = await messe();
    const fremd = await ctx.tx.durchfuehrung.findFirstOrThrow({
      where: { kontrolle: { programm: { mandantId: DEMO_IDS.elektronik } } },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    await ctx.tx.nachweis.createMany({
      data: Array.from({ length: FREMDE }, (_, i) => ({
        durchfuehrungId: fremd.id,
        dokumentId: `fremd-${i}`,
        dateiname: 'fremd.pdf',
        mime: 'application/pdf',
        groesse: 1,
        sha256: 'a'.repeat(64),
        hochgeladenVon: DEMO_IDS.anna,
      })),
    });
    ergebnis = { vorher, danach: await messe() };
    throw new Zurueck();
  }).catch((e: unknown) => {
    if (!(e instanceof Zurueck)) throw e;
  });
  return ergebnis!;
}

describe.skipIf(!AKTIV)('Nachweis-Zählung nur für die geladenen Durchführungen', () => {
  let entsperren: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    entsperren = await sperreDemodaten();
    await erneuereStatistik();
  }, DEMODATEN_FRIST_MS);
  afterAll(async () => {
    await entsperren?.();
  });

  const anna = kanzlei(DEMO_IDS.anna, DEMO_IDS.outdoor, { admin: true });

  it('Kontext eines Mandanten liest keine Nachweise anderer Mandanten', async () => {
    const z = await zugriffe(anna, (ctx) => ladeKontext(ctx, { mandantId: DEMO_IDS.outdoor }));
    expect(z.vorher).toBeGreaterThan(0);
    expect(z.danach).toBe(z.vorher);
  });

  it('Portal-Aufgaben lesen keine Nachweise anderer Mandanten', async () => {
    const z = await zugriffe(kontakt(DEMO_IDS.jana, DEMO_IDS.outdoor), (ctx) =>
      listeKontrollaufgaben(ctx, { mandantId: DEMO_IDS.outdoor }),
    );
    expect(z.danach).toBe(z.vorher);
  });

  it('Neuplanung einer Kontrolle liest keine Nachweise anderer Mandanten', async () => {
    const z = await zugriffe(anna, async ({ tx }) => {
      const k = await tx.kontrolle.findFirstOrThrow({
        where: {
          programm: { mandantId: DEMO_IDS.outdoor },
          staende: { some: { gueltigBis: null, vorlageTurnus: 'MONATLICH' } },
        },
        orderBy: { code: 'asc' },
        include: { staende: { where: { gueltigBis: null }, orderBy: { id: 'asc' } } },
      });
      const heute = new Date('2026-10-16T00:00:00Z');
      await planeDurchfuehrungenNeu(tx, {
        programmId: k.programmId,
        kontrolleId: k.id,
        code: k.code,
        standId: k.staende[0]!.id,
        faelligNachTagen: k.staende[0]!.faelligNachTagen,
        turnusVorher: 'MONATLICH',
        turnusNachher: 'MONATLICH',
        heute,
        zeitpunkt: heute,
        anlass: 'Test',
      });
    });
    expect(z.danach).toBe(z.vorher);
  });

  it('zählt je Durchführung ohne entfernte, mit Stichtag nur bis dahin angehängte', async () => {
    const pruefung = im(anna, async ({ tx }) => {
      const [a, b] = await tx.durchfuehrung.findMany({
        where: {
          kontrolle: { programm: { mandantId: DEMO_IDS.outdoor } },
          nachweise: { none: {} },
        },
        orderBy: { id: 'asc' },
        take: 2,
        select: { id: true },
      });
      const neu = (tag: string, entferntAm: Date | null = null) => ({
        durchfuehrungId: a!.id,
        dokumentId: `n-${tag}-${entferntAm ? 'weg' : 'da'}`,
        dateiname: 'n.pdf',
        mime: 'application/pdf',
        groesse: 1,
        sha256: 'b'.repeat(64),
        hochgeladenVon: DEMO_IDS.anna,
        hochgeladenAm: new Date(`${tag}T23:30:00.500Z`),
        entferntAm,
        entferntVon: entferntAm && DEMO_IDS.anna,
      });
      await tx.nachweis.createMany({
        data: [
          neu('2026-08-01'),
          neu('2026-08-02'),
          neu('2026-08-03'),
          neu('2026-08-01', new Date('2026-08-05T00:00:00Z')),
        ],
      });
      const ids = [a!.id, b!.id];
      expect(await zaehleNachweise(tx, ids)).toEqual(new Map([[a!.id, 3]]));
      expect(await zaehleNachweise(tx, ids, new Date('2026-08-02T23:30:00.500Z'))).toEqual(
        new Map([[a!.id, 2]]),
      );
      expect(await zaehleNachweise(tx, ids, new Date('2026-08-02T23:30:00.499Z'))).toEqual(
        new Map([[a!.id, 1]]),
      );
      expect(await zaehleNachweise(tx, [])).toEqual(new Map());
      throw new Zurueck();
    });
    await expect(pruefung).rejects.toBeInstanceOf(Zurueck);
  });
});
