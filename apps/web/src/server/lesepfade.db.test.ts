// =============================================================================
// Demo-Lader des Bereichs „lesepfade" Ende-zu-Ende gegen PostgreSQL
// (DB_TESTS=1, geseedete Wegwerf-DB): Sitzung → Demo-Akteur → Service.
// Portfolio, Arbeitskorb, Staff-Seite (TS-03), Portal-Start und Audit-Prüfung.
// =============================================================================

import { randomBytes, randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_IDS } from '@tcms/db/demo';
import { dbAbgewiesen, regel } from '@tcms/db/testhilfe';

const AKTIV = process.env['DB_TESTS'] === '1';

class Umleitung extends Error {
  constructor(readonly ziel: string) {
    super(`Umleitung nach ${ziel}`);
  }
}
let sitzung = '';
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => (sitzung ? { value: sitzung } : undefined),
    set: () => undefined,
    delete: () => undefined,
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/navigation', () => ({
  redirect: (ziel: string) => {
    throw new Umleitung(ziel);
  },
  notFound: () => {
    throw new Umleitung('404');
  },
}));

const { erzeugeCookie } = await import('./sitzung-regeln');
const { brauchtKanzlei, brauchtPortal } = await import('./sitzung');
const { ladePortfolio } = await import('./portfolio-daten');
const { ladeArbeitskorb } = await import('./arbeitskorb-daten');
const { ladePortalStart } = await import('./portal-daten');
const { ladeStaffSeite } = await import('./seite');
const { ladeKontext } = await import('./kontext');
const { pruefeHashkette } = await import('./actions/admin');
const { liesDemo } = await import('./demo');

const als = (personId: string) => {
  sitzung = erzeugeCookie(personId);
};

describe.skipIf(!AKTIV)('Demo-Lader lesepfade gegen PostgreSQL', () => {
  beforeAll(() => {
    process.env['SESSION_SECRET'] ??= randomBytes(32).toString('hex');
  });

  it('Portfolio und Arbeitskorb über den Service, mit Namen aus dem Verzeichnis', async () => {
    als(DEMO_IDS.anna);
    const nutzer = await brauchtKanzlei();
    const p = await ladePortfolio(nutzer);
    expect(p.zeilen).toHaveLength(5);
    const outdoor = p.zeilen.find((z) => z.mandant.id === DEMO_IDS.outdoor)!;
    expect(outdoor).toMatchObject({
      berufstraeger: 'StB Dr. Anna Muster',
      bearbeitung: 'Leon Mustermann',
      darfBearbeiten: true,
      hatProgramm: true,
    });
    expect(outdoor.naechsterTermin?.datum).toBeInstanceOf(Date);
    const k = await ladeArbeitskorb(nutzer);
    expect(k.heute).toBeInstanceOf(Date);
    expect(k.mandantenZustaendig).toBeGreaterThan(0);
  });

  it('Staff-Seite: unbekannter Mandant 404 (TS-03), bekannter mit Rechten aus dem Service', async () => {
    als(DEMO_IDS.thomas);
    await expect(ladeStaffSeite(randomUUID(), {})).rejects.toMatchObject({ ziel: '404' });
    const s = await ladeStaffSeite(DEMO_IDS.outdoor, { stand: '2026-03-31' });
    expect(s.ctx.historisch).toBe(true);
    expect(s.darfBearbeiten).toBe(false);
    // Formulare senden den Stichtag nur im historischen Stand (Regel 6, Tageswechsel).
    expect(s.standFeld).toBe('2026-03-31');
    const aktuell = await ladeStaffSeite(DEMO_IDS.wohnen, {});
    expect(aktuell.darfWuerdigen).toBe(true); // zuständiger BT für Beispiel Wohnen
    expect(aktuell.ctx.historisch).toBe(false);
    expect(aktuell.standFeld).toBe('');
  });

  it('liesDemo ist nur lesend: die Datenbank weist jede Änderung ab', async () => {
    const vorher = await liesDemo((tx) =>
      tx.mandant.findFirstOrThrow({ where: { id: DEMO_IDS.outdoor } }),
    );
    await dbAbgewiesen(
      liesDemo((tx) =>
        tx.mandant.updateMany({ where: { id: vorher.id }, data: { name: 'geändert' } }),
      ),
      regel.nurLesend('UPDATE'),
    );
    const nachher = await liesDemo((tx) =>
      tx.mandant.findFirstOrThrow({ where: { id: DEMO_IDS.outdoor } }),
    );
    expect(nachher.name).toBe(vorher.name);
  });

  it('Kontext-Hülle: Mandantenkontakt sieht keinen fremden Mandanten', async () => {
    als(DEMO_IDS.jana);
    expect(await ladeKontext(DEMO_IDS.wohnen, '2026-10-16', false)).toBeNull();
    expect((await ladeKontext(DEMO_IDS.outdoor, '2026-10-16', false))?.mandant.id).toBe(
      DEMO_IDS.outdoor,
    );
  });

  it('Portal-Start über den Service mit Kanzleiteam aus dem Verzeichnis', async () => {
    als(DEMO_IDS.jana);
    const { akteur } = await brauchtPortal();
    const start = await ladePortalStart(akteur);
    expect(start.rechte.portalLesen).toBe(true);
    expect(start.team.map((t) => t.person.name)).toEqual([
      'StB Dr. Anna Muster',
      'Leon Mustermann',
    ]);
    expect(start.aufgaben.every((a) => a.d.faelligAm instanceof Date)).toBe(true);
  });

  it('Hashkette prüfen: Admin ok, sonst Hinweis ohne Prüfung', async () => {
    als(DEMO_IDS.anna);
    expect((await pruefeHashkette(null, new FormData()))?.ok).toMatch(/^Hashkette intakt/);
    als(DEMO_IDS.leon);
    expect((await pruefeHashkette(null, new FormData()))?.fehler).toMatch(/Admins\/Partnern/);
  });
});
