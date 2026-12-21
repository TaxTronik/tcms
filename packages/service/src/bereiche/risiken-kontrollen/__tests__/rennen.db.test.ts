// Gleichzeitige Änderungen an Risiken derselben Kontrolle (Befund 16): Der Plan
// folgt immer den festgeschriebenen Ständen, egal wer zuerst wartet.
import { afterAll, describe, expect, it } from 'vitest';
import type { PrismaClient, Tx } from '@tcms/db';
import { mitTenant } from '@tcms/db';
import { bisWartend } from '../../../__tests__/sperr-hilfen';
import { zweiteVerbindung } from '../../programm-beschreibung/testwelt';
import { vorgeschlagenesRisikoAufnehmen } from '../profil';
import {
  bewerteNeu,
  hbVon,
  im,
  kontext,
  lies,
  planVon,
  richteEin,
  risikoVon,
  type Ablauf,
} from './ablauf';

const AKTIV = process.env['DB_TESTS'] === '1';
const KONTROLLE = 'K-EC-09';
const HOCH = { s: 'H', w: 'HAEUFIG', r: 3, gt: 'FP' } as const;
const NIEDRIG = { s: 'N', w: 'MOEGLICH', r: 1, gt: 'FP' } as const;

describe.skipIf(!AKTIV)('Risikoaufnahme und Neubewertung gleichzeitig', () => {
  const verbindungen = AKTIV ? [zweiteVerbindung(), zweiteVerbindung()] : [];
  afterAll(async () => {
    for (const c of verbindungen) await c.$disconnect();
  });

  /** Hält eine Zeilensperre in eigener Verbindung bis zum Aufruf des Ergebnisses. */
  async function halte(w: Ablauf, client: PrismaClient, sperre: (tx: Tx) => Promise<unknown>) {
    let loslassen!: () => void;
    const schranke = new Promise<void>((r) => (loslassen = r));
    let gehalten!: () => void;
    const haelt = new Promise<void>((r) => (gehalten = r));
    const halter = mitTenant(
      w.tenantId,
      async (tx) => {
        await sperre(tx);
        gehalten();
        await schranke;
      },
      { client, timeoutMs: 30_000 },
    );
    await haelt;
    return async () => {
      loslassen();
      await halter;
    };
  }
  /** Bis zum Ende oder (gegen eine wartende Operation) nach kurzer Zeit weiter. */
  const kurz = (p: Promise<unknown>) => Promise.race([p, new Promise((r) => setTimeout(r, 1500))]);
  const aufnehmen = (w: Ablauf, client?: PrismaClient) =>
    im(
      w,
      hbVon(w),
      (ctx) =>
        vorgeschlagenesRisikoAufnehmen(ctx, {
          mandantId: w.mandant,
          code: 'EC-UST-08',
          verantwortliche: {
            berufstraeger: { id: w.bt, name: 'Berufsträgerin' },
            hauptbearbeitung: { id: w.hb, name: 'Hauptbearbeitung' },
            vertretung: null,
          },
        }),
      client,
    );
  const einrichten = () =>
    richteEin({
      am: '2026-01-10',
      stichtag: '2026-01-31',
      ab: '2026-02-01',
      bis: '2026-12-31',
      ablehnen: ['EC-UST-08'],
    });
  /** Angezeigte Frequenz und Zahl der geplanten Durchführungen passen zusammen. */
  const plan = async (w: Ablauf) => ({
    turnus: (await kontext(w)).kontrollen.find((k) => k.code === KONTROLLE)!.frequenz.turnus,
    labels: (await planVon(w, KONTROLLE)).map((d) => d.periodeLabel),
  });

  it('die Aufnahme wartet, währenddessen schreibt eine Neubewertung fest', async () => {
    const w = await einrichten();
    w.stelle('2026-03-31T09:00:00Z');
    const los = await halte(
      w,
      verbindungen[1]!,
      (tx) => tx.$queryRaw`SELECT id FROM "TcmsProgramm" WHERE id = ${w.programm} FOR UPDATE`,
    );
    const a = aufnehmen(w, verbindungen[0]);
    try {
      await bisWartend(w.tenantId, 'TcmsProgramm');
      await bewerteNeu(w, 'EC-ERT-02', HOCH);
    } finally {
      await los();
    }
    await a;
    const p = await plan(w);
    expect(p.turnus).toBe('MONATLICH');
    expect(p.labels).toEqual(expect.arrayContaining(['April 2026', 'Mai 2026', 'Dezember 2026']));
    expect(p.labels.some((l) => l.startsWith('Q'))).toBe(false);
  }, 60_000);

  it('die Neubewertung wartet, währenddessen schreibt eine Aufnahme fest', async () => {
    const w = await einrichten();
    w.stelle('2026-03-31T09:00:00Z');
    await bewerteNeu(w, 'EC-ERT-02', HOCH);
    const { id } = await risikoVon(w, 'EC-ERT-02');
    const los = await halte(
      w,
      verbindungen[1]!,
      (tx) => tx.$queryRaw`SELECT id FROM "Risiko" WHERE id = ${id} FOR UPDATE`,
    );
    const neubewertung = bewerteNeu(w, 'EC-ERT-02', NIEDRIG);
    let aufnahme: Promise<unknown> = Promise.resolve();
    try {
      await bisWartend(w.tenantId, '"Risiko"');
      aufnahme = aufnehmen(w, verbindungen[0]);
      await kurz(aufnahme);
    } finally {
      await los();
    }
    await Promise.all([neubewertung, aufnahme]);
    // Das aufgenommene Risiko verlangt vierteljährlich, nicht nur jährlich.
    const p = await plan(w);
    expect(p.turnus).toBe('QUARTALSWEISE');
    expect(p.labels).toEqual(expect.arrayContaining(['Q2 2026', 'Q3 2026', 'Q4 2026']));
    // Stände schließen lückenlos an: gültig ab nie nach dem Ende.
    const staende = await lies(w, (tx) => tx.risikoStand.findMany({ where: { risikoId: id } }));
    for (const s of staende)
      if (s.gueltigBis) expect(s.gueltigBis.getTime()).toBeGreaterThan(s.gueltigAb.getTime());
  }, 60_000);
});
