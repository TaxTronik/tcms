import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DienstFehler, type Akteur } from '@tcms/contract';

// schreibeAuditFolge/mitTenant brauchen eine Datenbank; hier wird nur geprüft,
// was der Service-Kern an sie übergibt (Ende-zu-Ende: dienst.db.test.ts).
// `schreibeAudit` hält je Eintrag [tx, eingabe] fest, `folgen` je Aufruf die Anzahl.
const aufrufe: { schreibeAudit: unknown[][]; folgen: number[]; mitTenant: unknown[][] } = {
  schreibeAudit: [],
  folgen: [],
  mitTenant: [],
};
vi.mock('@tcms/db', async (original) => {
  const echt = await original<typeof import('@tcms/db')>();
  return {
    ...echt,
    schreibeAudit: vi.fn(async () => {
      throw new Error('mitAudit schreibt über schreibeAuditFolge');
    }),
    schreibeAuditFolge: vi.fn(async (tx: unknown, eingaben: readonly unknown[]) => {
      aufrufe.folgen.push(eingaben.length);
      for (const e of eingaben) aufrufe.schreibeAudit.push([tx, e]);
    }),
    mitTenant: vi.fn(async (tenantId: string, fn: (tx: unknown) => Promise<unknown>) => {
      aufrufe.mitTenant.push([tenantId]);
      return fn({ fake: true });
    }),
  };
});

const { echteUhr, imDienst, kalendertag, normalisiereAkteur, personAkteur, systemAkteur } =
  await import('../kontext');
const { mitAudit } = await import('../audit');
const { pruefeVerweis, verweisAblage } = await import('../ablage');
const { keinPersonenVerzeichnis } = await import('../kontext');

const AKTEUR: Akteur = {
  art: 'KANZLEI',
  tenantId: '11111111-1111-4111-8111-111111111111',
  id: 'bbbbbbbb-0000-4000-8000-000000000001',
  name: 'StB Dr. Anna Muster',
  istAdmin: true,
  istBerufstraeger: true,
  mandant: {
    id: 'aaaaaaaa-0000-4000-8000-000000000001',
    zustaendigBerufstraeger: true,
    hauptbearbeitung: false,
  },
};
const SYSTEM: Akteur = {
  art: 'SYSTEM',
  tenantId: AKTEUR.tenantId,
  id: 'cccccccc-0000-4000-8000-000000000001',
  name: 'Zustellung kanzleikonsole',
};
const PORTS = {
  uhr: { jetzt: () => new Date('2026-10-16T10:00:00Z'), heute: () => '2026-10-16' },
  personen: keinPersonenVerzeichnis,
  ablage: verweisAblage,
};

beforeEach(() => {
  aufrufe.schreibeAudit = [];
  aufrufe.folgen = [];
  aufrufe.mitTenant = [];
});

