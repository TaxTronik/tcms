// =============================================================================
// Demo des Bereichs „feststellungen-ereignisse" Ende-zu-Ende gegen PostgreSQL
// (DB_TESTS=1, geseedete Wegwerf-Datenbank, DATABASE_URL = tcms_app): Actions
// als dünne Hüllen um @tcms/service, Portal-Meldung mit Datei (Demo-Ablage,
// Verweis im Audit), Download der Anlage über den Service mit SHA-256-Prüfung
// (TS-09), Folgen aus dem Formular (TS-04 auf dem Demo-Weg), Länder-Formular.
// Wiederholbar: verbrauchte Demodaten (Länderstand) räumt der Test wieder ab.
// Next-Module (Cookies, Revalidierung, Redirect) sind durch Attrappen ersetzt.
// =============================================================================

import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_IDS, DEMO_TENANT_ID } from '@tcms/db/demo';
import { mitTenant } from '@tcms/db';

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

// Stichtagsauswahl und Filter brauchen den Router; für die Liste ohne Belang.
vi.mock('@/components/tcms/kopf', () => ({ TcmsKopf: () => null }));
vi.mock('@/components/feststellungen/filter', () => ({ FeststellungFilter: () => null }));

const ablage = mkdtempSync(join(tmpdir(), 'tcms-fest-ablage-'));
process.env['TCMS_STORAGE_DIR'] = ablage;

const { erzeugeCookie } = await import('../sitzung-regeln');
const { meldeEreignis } = await import('./portal-ereignis');
const { legeFolgenAn, erledigeFolge } = await import('./ereignisse');
const { landHinzufuegen } = await import('./laender');
const { fuegeErklaerungHinzu, setzeVertraulich } = await import('./feststellungen');
const { ladeFeststellungDetail } = await import('../feststellungen-daten');
const { default: Feststellungsliste } = await import(
  '@/app/staff/clients/[id]/tcms/feststellungen/page'
);
const { default: Feststellungsdetail } = await import(
  '@/app/staff/clients/[id]/tcms/feststellungen/[fid]/page'
);
const { default: Ereignisseite } = await import('@/app/staff/clients/[id]/tcms/ereignisse/page');
const { default: Portalaufgabe } = await import('@/app/portal/tcms/aufgaben/[id]/page');
const { GET: anlageHolen } = await import('@/app/staff/clients/[id]/tcms/ereignisse/anlage/route');

const als = (personId: string) => {
  sitzung = erzeugeCookie(personId);
};
const imDemo = <T>(fn: Parameters<typeof mitTenant<T>>[1]) => mitTenant(DEMO_TENANT_ID, fn);
const T = DEMO_IDS.outdoor;

const vertraulichIn = (html: string) =>
  [
    ...html.matchAll(
      /<span class="badge-gray"[^>]*>(?:<svg(?:(?!<\/svg>).)*<\/svg>)? ?([^<]*)<\/span>/g,
    ),
  ]
    .map((m) => m[1]!)
    .filter((text) => text.includes('vertraulich'));

/** Detailseite einer Feststellung (ohne Kopf), heute oder zu einem Stichtag. */
const detailseite = async (fid: string, stand?: string, mandantId: string = T) =>
  renderToStaticMarkup(
    await Feststellungsdetail({
      params: Promise.resolve({ id: mandantId, fid }),
      searchParams: Promise.resolve(stand ? { stand } : {}),
    }),
  );

/** Kennzeichen „vertraulich" einer Feststellung in der gerenderten Liste. */
async function kennzeichen(nummer: string, stand?: string): Promise<string[]> {
  const html = renderToStaticMarkup(
    await Feststellungsliste({
      params: Promise.resolve({ id: T }),
      searchParams: Promise.resolve(stand ? { stand } : {}),
    }),
  );
  const zeile = html.split('<tr').find((z) => z.includes(`>${nummer}</a>`)) ?? '';
  return vertraulichIn(zeile);
}

async function umleitungVon(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof Umleitung) return e.ziel;
    throw e;
  }
  throw new Error('keine Umleitung');
}

function meldung(datei?: File): FormData {
  const fd = new FormData();
  fd.set('typ', 'T-02');
  fd.set('titel', 'Neues Lager in Polen');
  fd.set('beschreibung', 'Ab November lagern wir Ware in Posen.');
  fd.set('datum', '2026-10-12');
  fd.set('zusage', '1');
  if (datei) fd.append('anlagen', datei);
  return fd;
}

