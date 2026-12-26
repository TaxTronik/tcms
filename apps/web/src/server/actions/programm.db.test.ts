// =============================================================================
// Demo-Actions des Bereichs „programm-beschreibung" Ende-zu-Ende gegen
// PostgreSQL (DB_TESTS=1, geseedete Wegwerf-Datenbank): Die Actions sind dünne
// Hüllen um @tcms/service (Formular → Eingabe → Service → Meldung). Geprüft
// werden Einrichtung (Beispiel Kaffeerösterei), Beschreibung mit Vier-Augen-Review,
// Freigabe-Code über den Entwicklungs-Postausgang und Freigeben im Portal.
// Vor und nach dem Lauf wird Beispiel Kaffeerösterei auf „ohne Tax-CMS" zurückgesetzt
// (Eigentümerrolle, `DATABASE_OWNER_URL`): zwei Läufe hintereinander sind grün.
// Next-Module (Cookies, Revalidierung, Redirect) sind durch Attrappen ersetzt.
// =============================================================================

import { randomBytes } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_IDS, DEMO_TENANT_ID } from '@tcms/db/demo';
import { mitTenant } from '@tcms/db';
import { setzeMandantOhneTcmsZurueck } from '../../test/demo-daten';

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
// Kopfzeile mit Stichtagsauswahl braucht den Router; für die Formulare der Seite ohne Belang.
vi.mock('@/components/tcms/kopf', () => ({ TcmsKopf: () => null }));

const { erzeugeCookie } = await import('../sitzung-regeln');
const { speichereSchritt } = await import('./setup');
const beschreibung = await import('./beschreibung');
const freigaben = await import('./freigaben');
const { ladeEinrichtung } = await import('../setup-daten');
const { ladeBeschreibungsDaten } = await import('../beschreibung-daten');
// Stichtag der Lader: „Heute" der Demo-Uhr, wie auf den Seiten.
const { heute } = await import('../zeit');
const stichtag = () => heute().toISOString().slice(0, 10);
const { default: Beschreibungsseite } = await import(
  '../../app/staff/clients/[id]/tcms/beschreibung/page'
);
const { default: Einrichtungsseite } = await import('../../app/staff/clients/[id]/tcms/setup/page');
const { default: Portalfreigaben } = await import('../../app/portal/tcms/freigaben/page');

const als = (personId: string) => {
  sitzung = erzeugeCookie(personId);
};
const form = (felder: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(felder)) fd.set(k, v);
  return fd;
};
const umleitung = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof Umleitung) return e.ziel;
    throw e;
  }
  throw new Error('Keine Umleitung');
};
const imDemo = <T>(fn: Parameters<typeof mitTenant<T>>[1]) => mitTenant(DEMO_TENANT_ID, fn);
const M = DEMO_IDS.roesterei;
/**
 * Zweite gesetzliche Vertretung für die Auswahl des Empfängers; nicht Teil des
 * Seeds. Clara war zuerst Mitarbeiterin und ist beides (jede Rolle ist eine Zeile).
 */
const CLARA = { mandantId: M, kontaktId: DEMO_IDS.clara };
const zweiteVertretung = () =>
  imDemo((tx) =>
    tx.mandantKontaktRolle.createMany({
      data: [
        { ...CLARA, rolle: 'MITARBEITER', createdAt: new Date('2026-10-16T08:00:00Z') },
        { ...CLARA, rolle: 'GESETZLICHER_VERTRETER', createdAt: new Date('2026-10-16T09:00:00Z') },
      ],
    }),
  );
/** Personen eines Auswahlfelds in der Reihenfolge der Seite. */
const optionen = (html: string, feld: RegExp): (string | undefined)[] => {
  const auswahl = new RegExp(`<select[^>]*${feld.source}[^>]*>(.*?)</select>`).exec(html)?.[1];
  return [...(auswahl ?? '').matchAll(/value="([^"]+)"/g)].map((m) => m[1]);
};
const zuruecksetzen = async () => {
  await setzeMandantOhneTcmsZurueck(M);
  await imDemo((tx) => tx.mandantKontaktRolle.deleteMany({ where: CLARA }));
};

