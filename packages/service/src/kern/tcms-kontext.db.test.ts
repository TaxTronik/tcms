// =============================================================================
// Tax-CMS-Kontext gegen PostgreSQL (DB_TESTS=1, DATABASE_URL = tcms_app, mit
// Demo-Seed): Rechte (TS-03), Mandanten- und Tenant-Trennung ohne
// Existenz-Orakel, Eingabeprüfung, Stichtag und Maskierung vertraulicher
// Feststellungen im Service.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DienstFehler, type Akteur, type KontextEingabe } from '@tcms/contract';
import { mitTenant } from '@tcms/db';
import { DEMO_IDS, DEMO_MANDANTEN, DEMO_TENANT_ID } from '@tcms/db/demo';
import { DEMODATEN_FRIST_MS, sperreDemodaten } from '../__tests__/demodaten-sperre';
import { verweisAblage } from '../ablage';
import { imDienst, type PersonenVerzeichnis, type Uhr } from '../kontext';
import { beteiligteVon } from '../rechte';
import { jeAktuellerKontext, ladeKontext, type TcmsKontext } from './tcms-kontext';

const AKTIV = process.env['DB_TESTS'] === '1';

const UHR: Uhr = { jetzt: () => new Date('2026-10-16T10:00:00Z'), heute: () => '2026-10-16' };
const angefragt: string[][] = [];
const PERSONEN: PersonenVerzeichnis = {
  namen: async (ids) => {
    angefragt.push([...ids]);
    return new Map(ids.map((id) => [id, `Person ${id.slice(-4)}`]));
  },
};
const PORTS = { uhr: UHR, personen: PERSONEN, ablage: verweisAblage };

const kanzlei = (
  id: string,
  mandantId: string | null,
  p: { tenantId?: string; admin?: boolean; bt?: boolean; zustaendig?: boolean; hb?: boolean } = {},
): Akteur => ({
  art: 'KANZLEI',
  tenantId: p.tenantId ?? DEMO_TENANT_ID,
  id,
  name: 'Kanzleiperson',
  istAdmin: p.admin ?? false,
  istBerufstraeger: p.bt ?? false,
  mandant: mandantId
    ? {
        id: mandantId,
        zustaendigBerufstraeger: p.zustaendig ?? false,
        hauptbearbeitung: p.hb ?? false,
      }
    : null,
});
const kontakt = (id: string, mandantId: string): Akteur => ({
  art: 'MANDANT',
  tenantId: DEMO_TENANT_ID,
  id,
  name: 'Kontakt',
  mandantId,
});

const lade = (a: Akteur, eingabe: unknown): Promise<TcmsKontext> =>
  imDienst(a, PORTS, (ctx) => ladeKontext(ctx, eingabe as KontextEingabe));

async function fehlerVon(p: Promise<unknown>): Promise<DienstFehler> {
  try {
    await p;
  } catch (e) {
    if (e instanceof DienstFehler) return e;
    throw e;
  }
  throw new Error('Kein Fehler, obwohl einer erwartet war');
}

const anna = kanzlei(DEMO_IDS.anna, DEMO_IDS.outdoor, { admin: true, bt: true, zustaendig: true });
// Thomas: Berufsträger der Kanzlei mit Zugriff auf Beispiel Outdoor, aber dort weder zuständig noch Admin.
const thomas = kanzlei(DEMO_IDS.thomas, DEMO_IDS.outdoor, { bt: true });