const anfrage = (mandantId: string, e: string, h: string) =>
  anlageHolen(
    new Request(`http://demo.test/staff/clients/${mandantId}/tcms/ereignisse/anlage?e=${e}&h=${h}`),
    { params: Promise.resolve({ id: mandantId }) },
  );

describe.skipIf(!AKTIV)('Demo feststellungen-ereignisse gegen PostgreSQL', () => {
  const inhalt = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(64)]);
  let ereignisId = '';
  let sha = '';

  beforeAll(() => {
    process.env['SESSION_SECRET'] ??= randomBytes(32).toString('hex');
  });
  beforeEach(() => {
    sitzung = '';
  });

  it('Portal: Mitarbeiterin darf nicht melden – keine Datei wird angenommen', async () => {
    als(DEMO_IDS.sabine);
    let ergebnis: unknown;
    try {
      ergebnis = await meldeEreignis(
        null,
        meldung(new File([inhalt], 'Vertrag.pdf', { type: 'application/pdf' })),
      );
    } catch (e) {
      // Ein anderer Test deaktiviert Sabines Rolle: dann kein Portal-Zugang (auch gut).
      if (!(e instanceof Umleitung)) throw e;
      ergebnis = e.ziel;
    }
    expect(
      ergebnis === '/anmelden?fehler=rolle' ||
        /Geschäftsführung/.test((ergebnis as { fehler?: string } | null)?.fehler ?? ''),
    ).toBe(true);
    expect(readdirSync(ablage)).toEqual([]);
  });

  it('Portal: GV meldet mit Anlage; der Service speichert nur den Verweis', async () => {
    als(DEMO_IDS.jana);
    const ziel = await umleitungVon(
      meldeEreignis(null, meldung(new File([inhalt], 'Vertrag.pdf', { type: 'application/pdf' }))),
    );
    const nummer = decodeURIComponent(ziel.split('gemeldet=')[1] ?? '');
    const e = await imDemo((tx) => tx.ereignis.findFirstOrThrow({ where: { nummer } }));
    ereignisId = e.id;
    const audit = await imDemo((tx) =>
      tx.auditEvent.findFirstOrThrow({
        where: { objektId: e.id, aktion: 'tcms.ereignis.gemeldet' },
      }),
    );
    const anlagen = (audit.detail as { anlagen: { sha256: string; dokumentId: string }[] }).anlagen;
    expect(anlagen).toHaveLength(1);
    sha = anlagen[0]!.sha256;
    expect(anlagen[0]!.dokumentId).toBe(`${sha.slice(0, 2)}/${sha}`);
    // Nicht zulässiger Dateityp wird abgewiesen, bevor etwas gespeichert wird.
    const r = await meldeEreignis(
      null,
      meldung(new File(['<script>'], 'x.html', { type: 'text/html' })),
    );
    expect(r?.fehler).toMatch(/nicht unterstützt/);
  });

  it('Portal: erst prüfen, dann ablegen; Anlagen-Fehler eigens gemeldet; Namen bereinigt', async () => {
    als(DEMO_IDS.jana);
    const dateienInAblage = () => readdirSync(ablage, { recursive: true }).length;
    const vorher = dateienInAblage();
    const neu = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(64)]);
    const pdf = (name: string) => new File([neu], name, { type: 'application/pdf' });
    // Zu kurze Bezeichnung: abgewiesen, keine Datei auf der Platte.
    const kurz = meldung(pdf('Kurz.pdf'));
    kurz.set('titel', 'abc');
    expect((await meldeEreignis(null, kurz))?.fehler).toMatch(/Bezeichnung/);
    // Dieselbe Datei zweimal: eigene Meldung zu den Anlagen, nichts abgelegt.
    const doppelt = meldung(pdf('a.pdf'));
    doppelt.append('anlagen', pdf('b.pdf'));
    expect((await meldeEreignis(null, doppelt))?.fehler).toMatch(/Anlage kann nicht angenommen/);
    // Zusammen über 20 MB: abgewiesen, bevor etwas gelesen oder abgelegt wird.
    const gross = meldung();
    for (let i = 0; i < 3; i++)
      gross.append(
        'anlagen',
        new File([Buffer.alloc(8 * 1024 * 1024, i)], `teil${i}.pdf`, { type: 'application/pdf' }),
      );
    expect((await meldeEreignis(null, gross))?.fehler).toMatch(/zusammen höchstens 20 MB/);
    expect(dateienInAblage()).toBe(vorher);
    // Weicher Trennstrich und Variantenselektor im Namen: bereinigt angenommen.
    const name = `Rech${String.fromCodePoint(0xad)}nung ${String.fromCodePoint(0x2714, 0xfe0f)}.pdf`;
    const ziel = await umleitungVon(meldeEreignis(null, meldung(pdf(name))));
    const nummer = decodeURIComponent(ziel.split('gemeldet=')[1] ?? '');
    const e = await imDemo((tx) => tx.ereignis.findFirstOrThrow({ where: { nummer } }));
    const audit = await imDemo((tx) =>
      tx.auditEvent.findFirstOrThrow({
        where: { objektId: e.id, aktion: 'tcms.ereignis.gemeldet' },
      }),
    );
    const anlagen = (audit.detail as { anlagen: { dateiname: string }[] }).anlagen;
    expect(anlagen.map((a) => a.dateiname)).toEqual([
      `Rechnung ${String.fromCodePoint(0x2714)}.pdf`,
    ]);
    expect(dateienInAblage()).toBeGreaterThan(vorher);
  });

  it('TS-09 Download: über den Service, mit Integritätsprüfung, als Download ausgeliefert', async () => {
    als(DEMO_IDS.anna);
    const ok = await anfrage(T, ereignisId, sha);
    expect(ok.status).toBe(200);
    expect(Buffer.from(await ok.arrayBuffer()).equals(inhalt)).toBe(true);
    expect(ok.headers.get('content-type')).toBe('application/pdf');
    expect(ok.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ok.headers.get('content-security-policy')).toMatch(/sandbox/);
    // Anderer Mandant im Pfad, unbekannter Hash, ungültiger Hash, Mandantenkontakt.
    expect((await anfrage(DEMO_IDS.wohnen, ereignisId, sha)).status).toBe(404);
    expect((await anfrage(T, ereignisId, 'b'.repeat(64))).status).toBe(404);
    expect((await anfrage(T, ereignisId, 'kaputt')).status).toBe(400);
    als(DEMO_IDS.jana);
    expect((await anfrage(T, ereignisId, sha)).status).toBe(401);
    // Manipulierte Datei: Integritätsprüfung schlägt an.
    als(DEMO_IDS.anna);
    writeFileSync(join(ablage, sha.slice(0, 2), sha), 'manipuliert');
    expect((await anfrage(T, ereignisId, sha)).status).toBe(410);
  });

  it('Folgen aus dem Formular: Feststellung mit „NEIN" durch Bearbeitung wird „UNKLAR" (TS-04)', async () => {
    const folgen = await imDemo(async (tx) => {
      const f = await tx.ereignisFolge.create({
        data: { ereignisId, art: 'FESTSTELLUNG_ANLEGEN', text: 'Feststellung prüfen' },
      });
      const h = await tx.ereignisFolge.create({
        data: { ereignisId, art: 'HINWEIS', text: 'Hinweis an BT' },
      });
      return { f: f.id, h: h.id };
    });
    als(DEMO_IDS.leon);
    const fd = new FormData();
    fd.set('mandantId', T);
    fd.set('ereignisId', ereignisId);
    fd.append('folge', folgen.f);
    fd.append('folge', folgen.h);
    fd.set(`ftitel_${folgen.f}`, 'Lager ohne Registrierung');
    fd.set(`fklasse_${folgen.f}`, 'STEUERLICHER_FEHLER');
    fd.set(`fschwere_${folgen.f}`, 'HOCH');
    fd.set(`fauswirkung_${folgen.f}`, 'NEIN');
    fd.set(`zustaendig_${folgen.h}`, DEMO_IDS.leon);
    expect(await legeFolgenAn(null, fd)).toEqual({ ok: '2 Folgen angelegt.' });
    const fs = await imDemo((tx) => tx.feststellung.findFirstOrThrow({ where: { ereignisId } }));
    expect(fs.auswirkung).toBe('UNKLAR');
    const erledige = new FormData();
    erledige.set('mandantId', T);
    erledige.set('ereignisId', ereignisId);
    erledige.set('id', folgen.h);
    expect(await erledigeFolge(null, erledige)).toEqual({ ok: 'Folge erledigt.' });
    // Folge eines Ereignisses unter falschem Ereignis: nicht gefunden.
    erledige.set('ereignisId', fs.id);
    expect((await erledigeFolge(null, erledige))?.fehler).toBeTruthy();
  });

  it('Länder-Formular: Betrag in deutscher Schreibweise, neuer Stand, Umleitung', async () => {
    // Malta ist nicht im Seed: Stände früherer Läufe entfernen (wiederholbar).
    const entferneMalta = () =>
      imDemo((tx) =>
        tx.landStand.deleteMany({ where: { land: 'MT', programm: { mandantId: T } } }),
      );
    await entferneMalta();
    als(DEMO_IDS.leon);
    const fd = new FormData();
    fd.set('mandantId', T);
    fd.set('land', 'mt');
    fd.set('stand', '2026-10-01');
    fd.set('fernverkaeufeLfdEur', '1.200,50');
    fd.set('fernverkaeufeVorjahrEur', '0');
    fd.set('oss', 'on');
    expect(await umleitungVon(landHinzufuegen(null, fd))).toBe(
      `/staff/clients/${T}/tcms/laender?land=MT`,
    );
    const s = await imDemo((tx) => tx.landStand.findFirstOrThrow({ where: { land: 'MT' } }));
    expect(Number(s.fernverkaeufeLfdEur)).toBe(1200.5);
    expect(s.oss).toBe(true);
    fd.set('fernverkaeufeLfdEur', 'viel');
    expect((await landHinzufuegen(null, fd))?.fehler).toMatch(/Betrag/);
    await entferneMalta();
  });

  it('Erklärung: geschätzte Auswirkung über der Obergrenze nennt die Grenze', async () => {
    als(DEMO_IDS.leon);
    const fd = new FormData();
    fd.set('mandantId', T);
    for (const wert of ['1.000.000.000.000', '-1.000.000.000.000']) {
      fd.set('auswirkungEur', wert);
      expect(await fuegeErklaerungHinzu(null, fd)).toEqual({
        fehler:
          'Geschätzte Auswirkung: bitte zwischen -999.999.999.999,99 und 999.999.999.999,99 € angeben.',
      });
    }
    fd.set('auswirkungEur', 'viel');
    expect((await fuegeErklaerungHinzu(null, fd))?.fehler).toMatch(/kein Betrag in deutscher/);
  });

  it('Vertraulich: Detail für Nicht-Beteiligte maskiert (Service), Schalter nur für BT', async () => {
    const f = await imDemo((tx) =>
      tx.feststellung.findFirstOrThrow({
        where: { nummer: 'F-2026-004', programm: { mandantId: T } },
      }),
    );
    const fd = new FormData();
    fd.set('mandantId', T);
    fd.set('id', f.id);
    fd.set('wert', '1');
    als(DEMO_IDS.leon);
    expect((await setzeVertraulich(null, fd))?.fehler).toMatch(/Berufsträger/);
    als(DEMO_IDS.anna);
    expect((await setzeVertraulich(null, fd))?.ok).toMatch(/vertraulich/);
    als(DEMO_IDS.thomas);
    const d = await ladeFeststellungDetail(T, f.id, '2026-10-16');
    expect(d).toEqual({ maskiert: true, id: f.id, nummer: 'F-2026-004' });
    // Beteiligte sehen im Rückblick den Wert zum Stichtag und den abweichenden heutigen.
    als(DEMO_IDS.anna);
    expect(await kennzeichen('F-2026-004')).toEqual(['vertraulich']);
    expect(await kennzeichen('F-2026-004', '2026-10-15')).toEqual(['heute: vertraulich']);
    expect(vertraulichIn(await detailseite(f.id))).toEqual(['vertraulich']);
    expect(vertraulichIn(await detailseite(f.id, '2026-10-15'))).toEqual(['heute: vertraulich']);
    // Vor der Erfassung: Wer den Inhalt heute nicht lesen darf, erfährt nichts.
    als(DEMO_IDS.thomas);
    expect(await umleitungVon(detailseite(f.id, '2026-07-01'))).toBe('404');
    als(DEMO_IDS.anna);
    expect(await detailseite(f.id, '2026-07-01')).toContain('erst am 09.07.2026 erfasst');
    fd.set('wert', '0');
    expect((await setzeVertraulich(null, fd))?.ok).toMatch(/aufgehoben/);
    expect(await kennzeichen('F-2026-004', '2026-10-15')).toEqual([]);
    expect(vertraulichIn(await detailseite(f.id, '2026-10-15'))).toEqual([]);
  });

  it('Stichtag vor der Erfassung: Hinweis mit Link zum heutigen Stand, sonst 404', async () => {
    const [f, e] = await imDemo(async (tx) => [
      await tx.feststellung.findFirstOrThrow({
        where: { nummer: 'F-2026-007', programm: { mandantId: T } },
      }),
      await tx.ereignis.findFirstOrThrow({
        where: { nummer: '2026-T-0345', programm: { mandantId: T } },
      }),
    ]);
    const basis = `/staff/clients/${T}/tcms`;
    als(DEMO_IDS.leon);
    // Vor der Erfassung und vor dem Anlegen des Tax-CMS.
    for (const stand of ['2026-10-01', '2026-01-31']) {
      const html = await detailseite(f.id, stand);
      expect(html).toContain('F-2026-007 wurde erst am 12.10.2026 erfasst');
      expect(html).toContain(`href="${basis}/feststellungen/${f.id}"`);
      expect(html).not.toContain(f.titel);
    }
    // Fremd, unbekannt, unlesbar: unverändert 404.
    for (const [fid, mandantId] of [
      [f.id, DEMO_IDS.wohnen],
      ['a'.repeat(24), T],
      ['../x', T],
    ] as const)
      expect(await umleitungVon(detailseite(fid, '2026-10-01', mandantId))).toBe('404');

    const ereignisse = async (id: string, stand: string, mandantId: string = T) =>
      renderToStaticMarkup(
        await Ereignisseite({
          params: Promise.resolve({ id: mandantId }),
          searchParams: Promise.resolve({ e: id, stand }),
        }),
      );
    for (const stand of ['2026-10-10', '2026-01-31']) {
      const html = await ereignisse(e.id, stand);
      expect(html).toContain('2026-T-0345 wurde erst am 14.10.2026 gemeldet');
      expect(html).toContain(`href="${basis}/ereignisse?e=${e.id}"`);
      // Kein anderes Ereignis stillschweigend an seiner Stelle.
      expect(html).not.toContain('aria-current');
    }
    for (const id of ['a'.repeat(24), '../x']) {
      const html = await ereignisse(id, '2026-10-10');
      expect(html).not.toContain('erst am');
      expect(html).toContain('aria-current');
    }
    expect(await ereignisse(e.id, '2026-10-10', DEMO_IDS.wohnen)).not.toContain('erst am');
  });

  it('Portal: Aufgabe vor ihrer Anlage mit Hinweis, unbekannte unverändert 404', async () => {
    als(DEMO_IDS.jana);
    const aufgabe = async (id: string, stand: string) =>
      renderToStaticMarkup(
        await Portalaufgabe({
          params: Promise.resolve({ id }),
          searchParams: Promise.resolve({ stand }),
        }),
      );
    const d = await imDemo((tx) =>
      tx.durchfuehrung.findFirstOrThrow({
        where: { kontrolle: { code: 'K-EC-02', programm: { mandantId: T } } },
        orderBy: [{ periodeVon: 'asc' }, { id: 'asc' }],
      }),
    );
    const html = await aufgabe(d.id, '2026-02-20');
    expect(html).toContain('Diese Aufgabe wurde erst am 01.03.2026 angelegt');
    expect(html).toContain(`href="/portal/tcms/aufgaben/${d.id}"`);
    const andere = await imDemo((tx) =>
      tx.durchfuehrung.findFirstOrThrow({
        where: { kontrolle: { programm: { mandantId: DEMO_IDS.elektronik } } },
        orderBy: { id: 'asc' },
      }),
    );
    for (const id of [andere.id, 'a'.repeat(24)])
      expect(await umleitungVon(aufgabe(id, '2024-12-31'))).toBe('404');
  });
});