describe.skipIf(!AKTIV)('Demo-Actions Einrichtung, Beschreibung, Freigaben', () => {
  beforeAll(async () => {
    process.env['SESSION_SECRET'] ??= randomBytes(32).toString('hex');
    // Schlüssel der Bestätigungscodes (H5): zufällig je Lauf, erst beim ersten Code gelesen.
    process.env['TCMS_CODE_SCHLUESSEL'] ??= randomBytes(32).toString('base64url');
    await zuruecksetzen();
  });
  afterAll(async () => {
    // Seed-Zustand für andere Suiten (Portfolio: Beispiel Kaffeerösterei ohne Programm).
    await zuruecksetzen();
  });
  beforeEach(() => {
    sitzung = '';
  });

  it('Einrichtungsassistent: Schritte 1–4 und Version 1 über die Actions', async () => {
    als(DEMO_IDS.leon);
    const v = await ladeEinrichtung(M);
    expect(v?.eingerichtet).toBe(false);
    const e = v!.entwurf!;
    // Wie die Seite: gesehener Stand des Entwurfs (TS-05) aus dem jeweils neuen Lesen.
    const schritt = async (n: number, daten: unknown, ziel = 'weiter') => {
      const gesehen = String((await ladeEinrichtung(M))?.entwurf?.stand ?? 0);
      return speichereSchritt(
        null,
        form({ mandantId: M, schritt: String(n), ziel, daten: JSON.stringify(daten), gesehen }),
      );
    };
    // Unvollständig: Meldung mit Prüfpunkten, kein Weiter.
    const kurz = await schritt(1, {
      teilbereich: { ...e.teilbereich, abgrenzung: 'kurz' },
      zeitraum: e.zeitraum,
    });
    expect(kurz).toMatchObject({ fehler: expect.stringContaining('Abgrenzungstext') });
    expect(
      await umleitung(schritt(1, { teilbereich: e.teilbereich, zeitraum: e.zeitraum })),
    ).toContain('schritt=2');
    const profil = {
      ...e.profil,
      p1: { eigenerShop: true, shopSystem: 'Shopware 6', marktplaetze: [] },
      p4: { warengruppen: [{ name: 'Kaffee', abweichenderSatz: true }], gebrauchtware: false },
      p6: { zahlungswege: ['PayPal'] },
    };
    expect(await umleitung(schritt(2, { profil }))).toContain('schritt=3');
    // Schritt 3 bietet jede gesetzliche Vertretung an, auch wenn sie zuerst eine andere Rolle hatte.
    await zweiteVertretung();
    const html = renderToStaticMarkup(
      await Einrichtungsseite({
        params: Promise.resolve({ id: M }),
        searchParams: Promise.resolve({ schritt: '3' }),
      }),
    );
    expect(optionen(html, /aria-label="Gesetzliche Vertretung"/)).toEqual([
      DEMO_IDS.clara,
      DEMO_IDS.lea,
    ]);
    expect(html).toMatch(/Gesetzliche Vertretung:<\/span> Clara /);
    expect(await umleitung(schritt(3, { ziele: e.ziele, freigabe: e.freigabe }))).toContain(
      'schritt=4',
    );
    expect(await umleitung(schritt(4, { risiken: {} }))).toContain('schritt=5');
    // Ohne Bearbeitungsrecht (Thomas: Berufsträger ohne Zuständigkeit bei Beispiel Kaffeerösterei).
    als(DEMO_IDS.thomas);
    expect(await schritt(5, { kontrollen: {} }, 'anlegen')).toEqual({
      fehler: 'Dieser Schritt ist zuständigen Personen vorbehalten.',
    });
    als(DEMO_IDS.anna);
    expect(await umleitung(schritt(5, { kontrollen: {} }, 'anlegen'))).toBe(
      `/staff/clients/${M}/tcms`,
    );
    const programm = await imDemo((tx) =>
      tx.tcmsProgramm.findFirstOrThrow({ where: { mandantId: M } }),
    );
    expect(programm.status).toBe('AKTIV');
    expect(
      await schritt(1, { teilbereich: e.teilbereich, zeitraum: e.zeitraum }, 'speichern'),
    ).toMatchObject({
      fehler: expect.stringContaining('bereits ein Tax-CMS'),
    });
  });

  it('Beschreibung: Version, Abschnitt, Review (zweite Person), Freigabe anfordern', async () => {
    als(DEMO_IDS.leon);
    const ziel = await umleitung(beschreibung.neueVersion(null, form({ mandantId: M })));
    const versionId = new URL(ziel, 'http://x').searchParams.get('version')!;
    const struktur = JSON.stringify([{ typ: 'text' }, { typ: 'baustein', art: 'ZIELE' }]);
    // Wie die Seite: Merkmal des geladenen Abschnitts als verstecktes Feld (TS-05).
    const geladen = (await ladeBeschreibungsDaten(M, stichtag()))!.versionen.find(
      (x) => x.id === versionId,
    )!;
    const felder = {
      mandantId: M,
      versionId,
      key: 'ziele',
      struktur,
      // Der Browser übermittelt Zeilenumbrüche als CRLF; gespeichert wird LF.
      text_0: 'Unsere Ziele.\r\nZweite Zeile.',
      entfernen_1: 'on',
    };
    const bisher = geladen.abschnittMerkmale!.find((x) => x.key === 'ziele')!.sha256;
    // Ohne gesehenen Stand wird nichts gespeichert.
    expect(await beschreibung.speichereAbschnitt(null, form(felder))).toEqual({
      fehler: 'Bitte die Eingaben prüfen.',
    });
    expect(await beschreibung.speichereAbschnitt(null, form({ ...felder, bisher }))).toEqual({
      ok: 'Abschnitt in v1.0 gespeichert.',
    });
    // Dieselbe Seite, anderer Text: Der Stand ist inzwischen ein anderer.
    expect(
      await beschreibung.speichereAbschnitt(
        null,
        form({ ...felder, bisher, text_0: 'Vom alten Stand.' }),
      ),
    ).toMatchObject({ fehler: expect.stringContaining('neu laden') });
    const ids = { mandantId: M, versionId };
    expect(await beschreibung.zurReview(null, form(ids))).toEqual({
      ok: 'v1.0 liegt zur Kanzlei-Review vor.',
    });
    // Wie die Seite: der gesehene Text (SHA-256 der Abschnitte) aus dem Lesen.
    const gesehen = (await ladeBeschreibungsDaten(M, stichtag()))!.versionen.find(
      (x) => x.id === versionId,
    )!.abschnitteSha256!;
    const abschluss = { ...ids, abschnitteSha256: gesehen };
    expect(await beschreibung.reviewAbschliessen(null, form(abschluss))).toMatchObject({
      fehler: expect.stringContaining('zweite Person'),
    });
    als(DEMO_IDS.anna);
    // Ohne gesehenen Text kein Abschluss.
    expect(await beschreibung.reviewAbschliessen(null, form(ids))).toEqual({
      fehler: 'Bitte die Seite neu laden.',
    });
    expect(await beschreibung.reviewAbschliessen(null, form(abschluss))).toEqual({
      ok: 'Kanzlei-Review für v1.0 abgeschlossen.',
    });
    // Zwei gesetzliche Vertretungen (#66): Die Seite bietet beide an, die Anforderung geht an die
    // gewählte Person. Clara steht nach Namen vorn, Lea nach Anlagedatum.
    const html = renderToStaticMarkup(
      await Beschreibungsseite({
        params: Promise.resolve({ id: M }),
        searchParams: Promise.resolve({}),
      }),
    );
    expect(optionen(html, /name="empfaengerId"/)).toEqual([DEMO_IDS.lea, DEMO_IDS.clara]);
    // Ohne Auswahl oder mit einer anderen Person entsteht keine Anforderung.
    expect(await beschreibung.freigabeAnfordern(null, form(ids))).toEqual({
      fehler: 'Bitte eine gesetzliche Vertretung wählen.',
    });
    expect(
      await beschreibung.freigabeAnfordern(null, form({ ...ids, empfaengerId: DEMO_IDS.nils })),
    ).toMatchObject({ fehler: expect.stringContaining('nur eine gesetzliche Vertretung') });
    expect(
      await beschreibung.freigabeAnfordern(null, form({ ...ids, empfaengerId: DEMO_IDS.lea })),
    ).toMatchObject({ ok: expect.stringContaining('Freigabe bei Lea Probe angefordert') });
    const anforderung = await imDemo((tx) =>
      tx.freigabe.findFirstOrThrow({
        where: { art: 'BESCHREIBUNG', status: 'OFFEN', programm: { mandantId: M } },
      }),
    );
    expect(anforderung.empfaengerId).toBe(DEMO_IDS.lea);
    const daten = await ladeBeschreibungsDaten(M, stichtag());
    const v = daten!.versionen.find((x) => x.id === versionId)!;
    expect(v).toMatchObject({
      status: 'BEIM_MANDANTEN',
      snapshotGeprueft: true,
      letzteBearbeitung: DEMO_IDS.leon,
    });
    const ziele = v.abschnitte.find((a) => a.key === 'ziele')!;
    expect(ziele.bloecke).toEqual([{ typ: 'text', text: 'Unsere Ziele.\nZweite Zeile.' }]);
  });

  it('Portal: Code im Postausgang (ID-Adresse), falscher Code zählt, richtiger Code gibt frei', async () => {
    const f = await imDemo((tx) =>
      tx.freigabe.findFirstOrThrow({
        where: { art: 'BESCHREIBUNG', status: 'OFFEN', programm: { mandantId: M } },
      }),
    );
    als(DEMO_IDS.nils); // TCB: sieht, darf aber nicht freigeben
    expect(await freigaben.codeAnfordern(null, form({ freigabeId: f.id }))).toEqual({
      fehler: 'Freigaben sind der gesetzlichen Vertretung vorbehalten.',
    });
    // Das Portal nennt, wer freigeben darf.
    expect(
      renderToStaticMarkup(await Portalfreigaben({ searchParams: Promise.resolve({}) })),
    ).toMatch(/vorbehalten \(Lea Probe, Clara [^,)]+\)/);
    als(DEMO_IDS.lea);
    expect(await freigaben.codeAnfordern(null, form({ freigabeId: f.id }))).toMatchObject({
      ok: expect.stringContaining('lea.probe@beispiel-roesterei.example'),
    });
    const n = await imDemo((tx) =>
      tx.nachricht.findFirstOrThrow({
        where: { empfaengerId: DEMO_IDS.lea, zweck: 'FREIGABE_CODE' },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      }),
    );
    const code = /Bestätigungscode: (\d{6})/.exec(n.text)![1]!;
    const falsch = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
    expect(await freigaben.freigeben(null, form({ freigabeId: f.id, code: falsch }))).toEqual({
      fehler: 'Der Code stimmt nicht. Noch 4 Versuche.',
    });
    expect(await umleitung(freigaben.freigeben(null, form({ freigabeId: f.id, code })))).toBe(
      `/portal/tcms/freigaben?erledigt=${f.id}`,
    );
    const danach = await imDemo((tx) => tx.freigabe.findUniqueOrThrow({ where: { id: f.id } }));
    expect(danach).toMatchObject({ status: 'FREIGEGEBEN', codeHash: null });
  });
});
