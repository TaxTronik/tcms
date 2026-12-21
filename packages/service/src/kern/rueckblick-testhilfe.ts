// Testhilfe für den Rückblick auf frühere Stichtage (nur von Tests importiert):
// eigenes Programm (`legeProgrammAn`), echte Fachoperationen an festen Tagen und alle
// Lesepfade zum Stichtag. Audit-Zeitstempel sind echte Zeit; `am` ersetzt deshalb nur
// `Date` (Timer der Datenbankverbindung bleiben echt), und die Uhr liest dieselbe Zeit.

import { vi } from 'vitest';
import type { Akteur } from '@tcms/contract';
import { mitTenant, type Tx } from '@tcms/db';
import { verweisAblage } from '../ablage';
import {
  ladeEreignis,
  ladeEreignisse,
} from '../bereiche/feststellungen-ereignisse/ereignisse-lesen';
import {
  ladeFeststellung,
  ladeFeststellungen,
} from '../bereiche/feststellungen-ereignisse/feststellungen-lesen';
import { leseKontext } from '../bereiche/lesepfade/kontext';
import { TEST_CODES } from '../bereiche/programm-beschreibung/testwelt';
import { akteureVon, NAMEN, type Programm } from '../bereiche/risiken-kontrollen/__tests__/fixture';
import {
  ladeKontrolle,
  ladeKontrollen,
  ladeProfil,
  ladeRisiken,
  ladeRisiko,
} from '../bereiche/risiken-kontrollen/lesen';
import { echteUhr, imDienst, type DienstKontext } from '../kontext';

/** Vorbereitung am 16.10., Stichtag 17.10., spätere Änderungen ab dem 20.10.2026. */
export const VORHER = '2026-10-16T09:00:00Z';
export const STAND = '2026-10-17';
export const SPAETER = '2026-10-20T09:00:00Z';
export const DANACH = '2026-10-21T09:00:00Z';

const PORTS = { uhr: echteUhr, personen: NAMEN, ablage: verweisAblage, codes: TEST_CODES };

/** Führt `fn` zu einem festen Zeitpunkt aus (fachliche und Audit-Zeit). */
export async function am<T>(iso: string, fn: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(iso) });
  try {
    return await fn();
  } finally {
    vi.useRealTimers();
  }
}

export const dienst = <T>(a: Akteur, fn: (ctx: DienstKontext) => Promise<T>): Promise<T> =>
  imDienst(a, PORTS, fn, { timeoutMs: 60_000 });

const mitId = (x: unknown): x is { id: string } =>
  typeof x === 'object' && x !== null && typeof (x as { id?: unknown }).id === 'string';

/**
 * Unterschiede zweier Antworten als Pfade; leer genau bei gleichem Inhalt. Listen von
 * Objekten werden über die ID verglichen, dazu ihre Reihenfolge.
 */
export function unterschiede(a: unknown, b: unknown, pfad = ''): string[] {
  if (a === b) return [];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object')
    return [`${pfad}: ${JSON.stringify(a)} -> ${JSON.stringify(b)}`];
  if (Array.isArray(a) && Array.isArray(b) && [...a, ...b].every(mitId)) {
    const ids = (l: { id: string }[]) => l.map((x) => x.id);
    const je = (l: { id: string }[]) => Object.fromEntries(l.map((x) => [x.id, x]));
    if (JSON.stringify(ids(a)) === JSON.stringify(ids(b)))
      return a.flatMap((x, i) => unterschiede(x, b[i], `${pfad}[${x.id}]`));
    return [`${pfad}: andere Einträge oder Reihenfolge`, ...unterschiede(je(a), je(b), pfad)];
  }
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].flatMap((k) =>
    unterschiede(x[k], y[k], `${pfad}.${k}`),
  );
}

export function rueckblick(p: Programm) {
  const a = akteureVon(p);
  const { mandantId } = p;
  const db = <T>(fn: (tx: Tx) => Promise<T>) => mitTenant(p.tenantId, fn);
  /** Alle Listen und Details zum Stichtag, gelesen am 21.10.2026. */
  const lies = (stand = STAND) =>
    am(DANACH, () =>
      dienst(a.bt, async (ctx) => {
        const zu = { mandantId, stand };
        const kontext = await leseKontext(ctx, zu);
        const risiken = await ladeRisiken(ctx, zu);
        const kontrollen = await ladeKontrollen(ctx, zu);
        const profil = await ladeProfil(ctx, zu);
        const feststellungen = await ladeFeststellungen(ctx, zu);
        const ereignisse = await ladeEreignisse(ctx, zu);
        const details = [];
        for (const f of feststellungen.feststellungen)
          details.push(await ladeFeststellung(ctx, { ...zu, feststellungId: f.id }));
        for (const e of ereignisse.ereignisse)
          details.push(await ladeEreignis(ctx, { ...zu, ereignisId: e.id }));
        return { kontext, risiken, kontrollen, profil, feststellungen, ereignisse, details };
      }),
    );
  const liesRisiko = (risikoId: string, stand = STAND) =>
    am(DANACH, () => dienst(a.bt, (ctx) => ladeRisiko(ctx, { mandantId, risikoId, stand })));
  const liesKontrolle = (kontrolleId: string, stand = STAND) =>
    am(DANACH, () => dienst(a.bt, (ctx) => ladeKontrolle(ctx, { mandantId, kontrolleId, stand })));
  /** Kennung des offenen Standes eines Risikos (gesehener Stand der Operationen). */
  const offenerRisikostand = (risikoId: string) =>
    db((tx) =>
      tx.risikoStand.findFirstOrThrow({
        where: { risikoId, gueltigBis: null },
        orderBy: { id: 'asc' },
      }),
    );
  return { ...a, mandantId, db, lies, liesRisiko, liesKontrolle, offenerRisikostand };
}