describe.skipIf(!AKTIV)('Tax-CMS-Kontext gegen PostgreSQL', () => {
  let vertraulichId = '';
  let vertraulichTitel = '';

  let entsperren: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    entsperren = await sperreDemodaten();
    // Eine Beispiel-Outdoor-Feststellung, an der Thomas nicht beteiligt ist, vertraulich setzen.
    await mitTenant(DEMO_TENANT_ID, async (tx) => {
      const kandidaten = await tx.feststellung.findMany({
        where: { programm: { mandantId: DEMO_IDS.outdoor }, vertraulich: false },
        include: { massnahmen: { select: { verantwortlich: true } } },
        orderBy: { nummer: 'asc' },
      });
      const f = kandidaten.find((x) => !beteiligteVon(x).includes(DEMO_IDS.thomas));
      if (!f) throw new Error('Seed ohne passende Feststellung');
      vertraulichId = f.id;
      vertraulichTitel = f.titel;
      await tx.feststellung.update({ where: { id: f.id }, data: { vertraulich: true } });
    });
  }, DEMODATEN_FRIST_MS);

  afterAll(async () => {
    try {
      if (vertraulichId) {
        await mitTenant(DEMO_TENANT_ID, (tx) =>
          tx.feststellung.update({ where: { id: vertraulichId }, data: { vertraulich: false } }),
        );
      }
    } finally {
      // Erst nach dem Zurücksetzen: andere Dateien sehen nie den Zwischenstand.
      await entsperren?.();
    }
  });

  it('lädt den Kontext für eine Kanzleiperson mit Bezug (aktueller Stand)', async () => {
    angefragt.length = 0;
    const k = await lade(anna, { mandantId: DEMO_IDS.outdoor });
    expect(k.mandant).toEqual({
      id: DEMO_IDS.outdoor,
      name: 'Beispiel Outdoor GmbH',
      rechtsform: 'KapG',
      datevNr: '4711',
    });
    expect(k.programm).not.toBeNull();
    expect(k.risiken.length).toBeGreaterThan(0);
    expect(k.kontrollen.length).toBeGreaterThan(0);
    expect(k.historisch).toBe(false);
    expect(k.stand.toISOString()).toBe('2026-10-16T00:00:00.000Z');
    expect(k.heute.toISOString()).toBe('2026-10-16T00:00:00.000Z');
    // Rollen der Mandantenseite aus MandantKontaktRolle, keine Zuständigkeit der Kanzlei.
    expect(k.kontaktRollen).toContainEqual(
      expect.objectContaining({ kontaktId: DEMO_IDS.jana, rolle: 'GESETZLICHER_VERTRETER' }),
    );
    expect(k.mandant).not.toHaveProperty('berufstraegerId');
    // Namen nur über den Port, in einem Aufruf.
    expect(angefragt).toHaveLength(1);
    expect(k.namen.get(DEMO_IDS.jana)).toBe(`Person ${DEMO_IDS.jana.slice(-4)}`);
  });

  it('Stichtag: vor heute historisch, ab heute aktueller Stand', async () => {
    const alt = await lade(anna, { mandantId: DEMO_IDS.outdoor, stand: '2026-03-31' });
    expect(alt.historisch).toBe(true);
    expect(alt.stand.toISOString()).toBe('2026-03-31T00:00:00.000Z');
    const zukunft = await lade(anna, { mandantId: DEMO_IDS.outdoor, stand: '2027-01-01' });
    expect(zukunft.historisch).toBe(false);
    expect(zukunft.stand.toISOString()).toBe('2026-10-16T00:00:00.000Z');
  });

  it('Mandantenkontakt mit aktiver Rolle liest den eigenen Mandanten', async () => {
    const k = await lade(kontakt(DEMO_IDS.jana, DEMO_IDS.outdoor), {
      mandantId: DEMO_IDS.outdoor,
    });
    expect(k.mandant.id).toBe(DEMO_IDS.outdoor);
  });

  it('TS-03: ohne bestätigten Bezug kein Lesen – auch nicht als Admin', async () => {
    const ohne = kanzlei(DEMO_IDS.anna, null, { admin: true, bt: true });
    expect((await fehlerVon(lade(ohne, { mandantId: DEMO_IDS.outdoor }))).code).toBe(
      'NICHT_GEFUNDEN',
    );
    // Bezug auf einen anderen Mandanten desselben Tenants.
    const anderer = kanzlei(DEMO_IDS.anna, DEMO_IDS.wohnen, { admin: true, bt: true });
    expect((await fehlerVon(lade(anderer, { mandantId: DEMO_IDS.outdoor }))).code).toBe(
      'NICHT_GEFUNDEN',
    );
  });

  it('TS-03: Mandantenkontakt nur beim eigenen Mandanten und nur mit aktiver Rolle', async () => {
    // Jana (Beispiel Outdoor) fragt Beispiel Wohnen an.
    const fremd = await fehlerVon(
      lade(kontakt(DEMO_IDS.jana, DEMO_IDS.outdoor), { mandantId: DEMO_IDS.wohnen }),
    );
    expect(fremd.code).toBe('NICHT_GEFUNDEN');
    // Bestätigter Kontakt von Beispiel Outdoor ohne Rolle in MandantKontaktRolle.
    const ohneRolle = await fehlerVon(
      lade(kontakt(randomUUID(), DEMO_IDS.outdoor), { mandantId: DEMO_IDS.outdoor }),
    );
    expect(ohneRolle.code).toBe('NICHT_GEFUNDEN');
  });

  it('fremder Tenant und unbekannte ID: dieselbe Antwort (kein Existenz-Orakel)', async () => {
    // Bezug stimmt, aber der Akteur gehört zu einem anderen Tenant: RLS verbirgt Beispiel Outdoor.
    const fremderTenant = kanzlei(randomUUID(), DEMO_IDS.outdoor, {
      tenantId: randomUUID(),
      admin: true,
      bt: true,
      zustaendig: true,
    });
    const a = await fehlerVon(lade(fremderTenant, { mandantId: DEMO_IDS.outdoor }));
    const unbekannt = randomUUID();
    const b = await fehlerVon(
      lade(kanzlei(DEMO_IDS.anna, unbekannt, { admin: true }), { mandantId: unbekannt }),
    );
    const c = await fehlerVon(
      lade(kanzlei(DEMO_IDS.anna, null, { admin: true }), { mandantId: DEMO_IDS.outdoor }),
    );
    for (const f of [a, b, c]) {
      expect(f.code).toBe('NICHT_GEFUNDEN');
      expect(f.message).toBe('NICHT_GEFUNDEN');
      expect(f.felder).toBeUndefined();
    }
  });

  it('ungültige Eingaben: UNGUELTIG mit Feldern', async () => {
    for (const eingabe of [
      { mandantId: 'kein-uuid' },
      { mandantId: DEMO_IDS.outdoor, stand: '2026-02-30' },
      { mandantId: DEMO_IDS.outdoor, stand: '16.10.2026' },
      { mandantId: DEMO_IDS.outdoor, historisch: true },
      { mandantId: DEMO_IDS.outdoor, tenantId: randomUUID() },
      null,
    ]) {
      const f = await fehlerVon(lade(anna, eingabe));
      expect(f.code).toBe('UNGUELTIG');
      expect(Object.keys(f.felder ?? {}).length).toBeGreaterThan(0);
    }
  });

  it('vertrauliche Feststellung: für Nicht-Beteiligte maskiert, für Admin sichtbar', async () => {
    const offen = (await lade(anna, { mandantId: DEMO_IDS.outdoor })).feststellungen.find(
      (f) => f.id === vertraulichId,
    );
    expect(offen).toMatchObject({ maskiert: false, titel: vertraulichTitel, vertraulich: true });

    const maskiert = (await lade(thomas, { mandantId: DEMO_IDS.outdoor })).feststellungen.find(
      (f) => f.id === vertraulichId,
    );
    // Nur die Felder des dedizierten Lesepfads (RT-01).
    expect(Object.keys(maskiert ?? {}).sort()).toEqual([
      'erfasstAm',
      'id',
      'maskiert',
      'nummer',
      'status',
      'vertraulich',
    ]);
    expect(maskiert).toMatchObject({ maskiert: true, vertraulich: true });

    // Mandantenkontakte sind nie Beteiligte im Sinne von `kannVertraulichLesen`.
    const portal = (
      await lade(kontakt(DEMO_IDS.jana, DEMO_IDS.outdoor), { mandantId: DEMO_IDS.outdoor })
    ).feststellungen.find((f) => f.id === vertraulichId);
    expect(portal).toMatchObject({ maskiert: true });
  });

  it('jeAktuellerKontext: je Mandant derselbe Kontext wie ladeKontext, auch über Blockgrenzen', async () => {
    const ohneNamen = ({ namen: _n, ...rest }: TcmsKontext) => rest;
    const zugang = (id: string) =>
      id === DEMO_IDS.outdoor
        ? thomas // nicht beteiligt: maskiert wie bei ladeKontext
        : kanzlei(DEMO_IDS.anna, id, { admin: true, bt: true, zustaendig: true });
    const einzeln = new Map<string, TcmsKontext>();
    for (const m of DEMO_MANDANTEN)
      einzeln.set(m.id, await lade(zugang(m.id), { mandantId: m.id }));
    const block: TcmsKontext[] = [];
    await imDienst(kanzlei(DEMO_IDS.anna, null, { admin: true }), PORTS, (ctx) =>
      jeAktuellerKontext(
        ctx,
        [
          ...DEMO_MANDANTEN.map((m) => ({ mandantId: m.id, akteur: zugang(m.id) })),
          {
            mandantId: DEMO_IDS.outdoor,
            akteur: anna, // doppelter Eintrag: der erste gilt
          },
        ],
        (k) => block.push(k),
        { blockGroesse: 2 },
      ),
    );
    expect(block).toHaveLength(DEMO_MANDANTEN.length);
    for (const k of block) {
      expect(k.namen.size).toBe(0);
      expect(ohneNamen(k)).toEqual(ohneNamen(einzeln.get(k.mandant.id)!));
    }
    const outdoor = block.find((k) => k.mandant.id === DEMO_IDS.outdoor)!;
    expect(outdoor.feststellungen.find((f) => f.id === vertraulichId)).toMatchObject({
      maskiert: true,
    });
  });

  it('jeAktuellerKontext: ohne Leserecht und fremde Mandanten entfallen', async () => {
    const block: string[] = [];
    await imDienst(kanzlei(DEMO_IDS.anna, null, { admin: true }), PORTS, (ctx) =>
      jeAktuellerKontext(
        ctx,
        [
          // Bezug auf einen anderen Mandanten als den angefragten: kein Leserecht.
          { mandantId: DEMO_IDS.outdoor, akteur: kanzlei(DEMO_IDS.anna, DEMO_IDS.wohnen) },
          { mandantId: randomUUID(), akteur: kanzlei(DEMO_IDS.anna, null) },
          { mandantId: DEMO_IDS.manufaktur, akteur: kontakt(DEMO_IDS.jana, DEMO_IDS.outdoor) },
          { mandantId: DEMO_IDS.wohnen, akteur: kanzlei(DEMO_IDS.anna, DEMO_IDS.wohnen) },
        ],
        (k) => block.push(k.mandant.id),
      ),
    );
    expect(block).toEqual([DEMO_IDS.wohnen]);
  });

  it('Mandant.aktiv wirkt nicht: inaktiver Mandant wie jeder andere (Zugang steuert die kanzleikonsole)', async () => {
    const t = randomUUID();
    const m = randomUUID();
    await mitTenant(t, (tx) =>
      tx.mandant.create({
        data: { id: m, name: 'Inaktiv GmbH', rechtsform: 'KapG', aktiv: false },
      }),
    );
    const a = kanzlei(randomUUID(), m, { tenantId: t, admin: true, zustaendig: true });
    expect((await lade(a, { mandantId: m })).mandant.id).toBe(m);
    const block: string[] = [];
    await imDienst(a, PORTS, (ctx) =>
      jeAktuellerKontext(ctx, [{ mandantId: m, akteur: a }], (k) => block.push(k.mandant.id)),
    );
    expect(block).toEqual([m]);
  });

  it('lädt nur, was der Kontext braucht: kein Snapshot der Beschreibungen, keine Werte der Durchführungen', async () => {
    const args: unknown[] = [];
    await imDienst(
      kanzlei(DEMO_IDS.anna, DEMO_IDS.outdoor, { admin: true, zustaendig: true }),
      PORTS,
      (ctx) => {
        const programm = new Proxy(ctx.tx.tcmsProgramm, {
          get(ziel, name, empfaenger) {
            const wert = Reflect.get(ziel, name, empfaenger) as unknown;
            if (name !== 'findFirst' || typeof wert !== 'function') return wert;
            return (a: unknown) => {
              args.push(a);
              return (wert as (x: unknown) => unknown).call(ziel, a);
            };
          },
        });
        const tx = new Proxy(ctx.tx, {
          get: (ziel, name, empfaenger) =>
            name === 'tcmsProgramm' ? programm : (Reflect.get(ziel, name, empfaenger) as unknown),
        });
        return ladeKontext({ ...ctx, tx }, { mandantId: DEMO_IDS.outdoor });
      },
    );
    const inhalt = (args[0] as { include: Record<string, { select?: Record<string, unknown> }> })
      .include;
    const beschreibungen = Object.keys(inhalt['beschreibungen']!.select!);
    expect(beschreibungen).toContain('snapshotSha256');
    expect(beschreibungen).not.toContain('snapshot');
    const kontrollen = inhalt['kontrollen'] as unknown as {
      include: { durchfuehrungen: { select: Record<string, unknown> } };
    };
    const durchfuehrungen = Object.keys(kontrollen.include.durchfuehrungen.select);
    for (const gross of ['schritte', 'werte', 'ergebnisKommentar'])
      expect(durchfuehrungen).not.toContain(gross);
  });
});