describe('Uhr', () => {
  it('heute ist der Kalendertag in Europe/Berlin', () => {
    expect(kalendertag(new Date('2026-10-18T22:30:00Z'))).toBe('2026-10-19'); // MESZ
    expect(kalendertag(new Date('2026-12-31T22:59:59Z'))).toBe('2026-12-31'); // MEZ
    expect(kalendertag(new Date('2026-12-31T23:00:00Z'))).toBe('2027-01-01');
    expect(echteUhr.heute()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('die echte Uhr ignoriert TCMS_DEMO_TODAY', () => {
    const vorher = process.env['TCMS_DEMO_TODAY'];
    process.env['TCMS_DEMO_TODAY'] = '2001-01-01';
    try {
      expect(echteUhr.heute()).not.toBe('2001-01-01');
      expect(echteUhr.jetzt().getUTCFullYear()).toBeGreaterThan(2001);
    } finally {
      if (vorher === undefined) delete process.env['TCMS_DEMO_TODAY'];
      else process.env['TCMS_DEMO_TODAY'] = vorher;
    }
  });
});

describe('normalisiereAkteur', () => {
  it('schreibt alle IDs klein und friert das Objekt ein', () => {
    const gross = {
      ...AKTEUR,
      tenantId: AKTEUR.tenantId.toUpperCase(),
      id: AKTEUR.id.toUpperCase(),
    } as Akteur;
    const n = normalisiereAkteur(gross);
    expect(n.tenantId).toBe(AKTEUR.tenantId);
    expect(n.id).toBe(AKTEUR.id);
    expect(Object.isFrozen(n)).toBe(true);
  });

  it.each([
    ['Tenant keine UUID', { ...AKTEUR, tenantId: 'kanzlei-1' }],
    ['Tenant Nil-UUID', { ...AKTEUR, tenantId: '00000000-0000-0000-0000-000000000000' }],
    ['Person keine UUID', { ...AKTEUR, id: 'x' }],
    ['Mandant keine UUID', { ...AKTEUR, mandant: { ...AKTEUR.mandant!, id: "x' OR 1=1" } }],
    ['Name leer', { ...AKTEUR, name: '  ' }],
    ['Name zu lang', { ...AKTEUR, name: 'x'.repeat(201) }],
    ['unbekannte Art', { ...AKTEUR, art: 'ADMIN' }],
    ['ohne Art', { ...AKTEUR, art: undefined }],
    ['kein Objekt', null],
    ['System: ID keine UUID', { ...SYSTEM, id: 'worker' }],
    ['System: Tenant keine UUID', { ...SYSTEM, tenantId: 'x' }],
    ['System: Name leer', { ...SYSTEM, name: ' ' }],
    // Dieselbe Zeichenregel wie der Claim `nam` (Befunde 12, 57, 89).
    ['Name mit einzelnem Surrogat', { ...AKTEUR, name: 'Anna \ud83d' }],
    ['Name mit RLO', { ...AKTEUR, name: 'Jana \u202e LEIPSIEB' }],
    ['Name mit Zeilenumbruch', { ...AKTEUR, name: 'Jana\nBcc: x' }],
    ['Name mit NUL', { ...AKTEUR, name: 'Anna\u0000Muster' }],
    ['System: Name mit einzelnem Surrogat', { ...SYSTEM, name: 'Worker \ude00' }],
  ])('weist ab: %s', (_n, a) => {
    expect(() => normalisiereAkteur(a as Akteur)).toThrow(DienstFehler);
  });

  it('Systemakteur: nur Art, Tenant, ID und Name – keine Rollen, kein Mandant', () => {
    const verkleidet = {
      ...SYSTEM,
      id: SYSTEM.id.toUpperCase(),
      istAdmin: true,
      istBerufstraeger: true,
      mandant: AKTEUR.art === 'KANZLEI' ? AKTEUR.mandant : null,
      mandantId: 'aaaaaaaa-0000-4000-8000-000000000001',
    } as unknown as Akteur;
    const n = normalisiereAkteur(verkleidet);
    expect(n).toEqual({ ...SYSTEM });
    expect(Object.isFrozen(n)).toBe(true);
  });

  it('Rollenflags nur bei true gesetzt (kein truthy-Durchrutschen)', () => {
    const n = normalisiereAkteur({ ...AKTEUR, istAdmin: 'ja' as unknown as boolean });
    expect(n.art === 'KANZLEI' && n.istAdmin).toBe(false);
  });
});

describe('imDienst', () => {
  it('bindet die Transaktion an den Tenant des Akteurs und übergibt den normalisierten Akteur', async () => {
    const gross = { ...AKTEUR, tenantId: AKTEUR.tenantId.toUpperCase() } as Akteur;
    const ctx = await imDienst(gross, PORTS, async (c) => c);
    expect(aufrufe.mitTenant).toEqual([[AKTEUR.tenantId]]);
    expect(ctx.akteur.tenantId).toBe(AKTEUR.tenantId);
    expect(ctx.tx).toEqual({ fake: true });
  });

  it('Systemakteur: NICHT_GEFUNDEN ohne Transaktion (nur Systemoperationen)', async () => {
    let lief = false;
    const fehler = await imDienst(SYSTEM, PORTS, async () => {
      lief = true;
    }).catch((e: unknown) => e);
    expect(fehler).toBeInstanceOf(DienstFehler);
    expect((fehler as DienstFehler).code).toBe('NICHT_GEFUNDEN');
    expect(lief).toBe(false);
    expect(aufrufe.mitTenant).toEqual([]);
  });

  it('öffnet bei ungültigem Akteur keine Transaktion', async () => {
    await expect(
      imDienst({ ...AKTEUR, tenantId: 'x' }, PORTS, async () => 1),
    ).rejects.toBeInstanceOf(DienstFehler);
    expect(aufrufe.mitTenant).toEqual([]);
  });
});

describe('personAkteur und systemAkteur', () => {
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (e) {
      return e instanceof DienstFehler ? e.code : 'anderer Fehler';
    }
    return 'kein Fehler';
  };

  it('Personenoperationen: Systemakteur → NICHT_GEFUNDEN; Personen normalisiert', () => {
    expect(code(() => personAkteur(SYSTEM))).toBe('NICHT_GEFUNDEN');
    expect(personAkteur(AKTEUR)).toEqual(AKTEUR);
    const kontakt: Akteur = {
      art: 'MANDANT',
      tenantId: AKTEUR.tenantId,
      id: 'dddddddd-0000-4000-8000-000000000001',
      name: 'Jana Beispiel',
      mandantId: 'aaaaaaaa-0000-4000-8000-000000000001',
    };
    expect(personAkteur(kontakt)).toEqual(kontakt);
  });

  it('Systemoperationen: jede Person → NICHT_GEFUNDEN, auch Admins', () => {
    expect(systemAkteur(SYSTEM)).toEqual(SYSTEM);
    expect(code(() => systemAkteur(AKTEUR))).toBe('NICHT_GEFUNDEN');
    expect(
      code(() =>
        systemAkteur({
          art: 'MANDANT',
          tenantId: AKTEUR.tenantId,
          id: AKTEUR.id,
          name: 'Kontakt',
          mandantId: AKTEUR.id,
        }),
      ),
    ).toBe('NICHT_GEFUNDEN');
    expect(code(() => systemAkteur({ ...SYSTEM, id: 'x' }))).toBe('NICHT_AUTHENTIFIZIERT');
  });
});

describe('mitAudit', () => {
  const ctx = () => ({ tx: { fake: true } as never, akteur: personAkteur(AKTEUR), ...PORTS });

  it('protokolliert mit dem Akteur des Kontexts und der Uhrzeit der Uhr', async () => {
    let zeit: Date | null = null;
    const wert = await mitAudit(ctx(), async (_tx, zeitpunkt) => {
      zeit = zeitpunkt;
      return {
        wert: 42,
        protokoll: [
          { aktion: 'tcms.test.a', objektTyp: 'X', objektId: '1', programmId: 'p' },
          {
            aktion: 'tcms.test.b',
            objektTyp: 'X',
            objektId: '2',
            programmId: null,
            detail: { k: 1 },
          },
        ],
      };
    });
    expect(wert).toBe(42);
    expect(zeit).toEqual(new Date('2026-10-16T10:00:00Z'));
    expect(aufrufe.schreibeAudit).toHaveLength(2);
    // Ein Aufruf für alle Einträge, in der Reihenfolge der Operation.
    expect(aufrufe.folgen).toEqual([2]);
    expect(aufrufe.schreibeAudit[0]![1]).toEqual({
      actorId: AKTEUR.id,
      actorName: AKTEUR.name,
      aktion: 'tcms.test.a',
      objektTyp: 'X',
      objektId: '1',
      programmId: 'p',
      detail: {},
    });
    // Kein Zeitstempel und kein Tenant aus der Operation: beide setzt @tcms/db.
    expect(aufrufe.schreibeAudit[1]![1]).not.toHaveProperty('at');
    expect(aufrufe.schreibeAudit[1]![1]).not.toHaveProperty('tenantId');
  });

  it('eine Operation kann den Akteur im Protokoll nicht überschreiben', async () => {
    await mitAudit(ctx(), async () => ({
      wert: null,
      protokoll: {
        aktion: 'tcms.test.c',
        objektTyp: 'X',
        objektId: '3',
        programmId: null,
        actorId: 'fremd',
        actorName: 'Fremd',
      } as never,
    }));
    expect(aufrufe.schreibeAudit[0]![1]).toMatchObject({
      actorId: AKTEUR.id,
      actorName: AKTEUR.name,
    });
  });

  it('kennzeichnet Systemakteure: Präfix im Namen und systemakteur im Detail', async () => {
    const sys = { tx: { fake: true } as never, akteur: systemAkteur(SYSTEM), uhr: PORTS.uhr };
    await mitAudit(sys, async () => ({
      wert: null,
      protokoll: [
        { aktion: 'tcms.test.s', objektTyp: 'X', objektId: '4', programmId: null },
        {
          aktion: 'tcms.test.t',
          objektTyp: 'X',
          objektId: '5',
          programmId: null,
          detail: { k: 1 },
        },
      ],
    }));
    expect(aufrufe.schreibeAudit[0]![1]).toEqual({
      actorId: SYSTEM.id,
      actorName: 'System: Zustellung kanzleikonsole',
      aktion: 'tcms.test.s',
      objektTyp: 'X',
      objektId: '4',
      programmId: null,
      detail: { systemakteur: true },
    });
    expect(aufrufe.schreibeAudit[1]![1]).toMatchObject({ detail: { k: 1, systemakteur: true } });
    // Höchstlänge des Vertrags (200) auch mit Präfix.
    const lang = { ...sys, akteur: systemAkteur({ ...SYSTEM, name: 'x'.repeat(200) }) };
    await mitAudit(lang, async () => ({
      wert: null,
      protokoll: { aktion: 'tcms.test.u', objektTyp: 'X', objektId: '6', programmId: null },
    }));
    const name = (aufrufe.schreibeAudit[2]![1] as { actorName: string }).actorName;
    expect(name.startsWith('System: ')).toBe(true);
    expect(name).toHaveLength(200);
    // Befund 99: Zeichen außerhalb der BMP genau an der Grenze – nie ein
    // einzelnes Surrogat (der Treiber speicherte U+FFFD, die Kette bräche).
    for (const vorher of [190, 191, 192]) {
      const emoji = {
        ...sys,
        akteur: systemAkteur({
          ...SYSTEM,
          name: `${'x'.repeat(vorher)}\u{1f600}${'y'.repeat(200 - vorher - 1)}`,
        }),
      };
      await mitAudit(emoji, async () => ({
        wert: null,
        protokoll: { aktion: 'tcms.test.v', objektTyp: 'X', objektId: '8', programmId: null },
      }));
      const n = (aufrufe.schreibeAudit.at(-1)![1] as { actorName: string }).actorName;
      expect(/\p{Cs}/u.test(n), `Emoji nach ${vorher} Zeichen`).toBe(false);
      expect(Array.from(n).length, `Emoji nach ${vorher} Zeichen`).toBeLessThanOrEqual(200);
      expect(n.startsWith('System: xxx')).toBe(true);
    }
  });

  it('kuerzeAufZeichen kürzt nach Code Points, nie mitten im Surrogatpaar', async () => {
    const { kuerzeAufZeichen } = await import('../audit');
    const s = `${'x'.repeat(199)}\u{1f600}z`;
    expect(s.slice(0, 200).endsWith('\ud83d')).toBe(true); // die frühere Kürzung
    expect(kuerzeAufZeichen(s, 200)).toBe(`${'x'.repeat(199)}\u{1f600}`);
    expect(kuerzeAufZeichen('abc', 200)).toBe('abc');
    expect(kuerzeAufZeichen('\u{1f600}'.repeat(3), 2)).toBe('\u{1f600}'.repeat(2));
  });

  it('Personen tragen keine Systemkennzeichnung; eine Operation kann sie nicht setzen', async () => {
    await mitAudit(ctx(), async () => ({
      wert: null,
      protokoll: { aktion: 'tcms.test.p', objektTyp: 'X', objektId: '7', programmId: null },
    }));
    expect(aufrufe.schreibeAudit[0]![1]).toMatchObject({ actorName: AKTEUR.name, detail: {} });
    await expect(
      mitAudit(ctx(), async () => ({
        wert: null,
        protokoll: {
          aktion: 'tcms.test.q',
          objektTyp: 'X',
          objektId: '8',
          programmId: null,
          detail: { systemakteur: true },
        },
      })),
    ).rejects.toThrow(/reserviert/);
    expect(aufrufe.schreibeAudit).toHaveLength(1);
    // Auch an zweiter Stelle: geprüft wird vor dem Schreiben, nichts wird geschrieben.
    const folgenVorher = aufrufe.folgen.length;
    await expect(
      mitAudit(ctx(), async () => ({
        wert: null,
        protokoll: [
          { aktion: 'tcms.test.ok', objektTyp: 'X', objektId: '9', programmId: null },
          {
            aktion: 'tcms.test.r',
            objektTyp: 'X',
            objektId: '10',
            programmId: null,
            detail: { systemakteur: false },
          },
        ],
      })),
    ).rejects.toThrow(/reserviert/);
    expect(aufrufe.folgen).toHaveLength(folgenVorher);
    expect(aufrufe.schreibeAudit).toHaveLength(1);
  });

  it('weist eine Änderung ohne Protokoll ab', async () => {
    await expect(mitAudit(ctx(), async () => ({ wert: 1, protokoll: [] }))).rejects.toThrow(
      /ohne Audit-Eintrag/,
    );
    expect(aufrufe.schreibeAudit).toEqual([]);
  });
});

describe('Nachweis-Ablage des Dienstes', () => {
  const gut = {
    dokumentId: 'dok_2026-10-16.abc:1',
    dateiname: 'Abstimmung Oktober.csv',
    mime: 'text/csv',
    groesse: 1234,
    sha256: 'a'.repeat(64),
  };

  it('übernimmt einen gültigen Verweis (ohne Zusatzfelder)', async () => {
    expect(await verweisAblage.annehmen({ art: 'VERWEIS', verweis: gut })).toEqual(gut);
  });

  it('weist Dateiinhalte ab', async () => {
    await expect(
      verweisAblage.annehmen({
        art: 'DATEI',
        dateiname: 'x.csv',
        mime: 'text/csv',
        inhalt: new Uint8Array([1]),
      }),
    ).rejects.toMatchObject({ code: 'UNGUELTIG' });
  });

  const rlo = String.fromCharCode(0x202e);
  it.each([
    ['dokumentId leer', { dokumentId: '' }],
    ['dokumentId mit Pfad', { dokumentId: '../x' }],
    ['dokumentId zu lang', { dokumentId: 'a'.repeat(201) }],
    ['Dateiname mit Schrägstrich', { dateiname: 'a/b.csv' }],
    ['Dateiname mit Backslash', { dateiname: 'a\\b.csv' }],
    ['Dateiname mit Steuerzeichen', { dateiname: 'a\nb.csv' }],
    ['Dateiname mit Richtungszeichen', { dateiname: `rechnung${rlo}vsc.exe` }],
    ['Dateiname ..', { dateiname: '..' }],
    ['Dateiname zu lang', { dateiname: `${'a'.repeat(252)}.csv` }],
    ['MIME ungültig', { mime: 'text' }],
    ['MIME mit Parameter', { mime: 'text/html; charset=utf-8' }],
    ['Größe negativ', { groesse: -1 }],
    ['Größe gebrochen', { groesse: 1.5 }],
    ['Größe zu groß', { groesse: 2 ** 31 }],
    ['Größe als Text', { groesse: '12' }],
    ['SHA-256 zu kurz', { sha256: 'a'.repeat(63) }],
    ['SHA-256 Großbuchstaben', { sha256: 'A'.repeat(64) }],
    ['Zusatzfeld', { pfad: '/etc/passwd' }],
  ])('weist ab: %s', async (_n, aenderung) => {
    const verweis = { ...gut, ...aenderung } as never;
    expect(Object.keys(pruefeVerweis(verweis)).length).toBeGreaterThan(0);
    await expect(verweisAblage.annehmen({ art: 'VERWEIS', verweis })).rejects.toMatchObject({
      code: 'UNGUELTIG',
    });
  });

  it('weist Nicht-Objekte ab', () => {
    for (const v of [null, 'x', 1, []]) expect(pruefeVerweis(v)).toHaveProperty('verweis');
  });
});
