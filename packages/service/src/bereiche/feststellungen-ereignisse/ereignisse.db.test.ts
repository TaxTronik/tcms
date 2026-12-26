// =============================================================================
// Ereigniseingang, Triage und Portal-Meldung gegen PostgreSQL (DB_TESTS=1):
// Rechte je Operation, Mandanten- und Tenant-Trennung, TS-04 auf dem Weg
// „Folge → Feststellung", Vier-Augen beim Verwerfen (Antragsteller aus der
// gesperrten Zeile), TS-05 bei gleichzeitigen Übergängen, Anlagen nur als
// Verweise (TS-09) und Audit je Änderung.
// =============================================================================

import { randomBytes } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  EreignisDetailSchema,
  EreignisListeSchema,
  PortalMeldungenSchema,
  type Akteur,
  type AnlageVerweis,
} from '@tcms/contract';
import { schreibeAudit } from '@tcms/db';
import { imDienst, kalendertag, type DienstKontext } from '../../kontext';
import {
  beantrageEreignisVerwerfen,
  bestaetigeEreignisVerwerfen,
  erfasseEreignis,
  erledigeFolge,
  fuegeFolgeHinzu,
  legeEreignisAn,
  legeFolgenAn,
  lehneEreignisVerwerfenAb,
  nehmeEreignisInPruefung,
  schliesseEreignisAb,
  verwerfeFolge,
} from './ereignisse';
import { ladeEreignis, ladeEreignisAnlage, ladeEreignisse } from './ereignisse-lesen';
import { ladePortalUebersicht } from '../lesepfade/portal';
import { risikoBewertungBestaetigen } from '../risiken-kontrollen/risiken';
import { ladePortalMeldungen, meldeEreignis } from './portal';
import {
  akteure,
  antraegeImAudit,
  aufwaermen,
  auditZahl,
  baueWelt,
  fehlerVon,
  genauEinerKonflikt,
  gleichzeitig,
  im,
  inTenant,
  PORTS,
  type Welt,
} from './testwelt';

const AKTIV = process.env['DB_TESTS'] === '1';
const BEGRUENDUNG = 'Meldung betrifft einen anderen Mandanten, irrtümlich gemeldet.';
/** Kennung eines Antrags, die es nicht gibt (Zugriffsprüfungen vor dem Antrag). */
const IRGENDEIN_ANTRAG = '00000000-0000-4000-8000-000000000001';

describe.skipIf(!AKTIV)('Ereignisse gegen PostgreSQL', () => {
  let w: Welt;
  let A: ReturnType<typeof akteure>;

  beforeAll(async () => {
    w = await baueWelt();
    A = akteure(w);
    await aufwaermen(w);
  });

  /** Ereignis mit Katalogfolgen (T-02: Profil, Risiko EC-UST-05, Kontrolle K-EC-02 …). */
  async function neuesEreignis(typ = 'T-02', programmId = w.programm, tenant = w.tenant) {
    return inTenant(
      w,
      async (tx) => {
        const e = await legeEreignisAn(tx, {
          programmId,
          typ,
          titel: 'Neues Lager in Tschechien',
          beschreibung: 'Seit September Lager bei einem Fulfillment-Dienstleister in Prag.',
          quelle: 'MANUELL',
          gemeldetVon: w.p.hb,
          ereignisDatum: new Date('2026-09-01T00:00:00Z'),
          zeitpunkt: new Date('2026-10-02T09:00:00Z'),
        });
        const folgen = await tx.ereignisFolge.findMany({
          where: { ereignisId: e.id },
          orderBy: { id: 'asc' },
        });
        return { ...e, folgenListe: folgen };
      },
      tenant,
    );
  }

  /** Folge einer bestimmten Art an ein Ereignis hängen (als Vorschlag). */
  async function folgeAn(
    ereignisId: string,
    art: 'HINWEIS' | 'FESTSTELLUNG_ANLEGEN' | 'RISIKO_NEU_BEWERTEN' | 'KONTROLLE_AUSSERPLANMAESSIG',
    ziel: string | null = null,
    tenant = w.tenant,
  ) {
    return inTenant(
      w,
      (tx) => tx.ereignisFolge.create({ data: { ereignisId, art, ziel, text: 'Vorschlag' } }),
      tenant,
    );
  }

  /** Kennung des offenen Antrags (wie `verwerfenAntrag.antragId` im Detail). */
  async function antragVon(ereignisId: string): Promise<string> {
    const e = await inTenant(w, (tx) =>
      tx.ereignis.findUniqueOrThrow({ where: { id: ereignisId } }),
    );
    return e.verwerfenAntragId;
  }

  /** Bestätigt das Verwerfen mit der Kennung des aktuellen Antrags. */
  async function bestaetige(a: Akteur, ereignisId: string) {
    const antragId = await antragVon(ereignisId);
    return im(a, (ctx) =>
      bestaetigeEreignisVerwerfen(ctx, { mandantId: w.mandant, ereignisId, antragId }),
    );
  }

  // ---------------------------------------------------------------------------
  // Zugriff für alle Operationen
  // ---------------------------------------------------------------------------

  type Op = {
    name: string;
    lauf: (ctx: DienstKontext, ereignisId: string, folgeId: string) => Promise<unknown>;
  };
  const ops: Op[] = [
    {
      name: 'in Prüfung',
      lauf: (ctx, id) => nehmeEreignisInPruefung(ctx, { mandantId: w.mandant, ereignisId: id }),
    },
    {
      name: 'Folgen anlegen',
      lauf: (ctx, id, fid) =>
        legeFolgenAn(ctx, { mandantId: w.mandant, ereignisId: id, folgen: [{ folgeId: fid }] }),
    },
    {
      name: 'Folge hinzufügen',
      lauf: (ctx, id) =>
        fuegeFolgeHinzu(ctx, {
          mandantId: w.mandant,
          ereignisId: id,
          art: 'HINWEIS',
          text: 'Prüfen lassen',
        }),
    },
    {
      name: 'Folge erledigen',
      lauf: (ctx, id, fid) =>
        erledigeFolge(ctx, { mandantId: w.mandant, ereignisId: id, folgeId: fid }),
    },
    {
      name: 'Folge verwerfen',
      lauf: (ctx, id, fid) =>
        verwerfeFolge(ctx, {
          mandantId: w.mandant,
          ereignisId: id,
          folgeId: fid,
          begruendung: BEGRUENDUNG,
        }),
    },
    {
      name: 'abschließen',
      lauf: (ctx, id) => schliesseEreignisAb(ctx, { mandantId: w.mandant, ereignisId: id }),
    },
    {
      name: 'Verwerfen beantragen',
      lauf: (ctx, id) =>
        beantrageEreignisVerwerfen(ctx, {
          mandantId: w.mandant,
          ereignisId: id,
          begruendung: BEGRUENDUNG,
        }),
    },
    {
      name: 'Verwerfen bestätigen',
      lauf: (ctx, id) =>
        bestaetigeEreignisVerwerfen(ctx, {
          mandantId: w.mandant,
          ereignisId: id,
          antragId: IRGENDEIN_ANTRAG,
        }),
    },
    {
      name: 'Verwerfen ablehnen',
      lauf: (ctx, id) => lehneEreignisVerwerfenAb(ctx, { mandantId: w.mandant, ereignisId: id }),
    },
    {
      name: 'Detail',
      lauf: (ctx, id) => ladeEreignis(ctx, { mandantId: w.mandant, ereignisId: id }),
    },
    {
      name: 'Anlage',
      lauf: (ctx, id) =>
        ladeEreignisAnlage(ctx, { mandantId: w.mandant, ereignisId: id, sha256: 'a'.repeat(64) }),
    },
  ];

  for (const op of ops) {
    it(`${op.name}: ohne Bezug, fremder Mandant/Tenant, Mandantenkontakte, fremde Objekt-IDs → NICHT_GEFUNDEN`, async () => {
      const e = await neuesEreignis();
      const f = await folgeAn(e.id, 'HINWEIS');
      for (const a of [
        A.ohneBezug,
        A.fremdBezug,
        A.fremdTenant,
        A.leerTenant,
        A.gv,
        A.tcb,
        A.ma,
        A.ohneRolle,
      ]) {
        const x = await fehlerVon(im(a, (ctx) => op.lauf(ctx, e.id, f.id)));
        expect(x.code, `${op.name} als ${a.art} ${a.id}`).toBe('NICHT_GEFUNDEN');
        expect(x.message).toBe('NICHT_GEFUNDEN');
      }
      // Ereignis eines anderen Mandanten (selber Tenant) bzw. fremden Tenants, unbekannte ID.
      const fremd = await neuesEreignis('T-02', w.programmFremd);
      const ff = await folgeAn(fremd.id, 'HINWEIS');
      const b = await neuesEreignis('T-02', w.programmB, w.tenantB);
      for (const [eid, fid] of [
        [fremd.id, ff.id],
        [b.id, b.folgenListe[0]!.id],
        ['cunbekannt000000000000000', 'cunbekannt000000000000001'],
        // Folge eines anderen Ereignisses (anderer Mandant) unter dem eigenen Ereignis.
        ...(['Folgen anlegen', 'Folge erledigen', 'Folge verwerfen'].includes(op.name)
          ? [[e.id, ff.id]]
          : []),
      ] as const) {
        const x = await fehlerVon(im(A.admin, (ctx) => op.lauf(ctx, eid, fid)));
        expect(x.code, `${op.name} mit ${eid}/${fid}`).toBe('NICHT_GEFUNDEN');
      }
      expect(await auditZahl(w, fremd.id)).toBe(0);
      expect(await auditZahl(w, e.id)).toBe(0);
    });
  }

  it('Lesezugriff ohne Bearbeitungsrecht → NICHT_BERECHTIGT mit Grund, keine Änderung', async () => {
    const e = await neuesEreignis();
    const f = await folgeAn(e.id, 'HINWEIS');
    for (const op of ops.filter((o) => o.name !== 'Detail' && o.name !== 'Anlage')) {
      const x = await fehlerVon(im(A.leser, (ctx) => op.lauf(ctx, e.id, f.id)));
      expect(x.code, op.name).toBe('NICHT_BERECHTIGT');
      expect(x.grund, op.name).toBe('BEARBEITEN');
      expect(x.message).toBe('Dieser Schritt ist zuständigen Personen vorbehalten.');
    }
    expect(await auditZahl(w, e.id)).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // In Prüfung nehmen
  // ---------------------------------------------------------------------------

  it('in Prüfung: NEU → IN_TRIAGE mit Audit; gleichzeitig → genau einmal', async () => {
    const e = await neuesEreignis();
    const nimm = () =>
      im(A.hb, (ctx) => nehmeEreignisInPruefung(ctx, { mandantId: w.mandant, ereignisId: e.id }));
    expect(genauEinerKonflikt(await gleichzeitig(nimm, nimm))).toBe(true);
    const x = await inTenant(w, (tx) => tx.ereignis.findUniqueOrThrow({ where: { id: e.id } }));
    expect(x).toMatchObject({ status: 'IN_TRIAGE', triagiertVon: w.p.hb });
    expect(await auditZahl(w, e.id, 'tcms.ereignis.in_triage')).toBe(1);
  });

  // ---------------------------------------------------------------------------
  // Folgen anlegen
  // ---------------------------------------------------------------------------

  it('TS-04 Folge „Feststellung anlegen": „NEIN" ohne Würdigungsrecht wird „UNKLAR", mit Recht „NEIN"', async () => {
    for (const [a, erwartet] of [
      [A.hb, 'UNKLAR'],
      [A.adminOhneBt, 'UNKLAR'],
      [A.zbt, 'NEIN'],
    ] as const) {
      const e = await neuesEreignis();
      const f = await folgeAn(e.id, 'FESTSTELLUNG_ANLEGEN');
      const r = await im(a, (ctx) =>
        legeFolgenAn(ctx, {
          mandantId: w.mandant,
          ereignisId: e.id,
          folgen: [
            {
              folgeId: f.id,
              feststellung: {
                titel: 'Lager ohne Registrierung',
                klasse: 'STEUERLICHER_FEHLER',
                schwere: 'HOCH',
                auswirkung: 'NEIN',
              },
            },
          ],
        }),
      );
      const angelegt = r.folgen[0]!;
      expect(angelegt).toMatchObject({
        status: 'ERLEDIGT',
        auswirkungHerabgestuft: erwartet === 'UNKLAR',
      });
      const fs = await inTenant(w, (tx) =>
        tx.feststellung.findUniqueOrThrow({ where: { id: angelegt.objektId! } }),
      );
      expect(fs).toMatchObject({
        auswirkung: erwartet,
        quelle: 'EREIGNIS',
        ereignisId: e.id,
        programmId: w.programm,
        erfasstVon: a.id,
      });
      expect(await auditZahl(w, fs.id, 'tcms.feststellung.erfasst')).toBe(1);
    }
  });

  it('Folgen anlegen: Risiko markieren, Kontrolle einplanen, Triage-Start und Audit je Folge', async () => {
    const e = await neuesEreignis('T-02');
    const r = await folgeAn(e.id, 'RISIKO_NEU_BEWERTEN', 'EC-UST-02');
    const k = await folgeAn(e.id, 'KONTROLLE_AUSSERPLANMAESSIG', 'K-EC-02');
    const ergebnis = await im(A.hb, (ctx) =>
      legeFolgenAn(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        folgen: [
          { folgeId: r.id, zustaendig: { id: w.p.ma, art: 'MANDANT' } },
          { folgeId: k.id, frist: '2026-11-30', zustaendig: { id: w.p.leser, art: 'KANZLEI' } },
        ],
      }),
    );
    expect(ergebnis.folgen.map((f) => f.status)).toEqual(['ANGELEGT', 'ANGELEGT']);
    const [risiko, folgeK, ereignis] = await inTenant(
      w,
      async (tx) =>
        [
          await tx.risiko.findUniqueOrThrow({ where: { id: w.risiko } }),
          await tx.ereignisFolge.findUniqueOrThrow({ where: { id: k.id } }),
          await tx.ereignis.findUniqueOrThrow({ where: { id: e.id } }),
        ] as const,
    );
    expect(risiko.neuBewerten).toBe(true);
    expect(folgeK).toMatchObject({ status: 'ANGELEGT', zustaendig: w.p.leser });
    expect(ereignis.status).toBe('IN_TRIAGE');
    expect(await auditZahl(w, r.id, 'tcms.ereignis.folge_angelegt')).toBe(1);
    expect(await auditZahl(w, folgeK.objektId!, 'tcms.durchfuehrung.ausserplanmaessig')).toBe(1);
  });

  it('Folgen anlegen: ungültige Angaben → UNGUELTIG ohne Änderung', async () => {
    const e = await neuesEreignis();
    const k = await folgeAn(e.id, 'KONTROLLE_AUSSERPLANMAESSIG', 'K-EC-02');
    const fs = await folgeAn(e.id, 'FESTSTELLUNG_ANLEGEN');
    const h = await folgeAn(e.id, 'HINWEIS');
    const inaktiv = await folgeAn(e.id, 'RISIKO_NEU_BEWERTEN', 'EC-UST-13');
    for (const folgen of [
      [{ folgeId: k.id }], // ohne Frist
      [{ folgeId: k.id, frist: '2026-10-01' }], // Frist in der Vergangenheit
      [{ folgeId: fs.id }], // ohne Feststellungsangaben
      [{ folgeId: h.id, zustaendig: { id: w.p.ohneRolle, art: 'MANDANT' as const } }],
      [{ folgeId: h.id, zustaendig: { id: w.p.gvFremd, art: 'MANDANT' as const } }],
      // Kontakte des Mandanten (ausgeschieden, aktiv) sind keine Kanzleipersonen (Befund 39).
      [{ folgeId: h.id, zustaendig: { id: w.p.ohneRolle, art: 'KANZLEI' as const } }],
      [{ folgeId: h.id, zustaendig: { id: w.p.ma, art: 'KANZLEI' as const } }],
      [{ folgeId: inaktiv.id }],
      [{ folgeId: h.id }, { folgeId: h.id }], // doppelt
    ]) {
      const x = await fehlerVon(
        im(A.hb, (ctx) => legeFolgenAn(ctx, { mandantId: w.mandant, ereignisId: e.id, folgen })),
      );
      expect(x.code, JSON.stringify(folgen)).toBe('UNGUELTIG');
    }
    expect(await auditZahl(w, e.id)).toBe(0);
  });

  it('TS-05 Folgen anlegen: dieselbe Folge gleichzeitig → genau einmal (eine Feststellung)', async () => {
    for (let runde = 0; runde < 3; runde++) {
      const e = await neuesEreignis();
      const f = await folgeAn(e.id, 'FESTSTELLUNG_ANLEGEN');
      // Bereits in Triage: Nur die Übernahme der Folge selbst schützt (nicht der Triage-Start).
      await im(A.hb, (ctx) =>
        nehmeEreignisInPruefung(ctx, { mandantId: w.mandant, ereignisId: e.id }),
      );
      const lege = () =>
        im(A.hb, (ctx) =>
          legeFolgenAn(ctx, {
            mandantId: w.mandant,
            ereignisId: e.id,
            folgen: [
              {
                folgeId: f.id,
                feststellung: {
                  titel: 'Lager ohne Registrierung',
                  klasse: 'HINWEIS',
                  schwere: 'GERING',
                  auswirkung: 'UNKLAR',
                },
              },
            ],
          }),
        );
      expect(genauEinerKonflikt(await gleichzeitig(lege, lege)), `Runde ${runde}`).toBe(true);
      expect(
        await inTenant(w, (tx) => tx.feststellung.count({ where: { ereignisId: e.id } })),
      ).toBe(1);
      expect(await auditZahl(w, f.id, 'tcms.ereignis.folge_angelegt')).toBe(1);
    }
  });

  // ---------------------------------------------------------------------------
  // Folge hinzufügen, erledigen, verwerfen
  // ---------------------------------------------------------------------------

  it('Folge hinzufügen: Code je Art Pflicht; angelegt als Vorschlag mit Audit', async () => {
    const e = await neuesEreignis();
    const fuege = (
      art: 'RISIKO_NEU_BEWERTEN' | 'KONTROLLE_AUSSERPLANMAESSIG' | 'HINWEIS',
      ziel?: string,
    ) =>
      im(A.hb, (ctx) =>
        fuegeFolgeHinzu(ctx, {
          mandantId: w.mandant,
          ereignisId: e.id,
          art,
          ziel,
          text: 'Länder-Monitor ergänzen',
        }),
      );
    expect((await fehlerVon(fuege('RISIKO_NEU_BEWERTEN'))).code).toBe('UNGUELTIG');
    expect((await fehlerVon(fuege('KONTROLLE_AUSSERPLANMAESSIG', 'EC-UST-02'))).code).toBe(
      'UNGUELTIG',
    );
    const r = await fuege('RISIKO_NEU_BEWERTEN', 'ec-ust-02');
    const f = await inTenant(w, (tx) =>
      tx.ereignisFolge.findUniqueOrThrow({ where: { id: r.id } }),
    );
    expect(f).toMatchObject({ status: 'VORGESCHLAGEN', ziel: 'EC-UST-02', ereignisId: e.id });
    expect(await auditZahl(w, r.id, 'tcms.ereignis.folge_hinzugefuegt')).toBe(1);
  });

  it('Folge erledigen: zuständige Person ohne Bearbeitungsrecht darf; Markierung frei; doppelt → KONFLIKT', async () => {
    const e = await neuesEreignis();
    const r = await folgeAn(e.id, 'RISIKO_NEU_BEWERTEN', 'EC-UST-02');
    const h = await folgeAn(e.id, 'HINWEIS');
    await im(A.hb, (ctx) =>
      legeFolgenAn(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        folgen: [
          { folgeId: r.id, zustaendig: { id: w.p.leser, art: 'KANZLEI' } },
          { folgeId: h.id },
        ],
      }),
    );
    // Andere angelegte Folgen desselben Risikos dürfen nicht stören: Testwelt-Risiko frisch markiert.
    const erledige = (a: Akteur, fid: string) => () =>
      im(a, (ctx) => erledigeFolge(ctx, { mandantId: w.mandant, ereignisId: e.id, folgeId: fid }));
    expect(await fehlerVon(erledige(A.leser, h.id)())).toMatchObject({
      code: 'NICHT_BERECHTIGT',
      grund: 'BEARBEITEN',
    });
    expect(
      genauEinerKonflikt(await gleichzeitig(erledige(A.leser, r.id), erledige(A.hb, r.id))),
    ).toBe(true);
    expect(await auditZahl(w, r.id, 'tcms.ereignis.folge_erledigt')).toBe(1);
    const offen = await inTenant(w, (tx) =>
      tx.ereignisFolge.count({
        where: {
          objektId: w.risiko,
          status: 'ANGELEGT',
          art: { in: ['RISIKO_NEU_BEWERTEN', 'RISIKO_AKTIVIEREN'] },
        },
      }),
    );
    const risiko = await inTenant(w, (tx) =>
      tx.risiko.findUniqueOrThrow({ where: { id: w.risiko } }),
    );
    expect(risiko.neuBewerten).toBe(offen > 0);
  });

  it('Folge erledigen: außerplanmäßige Kontrolle erst nach Abschluss', async () => {
    const e = await neuesEreignis();
    const k = await folgeAn(e.id, 'KONTROLLE_AUSSERPLANMAESSIG', 'K-EC-02');
    await im(A.hb, (ctx) =>
      legeFolgenAn(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        folgen: [{ folgeId: k.id, frist: '2026-11-30' }],
      }),
    );
    const erledige = () =>
      im(A.hb, (ctx) =>
        erledigeFolge(ctx, { mandantId: w.mandant, ereignisId: e.id, folgeId: k.id }),
      );
    expect((await fehlerVon(erledige())).code).toBe('KONFLIKT');
    const d = await inTenant(w, (tx) =>
      tx.ereignisFolge.findUniqueOrThrow({ where: { id: k.id } }),
    );
    await inTenant(w, (tx) =>
      tx.durchfuehrung.update({ where: { id: d.objektId! }, data: { status: 'OHNE_BEFUND' } }),
    );
    await expect(erledige()).resolves.toEqual({ id: k.id, status: 'ERLEDIGT' });
  });

  it('Folge verwerfen: begründet, mit Audit; angelegte Feststellung nicht; gleichzeitig → genau einmal', async () => {
    const e = await neuesEreignis();
    const verwerfe = (fid: string) => () =>
      im(A.hb, (ctx) =>
        verwerfeFolge(ctx, {
          mandantId: w.mandant,
          ereignisId: e.id,
          folgeId: fid,
          begruendung: BEGRUENDUNG,
        }),
      );
    for (let runde = 0; runde < 3; runde++) {
      const h = await folgeAn(e.id, 'HINWEIS');
      expect(
        genauEinerKonflikt(await gleichzeitig(verwerfe(h.id), verwerfe(h.id))),
        `Runde ${runde}`,
      ).toBe(true);
      expect(await auditZahl(w, h.id, 'tcms.ereignis.folge_verworfen')).toBe(1);
    }
    const fs = await folgeAn(e.id, 'FESTSTELLUNG_ANLEGEN');
    await im(A.hb, (ctx) =>
      legeFolgenAn(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        folgen: [
          {
            folgeId: fs.id,
            feststellung: {
              titel: 'Feststellung aus Ereignis',
              klasse: 'HINWEIS',
              schwere: 'GERING',
              auswirkung: 'JA',
            },
          },
        ],
      }),
    );
    expect((await fehlerVon(verwerfe(fs.id)())).code).toBe('KONFLIKT');
  });

  // ---------------------------------------------------------------------------
  // Abschließen und Verwerfen des Ereignisses
  // ---------------------------------------------------------------------------

  it('abschließen: erst wenn jede Folge erledigt oder verworfen und mindestens eine erledigt ist', async () => {
    const e = await neuesEreignis('SONST');
    const [hinweis] = e.folgenListe;
    const schliesse = () =>
      im(A.hb, (ctx) => schliesseEreignisAb(ctx, { mandantId: w.mandant, ereignisId: e.id }));
    expect((await fehlerVon(schliesse())).code).toBe('KONFLIKT');
    await im(A.hb, (ctx) =>
      legeFolgenAn(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        folgen: [{ folgeId: hinweis!.id }],
      }),
    );
    await im(A.hb, (ctx) =>
      erledigeFolge(ctx, { mandantId: w.mandant, ereignisId: e.id, folgeId: hinweis!.id }),
    );
    // Nur Hinweise, nichts verworfen: eine Person schließt ab.
    await expect(schliesse()).resolves.toMatchObject({ status: 'ERLEDIGT' });
    expect((await fehlerVon(schliesse())).code).toBe('KONFLIKT');
    expect(await auditZahl(w, e.id, 'tcms.ereignis.abgeschlossen')).toBe(1);
  });

  it('abschließen: verworfene Folgen und nur eine selbst angelegte Hinweis-Folge erledigt → zweite Person (Verwerfen)', async () => {
    // Katalogfolgen von T-02 (Profil, Risiko, Kontrolle …) einzeln verwerfen,
    // einen Hinweis anhängen, anlegen und erledigen – alles eine Person.
    const e = await neuesEreignis();
    for (const f of e.folgenListe) {
      await im(A.hb, (ctx) =>
        verwerfeFolge(ctx, {
          mandantId: w.mandant,
          ereignisId: e.id,
          folgeId: f.id,
          begruendung: BEGRUENDUNG,
        }),
      );
    }
    const schliesse = () =>
      im(A.hb, (ctx) => schliesseEreignisAb(ctx, { mandantId: w.mandant, ereignisId: e.id }));
    const vorher = await fehlerVon(schliesse());
    expect(vorher.message).toMatch(/zweite Person/);
    const h = await im(A.hb, (ctx) =>
      fuegeFolgeHinzu(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        art: 'HINWEIS',
        text: 'gesichtet',
      }),
    );
    await im(A.hb, (ctx) =>
      legeFolgenAn(ctx, { mandantId: w.mandant, ereignisId: e.id, folgen: [{ folgeId: h.id }] }),
    );
    await im(A.hb, (ctx) =>
      erledigeFolge(ctx, { mandantId: w.mandant, ereignisId: e.id, folgeId: h.id }),
    );
    const x = await fehlerVon(schliesse());
    expect(x.code).toBe('KONFLIKT');
    expect(x.message).toMatch(/zweite Person/);
    expect(await auditZahl(w, e.id, 'tcms.ereignis.abgeschlossen')).toBe(0);
    // Der vorgesehene Weg bleibt offen: Verwerfen beantragen, zweite Person bestätigt.
    await im(A.hb, (ctx) =>
      beantrageEreignisVerwerfen(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        begruendung: BEGRUENDUNG,
      }),
    );
    await expect(bestaetige(A.zbt, e.id)).resolves.toMatchObject({ status: 'VERWORFEN' });
  });

  it('abschließen: eine ohne Neubewertung „erledigte“ Risikofolge ersetzt die zweite Person nicht (Befund 8)', async () => {
    // Eigene Welt: Risiko mit Stand, sonst keine Folgen und keine Markierung.
    const v = await baueWelt();
    const hb = akteure(v).hb;
    await inTenant(v, (tx) =>
      tx.risikoStand.create({
        data: {
          risikoId: v.risiko,
          version: 1,
          titel: 'Falscher Steuersatz',
          fehlerquelle: 'Stammdaten',
          folge: 'Nachzahlung',
          normanker: [],
          s: 'M',
          w: 'MOEGLICH',
          r: 2,
          gt: 'FF',
          modell: 'test',
          gueltigAb: new Date('2026-01-01T00:00:00Z'),
        },
      }),
    );
    const ziel = { mandantId: v.mandant };
    /** Ereignis mit verworfenen Katalogfolgen und einer selbst angelegten Risikofolge. */
    const ereignis = async (art: 'RISIKO_NEU_BEWERTEN' | 'RISIKO_AKTIVIEREN') => {
      const e = await im(hb, (ctx) =>
        erfasseEreignis(ctx, {
          ...ziel,
          typ: 'T-02',
          titel: 'Neues Lager in Tschechien',
          beschreibung: 'Seit September Lager bei einem Fulfillment-Dienstleister in Prag.',
          quelle: 'MANUELL',
          datum: '2026-10-01',
        }),
      );
      const d = await im(hb, (ctx) => ladeEreignis(ctx, { ...ziel, ereignisId: e.id }));
      for (const f of d.folgen)
        await im(hb, (ctx) =>
          verwerfeFolge(ctx, {
            ...ziel,
            ereignisId: e.id,
            folgeId: f.id,
            begruendung: BEGRUENDUNG,
          }),
        );
      const r = await im(hb, (ctx) =>
        fuegeFolgeHinzu(ctx, {
          ...ziel,
          ereignisId: e.id,
          art,
          ziel: 'EC-UST-02',
          text: 'Steuersatzrisiko ansehen',
        }),
      );
      await im(hb, (ctx) =>
        legeFolgenAn(ctx, { ...ziel, ereignisId: e.id, folgen: [{ folgeId: r.id }] }),
      );
      return { id: e.id, folge: r.id };
    };
    const erledige = (e: { id: string; folge: string }) =>
      im(hb, (ctx) => erledigeFolge(ctx, { ...ziel, ereignisId: e.id, folgeId: e.folge }));
    const schliesse = (e: { id: string }) =>
      im(hb, (ctx) => schliesseEreignisAb(ctx, { ...ziel, ereignisId: e.id }));
    const detail = (e: { id: string }) =>
      im(hb, (ctx) => ladeEreignis(ctx, { ...ziel, ereignisId: e.id }));
    const neubewertet = async (e: { id: string }) =>
      (await detail(e)).folgen.map((f) => `${f.status}:${f.neubewertet}`).sort();
    const verworfene = ['VERWORFEN:null', 'VERWORFEN:null', 'VERWORFEN:null', 'VERWORFEN:null'];
    const risiko = () =>
      inTenant(v, (tx) => tx.risiko.findUniqueOrThrow({ where: { id: v.risiko } }));

    // Ohne Neubewertung: keine Wirkung, das Protokoll behauptet keine Neubewertung.
    const ohne = await ereignis('RISIKO_NEU_BEWERTEN');
    expect(await neubewertet(ohne)).toEqual(['ANGELEGT:null', ...verworfene]);
    await erledige(ohne);
    expect(await neubewertet(ohne)).toEqual(['ERLEDIGT:false', ...verworfene]);
    expect((await risiko()).neuBewerten).toBe(false);
    expect(await auditZahl(v, v.risiko, 'tcms.risiko.neubewertung_erledigt')).toBe(0);
    expect(await auditZahl(v, v.risiko, 'tcms.risiko.markierung_aufgehoben')).toBe(1);
    expect((await detail(ohne)).rechte.abschliessen).toEqual({
      erlaubt: false,
      verweigerung: null,
    });
    const x = await fehlerVon(schliesse(ohne));
    expect(x.code).toBe('KONFLIKT');
    expect(x.message).toMatch(/zweite Person/);
    expect((await detail(ohne)).verlauf.map((l) => l.text)).toContain(
      'Folge erledigt: Risiko neu bewerten EC-UST-02 (ohne Neubewertung)',
    );
    // Keine Sackgasse: Das Verwerfen mit zweiter Person bleibt möglich.
    await im(hb, (ctx) =>
      beantrageEreignisVerwerfen(ctx, { ...ziel, ereignisId: ohne.id, begruendung: BEGRUENDUNG }),
    );
    const antragId = (await detail(ohne)).verwerfenAntrag!.antragId;
    await expect(
      im(akteure(v).zbt, (ctx) =>
        bestaetigeEreignisVerwerfen(ctx, { ...ziel, ereignisId: ohne.id, antragId }),
      ),
    ).resolves.toMatchObject({ status: 'VERWORFEN' });

    // Mit bestätigter Bewertung nach dem Anlegen: Die Folge verweist auf den neuen Stand.
    const offenerStand = () =>
      inTenant(v, (tx) =>
        tx.risikoStand.findFirstOrThrow({
          where: { risikoId: v.risiko, gueltigBis: null },
          orderBy: { id: 'asc' },
        }),
      );
    const mit = await ereignis('RISIKO_AKTIVIEREN');
    expect((await risiko()).neuBewerten).toBe(true);
    const alt = await offenerStand();
    await im(hb, (ctx) =>
      risikoBewertungBestaetigen(ctx, {
        ...ziel,
        risikoId: v.risiko,
        standId: alt.id,
        begruendung: 'Steuersätze für Tschechien geprüft, die Bewertung bleibt unverändert.',
      }),
    );
    await erledige(mit);
    const neu = await offenerStand();
    expect(neu.id).not.toBe(alt.id);
    expect((await detail(mit)).folgen.find((f) => f.id === mit.folge)?.objektId).toBe(neu.id);
    expect(await neubewertet(mit)).toEqual(['ERLEDIGT:true', ...verworfene]);
    // Es gab nichts mehr aufzuheben: weiterhin nur ein Eintrag.
    expect(await auditZahl(v, v.risiko, 'tcms.risiko.markierung_aufgehoben')).toBe(1);
    await expect(schliesse(mit)).resolves.toMatchObject({ status: 'ERLEDIGT' });
  });

  it('Rechte im Detail (abschließen, Verwerfen beantragen/bestätigen) = Ergebnis der Operation', async () => {
    type Schritt = 'abschliessen' | 'beantragen' | 'bestaetigen';
    const op = async (schritt: Schritt, a: Akteur, ereignisId: string) => {
      const antragId = await antragVon(ereignisId);
      return im(a, (ctx) => {
        const z = { mandantId: w.mandant, ereignisId };
        if (schritt === 'abschliessen') return schliesseEreignisAb(ctx, z);
        if (schritt === 'beantragen')
          return beantrageEreignisVerwerfen(ctx, { ...z, begruendung: BEGRUENDUNG });
        return bestaetigeEreignisVerwerfen(ctx, { ...z, antragId });
      });
    };
    /** Liest das Kennzeichen, führt den Schritt aus und vergleicht: erlaubt ⇔ Erfolg, sonst 403 mit Grund bzw. 409. */
    const vergleiche = async (schritt: Schritt, a: Akteur, ereignisId: string) => {
      const d = await im(a, (ctx) => ladeEreignis(ctx, { mandantId: w.mandant, ereignisId }));
      expect(EreignisDetailSchema.parse(d)).toEqual(d);
      const recht =
        schritt === 'abschliessen'
          ? d.rechte.abschliessen
          : schritt === 'beantragen'
            ? d.rechte.verwerfen.beantragen
            : d.rechte.verwerfen.bestaetigen;
      if (recht.erlaubt) {
        await expect(op(schritt, a, ereignisId)).resolves.toBeTruthy();
      } else {
        const f = await fehlerVon(op(schritt, a, ereignisId));
        if (recht.verweigerung) {
          expect(f, schritt).toMatchObject({ code: 'NICHT_BERECHTIGT', grund: recht.verweigerung });
        } else expect(f.code, schritt).toBe('KONFLIKT');
      }
      return recht;
    };

    // Neues Ereignis (offene Vorschläge): abschließen nur Zustand, Leser ohne Recht.
    const e = await neuesEreignis();
    expect(await vergleiche('abschliessen', A.leser, e.id)).toEqual({
      erlaubt: false,
      verweigerung: 'BEARBEITEN',
    });
    expect(await vergleiche('abschliessen', A.hb, e.id)).toEqual({
      erlaubt: false,
      verweigerung: null,
    });
    expect(await vergleiche('bestaetigen', A.hb, e.id)).toEqual({
      erlaubt: false,
      verweigerung: null,
    });
    expect(await vergleiche('beantragen', A.leser, e.id)).toEqual({
      erlaubt: false,
      verweigerung: 'BEARBEITEN',
    });
    expect(await vergleiche('beantragen', A.hb, e.id)).toEqual({
      erlaubt: true,
      verweigerung: null,
    });
    // Antrag liegt vor: Antragsteller → VIER_AUGEN, zweite Person darf, erneut beantragen → Zustand.
    expect(await vergleiche('beantragen', A.zbt, e.id)).toEqual({
      erlaubt: false,
      verweigerung: null,
    });
    expect(await vergleiche('bestaetigen', A.hb, e.id)).toEqual({
      erlaubt: false,
      verweigerung: 'VIER_AUGEN',
    });
    expect(await vergleiche('bestaetigen', A.leser, e.id)).toEqual({
      erlaubt: false,
      verweigerung: 'BEARBEITEN',
    });
    expect(await vergleiche('bestaetigen', A.zbt, e.id)).toEqual({
      erlaubt: true,
      verweigerung: null,
    });
    // Verworfen: nichts mehr möglich, Recht vor Zustand.
    for (const s of ['abschliessen', 'beantragen', 'bestaetigen'] as const) {
      expect(await vergleiche(s, A.zbt, e.id), s).toEqual({ erlaubt: false, verweigerung: null });
      expect(await vergleiche(s, A.leser, e.id), s).toEqual({
        erlaubt: false,
        verweigerung: 'BEARBEITEN',
      });
    }

    // Abschließen erlaubt, sobald eine Folge mit Wirkung erledigt und der Rest verworfen ist.
    const z = await neuesEreignis('SONST');
    const k = await folgeAn(z.id, 'KONTROLLE_AUSSERPLANMAESSIG', 'K-EC-02');
    for (const f of z.folgenListe) {
      await im(A.hb, (ctx) =>
        verwerfeFolge(ctx, {
          mandantId: w.mandant,
          ereignisId: z.id,
          folgeId: f.id,
          begruendung: BEGRUENDUNG,
        }),
      );
    }
    await im(A.hb, (ctx) =>
      legeFolgenAn(ctx, {
        mandantId: w.mandant,
        ereignisId: z.id,
        folgen: [{ folgeId: k.id, frist: '2026-11-30' }],
      }),
    );
    const angelegt = await inTenant(w, (tx) =>
      tx.ereignisFolge.findUniqueOrThrow({ where: { id: k.id } }),
    );
    await inTenant(w, (tx) =>
      tx.durchfuehrung.update({
        where: { id: angelegt.objektId! },
        data: { status: 'OHNE_BEFUND' },
      }),
    );
    await im(A.hb, (ctx) =>
      erledigeFolge(ctx, { mandantId: w.mandant, ereignisId: z.id, folgeId: k.id }),
    );
    expect(await vergleiche('abschliessen', A.hb, z.id)).toEqual({
      erlaubt: true,
      verweigerung: null,
    });

    // Historischer Stand: schreibgeschützt (weder erlaubt noch ein 403-Grund).
    const alt = await im(A.hb, (ctx) =>
      ladeEreignis(ctx, { mandantId: w.mandant, ereignisId: z.id, stand: '2026-10-10' }),
    );
    expect(alt.historisch).toBe(true);
    const nie = { erlaubt: false, verweigerung: null };
    expect(alt.rechte).toEqual({
      abschliessen: nie,
      verwerfen: { beantragen: nie, bestaetigen: nie },
    });
  });

  it('Verwerfen: Antragsteller (aus der Zeile) bestätigt nicht; zweite Person bestätigt, offene Vorschläge mit verworfen', async () => {
    const e = await neuesEreignis();
    await im(A.hb, (ctx) =>
      beantrageEreignisVerwerfen(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        begruendung: BEGRUENDUNG,
      }),
    );
    expect(
      (
        await fehlerVon(
          im(A.hb, (ctx) =>
            beantrageEreignisVerwerfen(ctx, {
              mandantId: w.mandant,
              ereignisId: e.id,
              begruendung: BEGRUENDUNG,
            }),
          ),
        )
      ).code,
    ).toBe('KONFLIKT');
    const gross = { ...A.hb, id: A.hb.id.toUpperCase() } as Akteur;
    for (const a of [A.hb, gross]) {
      const x = await fehlerVon(bestaetige(a, e.id));
      expect(x).toMatchObject({
        code: 'NICHT_BERECHTIGT',
        grund: 'VIER_AUGEN',
        message: 'Die Bestätigung muss durch eine zweite Person erfolgen.',
      });
    }
    await expect(bestaetige(A.zbt, e.id)).resolves.toMatchObject({
      status: 'VERWORFEN',
    });
    const folgen = await inTenant(w, (tx) =>
      tx.ereignisFolge.findMany({ where: { ereignisId: e.id } }),
    );
    expect(folgen.every((f) => f.status === 'VERWORFEN')).toBe(true);
    const audit = await inTenant(w, (tx) =>
      tx.auditEvent.findFirstOrThrow({
        where: { objektId: e.id, aktion: 'tcms.ereignis.verwerfen_bestaetigt' },
      }),
    );
    expect(audit).toMatchObject({
      actorId: w.p.zbt,
      detail: expect.objectContaining({ beantragtVon: w.p.hb, begruendung: BEGRUENDUNG }),
    });
  });

  it('Verwerfen: Antrag, Ablehnung und Bestätigung nennen im Audit die Kennung ihres Antrags', async () => {
    const e = await neuesEreignis();
    const beantrage = () =>
      im(A.hb, (ctx) =>
        beantrageEreignisVerwerfen(ctx, {
          mandantId: w.mandant,
          ereignisId: e.id,
          begruendung: BEGRUENDUNG,
        }),
      );
    await beantrage();
    const erster = await antragVon(e.id);
    await im(A.zbt, (ctx) =>
      lehneEreignisVerwerfenAb(ctx, { mandantId: w.mandant, ereignisId: e.id }),
    );
    await beantrage();
    const zweiter = await antragVon(e.id);
    await bestaetige(A.zbt, e.id);
    expect(zweiter).not.toBe(erster);
    expect(await antraegeImAudit(w, e.id)).toEqual([
      ['tcms.ereignis.verwerfen_beantragt', erster],
      ['tcms.ereignis.verwerfen_abgelehnt', erster],
      ['tcms.ereignis.verwerfen_beantragt', zweiter],
      ['tcms.ereignis.verwerfen_bestaetigt', zweiter],
    ]);
  });

  it('Verwerfen: Bestätigung nur für den gesehenen Antrag (zurückgezogen und neu gestellt → KONFLIKT)', async () => {
    const e = await neuesEreignis();
    const beantrage = (begruendung: string) =>
      im(A.hb, (ctx) =>
        beantrageEreignisVerwerfen(ctx, { mandantId: w.mandant, ereignisId: e.id, begruendung }),
      );
    await beantrage(BEGRUENDUNG);
    const gesehen = await im(A.zbt, (ctx) =>
      ladeEreignis(ctx, { mandantId: w.mandant, ereignisId: e.id }),
    );
    const antragId = gesehen.verwerfenAntrag!.antragId;
    expect(antragId).toBe(await antragVon(e.id));
    // Dieselbe Person zieht zurück und stellt einen Antrag mit anderer Begründung.
    await im(A.hb, (ctx) =>
      lehneEreignisVerwerfenAb(ctx, { mandantId: w.mandant, ereignisId: e.id }),
    );
    const anders = 'Doppelt erfasst, das Ereignis steht bereits als 2026-T-0001 im Eingang.';
    await beantrage(anders);
    const x = await fehlerVon(
      im(A.zbt, (ctx) =>
        bestaetigeEreignisVerwerfen(ctx, { mandantId: w.mandant, ereignisId: e.id, antragId }),
      ),
    );
    expect(x.code).toBe('KONFLIKT');
    expect(
      (await inTenant(w, (tx) => tx.ereignis.findUniqueOrThrow({ where: { id: e.id } }))).status,
    ).not.toBe('VERWORFEN');
    // Mit dem neuen Antrag bestätigt; das Audit nennt die bestätigte Begründung.
    await expect(bestaetige(A.zbt, e.id)).resolves.toMatchObject({ status: 'VERWORFEN' });
    const audit = await inTenant(w, (tx) =>
      tx.auditEvent.findFirstOrThrow({
        where: { objektId: e.id, aktion: 'tcms.ereignis.verwerfen_bestaetigt' },
      }),
    );
    expect(audit.detail).toMatchObject({ begruendung: anders });
  });

  it('Verwerfen: ein offener Antrag friert die Folgen ein; die Bestätigung prüft angelegte Folgen erneut', async () => {
    const e = await neuesEreignis();
    const k = await folgeAn(e.id, 'KONTROLLE_AUSSERPLANMAESSIG', 'K-EC-02');
    await im(A.hb, (ctx) =>
      beantrageEreignisVerwerfen(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        begruendung: BEGRUENDUNG,
      }),
    );
    const anlegen = await fehlerVon(
      im(A.zbt, (ctx) =>
        legeFolgenAn(ctx, {
          mandantId: w.mandant,
          ereignisId: e.id,
          folgen: [{ folgeId: k.id, frist: '2026-11-30' }],
        }),
      ),
    );
    expect(anlegen.code).toBe('KONFLIKT');
    const hinzu = await fehlerVon(
      im(A.zbt, (ctx) =>
        fuegeFolgeHinzu(ctx, {
          mandantId: w.mandant,
          ereignisId: e.id,
          art: 'HINWEIS',
          text: 'Prüfen lassen',
        }),
      ),
    );
    expect(hinzu.code).toBe('KONFLIKT');
    expect(await auditZahl(w, k.id, 'tcms.ereignis.folge_angelegt')).toBe(0);
    // Eine Folge mit Wirkung, die (etwa aus Altbestand) neben dem Antrag angelegt
    // ist, schließt die Bestätigung aus – geprüft unter der Sperre, nicht nur beim Antrag.
    await inTenant(w, (tx) =>
      tx.ereignisFolge.update({
        where: { id: k.id },
        data: { status: 'ANGELEGT', objektId: w.durchfuehrung },
      }),
    );
    const best = await fehlerVon(bestaetige(A.zbt, e.id));
    expect(best.code).toBe('KONFLIKT');
    expect(best.message).toMatch(/Folgen angelegt/);
    const d = await im(A.zbt, (ctx) =>
      ladeEreignis(ctx, { mandantId: w.mandant, ereignisId: e.id }),
    );
    expect(d.rechte.verwerfen.bestaetigen).toEqual({ erlaubt: false, verweigerung: null });
  });

  it('Verwerfen: Antragsteller steht in der Zeile; ein späterer Audit-Eintrag eines Dritten ändert nichts', async () => {
    const e = await neuesEreignis();
    await im(A.hb, (ctx) =>
      beantrageEreignisVerwerfen(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        begruendung: BEGRUENDUNG,
      }),
    );
    expect(
      await inTenant(w, (tx) => tx.ereignis.findUniqueOrThrow({ where: { id: e.id } })),
    ).toMatchObject({ verwerfenBeantragtVon: w.p.hb });
    // Ein Audit-Eintrag „verwerfen_beantragt" einer anderen Person (z. B. Altbestand
    // oder Fehler) macht die antragstellende Person nicht zur zweiten Person.
    await inTenant(w, (tx) =>
      schreibeAudit(tx, {
        actorId: w.p.zbt,
        actorName: 'Dritte Person',
        aktion: 'tcms.ereignis.verwerfen_beantragt',
        objektTyp: 'Ereignis',
        objektId: e.id,
        programmId: w.programm,
        detail: {},
      }),
    );
    const x = await fehlerVon(bestaetige(A.hb, e.id));
    expect([x.code, x.grund]).toEqual(['NICHT_BERECHTIGT', 'VIER_AUGEN']);
    // Zurückziehen leert den Antrag samt Antragsteller.
    await im(A.hb, (ctx) =>
      lehneEreignisVerwerfenAb(ctx, { mandantId: w.mandant, ereignisId: e.id }),
    );
    expect(
      await inTenant(w, (tx) => tx.ereignis.findUniqueOrThrow({ where: { id: e.id } })),
    ).toMatchObject({ verwerfenBegruendung: null, verwerfenBeantragtVon: null });
  });

  it('TS-05 Verwerfen: zwei zweite Personen gleichzeitig → genau eine Bestätigung', async () => {
    const e = await neuesEreignis();
    await im(A.hb, (ctx) =>
      beantrageEreignisVerwerfen(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        begruendung: BEGRUENDUNG,
      }),
    );
    const antragId = await antragVon(e.id);
    const best = (a: Akteur) => () =>
      im(a, (ctx) =>
        bestaetigeEreignisVerwerfen(ctx, { mandantId: w.mandant, ereignisId: e.id, antragId }),
      );
    expect(genauEinerKonflikt(await gleichzeitig(best(A.zbt), best(A.admin)))).toBe(true);
    expect(await auditZahl(w, e.id, 'tcms.ereignis.verwerfen_bestaetigt')).toBe(1);
  });

  it('Verwerfen: nach Zurückziehen und neuem Antrag einer anderen Person zählt der neue Antragsteller', async () => {
    const e = await neuesEreignis();
    const beantrage = (a: Akteur) =>
      im(a, (ctx) =>
        beantrageEreignisVerwerfen(ctx, {
          mandantId: w.mandant,
          ereignisId: e.id,
          begruendung: BEGRUENDUNG,
        }),
      );
    await beantrage(A.hb);
    await expect(
      im(A.hb, (ctx) => lehneEreignisVerwerfenAb(ctx, { mandantId: w.mandant, ereignisId: e.id })),
    ).resolves.toEqual({
      id: e.id,
      zurueckgezogen: true,
    });
    await beantrage(A.zbt);
    // Jetzt ist hb die zweite Person, zbt nicht mehr.
    expect((await fehlerVon(bestaetige(A.zbt, e.id))).code).toBe('NICHT_BERECHTIGT');
    await expect(bestaetige(A.hb, e.id)).resolves.toMatchObject({
      status: 'VERWORFEN',
    });
  });

  it('Verwerfen beantragen: nicht mit angelegten Folgen mit Wirkung; Folgen ohne Wirkung werden mit verworfen', async () => {
    const e = await neuesEreignis();
    const beantrage = () =>
      im(A.hb, (ctx) =>
        beantrageEreignisVerwerfen(ctx, {
          mandantId: w.mandant,
          ereignisId: e.id,
          begruendung: BEGRUENDUNG,
        }),
      );
    const k = await folgeAn(e.id, 'KONTROLLE_AUSSERPLANMAESSIG', 'K-EC-02');
    await im(A.hb, (ctx) =>
      legeFolgenAn(ctx, {
        mandantId: w.mandant,
        ereignisId: e.id,
        folgen: [{ folgeId: k.id, frist: '2026-11-30' }],
      }),
    );
    expect((await fehlerVon(beantrage())).code).toBe('KONFLIKT');

    // Nur ein angelegter Hinweis (ohne Objekt): Verwerfen bleibt möglich und schließt ihn ein.
    const z = await neuesEreignis('SONST');
    const [hinweis] = z.folgenListe;
    await im(A.hb, (ctx) =>
      legeFolgenAn(ctx, {
        mandantId: w.mandant,
        ereignisId: z.id,
        folgen: [{ folgeId: hinweis!.id }],
      }),
    );
    await im(A.hb, (ctx) =>
      beantrageEreignisVerwerfen(ctx, {
        mandantId: w.mandant,
        ereignisId: z.id,
        begruendung: BEGRUENDUNG,
      }),
    );
    await expect(bestaetige(A.zbt, z.id)).resolves.toMatchObject({ status: 'VERWORFEN' });
    const folgen = await inTenant(w, (tx) =>
      tx.ereignisFolge.findMany({ where: { ereignisId: z.id }, orderBy: { id: 'asc' } }),
    );
    expect(folgen.map((f) => f.status)).toEqual(folgen.map(() => 'VERWORFEN'));
  });

  // ---------------------------------------------------------------------------
  // Ereignis erfassen
  // ---------------------------------------------------------------------------

  it('Ereignis erfassen: Katalogtyp mit Vorschlägen, Nummer je Tenant, Audit; Rechte', async () => {
    const erfasse = (a: Akteur, typ = 'T-05') =>
      im(a, (ctx) =>
        erfasseEreignis(ctx, {
          mandantId: w.mandant,
          typ,
          quelle: 'MANUELL',
          titel: 'USt-Sonderprüfung angekündigt',
          beschreibung: 'Prüfungsanordnung für Q2 2026 liegt vor.',
          datum: '2026-10-10',
        }),
      );
    const [a, b] = await Promise.all([erfasse(A.hb), erfasse(A.zbt)]);
    expect(a.nummer).not.toBe(b.nummer);
    expect(a.folgen).toBeGreaterThan(0);
    expect(await auditZahl(w, a.id, 'tcms.ereignis.erfasst')).toBe(1);
    expect((await fehlerVon(erfasse(A.hb, 'T-99'))).code).toBe('UNGUELTIG');
    expect((await fehlerVon(erfasse(A.hb, 'SONST'))).code).toBe('UNGUELTIG');
    for (const a of [A.leser]) {
      expect(await fehlerVon(erfasse(a))).toMatchObject({
        code: 'NICHT_BERECHTIGT',
        grund: 'BEARBEITEN',
      });
    }
    for (const a of [A.gv, A.ohneBezug, A.fremdBezug, A.leerTenant])
      expect((await fehlerVon(erfasse(a))).code).toBe('NICHT_GEFUNDEN');
  });

  it('Ereignisnummer: Jahr nach Berliner Kalendertag (31.12. 23:30 UTC ist schon der 01.01.)', async () => {
    const jetzt = new Date('2026-12-31T23:30:00Z');
    const uhr = { jetzt: () => jetzt, heute: () => kalendertag(jetzt) };
    expect(uhr.heute()).toBe('2027-01-01');
    const r = await imDienst(A.hb, { ...PORTS, uhr }, (ctx) =>
      erfasseEreignis(ctx, {
        mandantId: w.mandant,
        typ: 'T-05',
        quelle: 'MANUELL',
        titel: 'USt-Sonderprüfung angekündigt',
        beschreibung: 'Prüfungsanordnung für Q4 2026 liegt vor.',
        datum: '2026-12-31',
      }),
    );
    expect(r.nummer.startsWith('2027-T-')).toBe(true);
  });

  // ---------------------------------------------------------------------------
  // Portal-Meldung (P3)
  // ---------------------------------------------------------------------------

  const anlage = (): AnlageVerweis => {
    const sha256 = randomBytes(32).toString('hex');
    return {
      dokumentId: `${sha256.slice(0, 2)}/${sha256}`,
      dateiname: 'Mietvertrag Lager.pdf',
      mime: 'application/pdf',
      groesse: 2048,
      sha256,
    };
  };
  const meldung = (x: Record<string, unknown> = {}) => ({
    mandantId: w.mandant,
    typ: 'T-02',
    titel: 'Neues Lager in Polen',
    beschreibung: 'Ab November lagern wir Ware in Posen.',
    datum: '2026-10-12',
    anlagen: [anlage()],
    zusageAenderungen: true,
    benachrichtigen: { id: w.p.hb, name: 'Leon Mustermann' },
    ...x,
  });

  it('Portal: GV und TCB melden; Anlagen als Verweis im Audit, Nachricht an die genannte Kanzleiperson', async () => {
    for (const a of [A.gv, A.tcb]) {
      const eingabe = meldung();
      const r = await im(a, (ctx) => meldeEreignis(ctx, eingabe as never));
      const e = await inTenant(w, (tx) =>
        tx.ereignis.findUniqueOrThrow({ where: { id: r.id }, include: { folgen: true } }),
      );
      expect(e).toMatchObject({
        quelle: 'PORTAL',
        gemeldetVon: a.id,
        status: 'NEU',
        programmId: w.programm,
      });
      expect(e.folgen.length).toBeGreaterThan(0);
      const audit = await inTenant(w, (tx) =>
        tx.auditEvent.findFirstOrThrow({
          where: { objektId: r.id, aktion: 'tcms.ereignis.gemeldet' },
        }),
      );
      expect(audit.detail).toMatchObject({
        quelle: 'PORTAL',
        anlagen: eingabe.anlagen,
        benachrichtigt: w.p.hb,
      });
      const n = await inTenant(w, (tx) =>
        tx.nachricht.findFirstOrThrow({ where: { betreff: { contains: r.nummer } } }),
      );
      // TS-06: adressiert über die ID, nie über den mitgelieferten Namen.
      expect(n).toMatchObject({
        empfaengerId: w.p.hb,
        zweck: 'EREIGNIS_GEMELDET',
        mandantId: w.mandant,
        empfaengerArt: 'KANZLEI',
        code: null,
        daten: {
          ereignisId: r.id,
          nummer: r.nummer,
          titel: eingabe.titel,
          typ: expect.any(String),
          gemeldetVonId: a.id,
        },
      });
      expect(JSON.stringify(n)).not.toContain('Leon Mustermann');
    }
    // Ohne genannte Person entsteht keine Nachricht (das Ereignis steht im Eingang).
    const ohne = await im(A.gv, (ctx) =>
      meldeEreignis(ctx, meldung({ benachrichtigen: null }) as never),
    );
    expect(
      await inTenant(w, (tx) =>
        tx.nachricht.count({ where: { betreff: { contains: ohne.nummer } } }),
      ),
    ).toBe(0);
  });

  it('Portal: Mitarbeitende und Kanzlei → NICHT_BERECHTIGT; ohne Rolle, fremder Mandant, fremder Tenant → NICHT_GEFUNDEN', async () => {
    for (const [a, grund] of [
      [A.ma, 'PORTAL_ROLLE'],
      [A.zbt, 'PARTEI'],
    ] as const) {
      const x = await fehlerVon(im(a, (ctx) => meldeEreignis(ctx, meldung() as never)));
      expect([x.code, x.grund]).toEqual(['NICHT_BERECHTIGT', grund]);
    }
    for (const a of [A.ohneRolle, A.gvFremd, A.ohneBezug, A.leerTenant]) {
      const x = await fehlerVon(im(a, (ctx) => meldeEreignis(ctx, meldung() as never)));
      expect(x.code, a.id).toBe('NICHT_GEFUNDEN');
    }
    // GV eines anderen Mandanten meldet für seinen eigenen Mandanten, nicht für diesen.
    const x = await fehlerVon(
      im(A.gv, (ctx) => meldeEreignis(ctx, meldung({ mandantId: w.fremd }) as never)),
    );
    expect(x.code).toBe('NICHT_GEFUNDEN');
  });

  it('Portal: ungültige Eingaben (Typ, Datum, Anlagen) → UNGUELTIG', async () => {
    const a = anlage();
    for (const x of [
      { typ: 'T-04' }, // nicht im Portal meldbar
      { datum: '2020-01-01' },
      { anlagen: [{ ...a, mime: 'text/html' }] },
      { anlagen: [{ ...a, groesse: 11 * 1024 * 1024 }] },
      { anlagen: [{ ...a, dokumentId: '../../etc/passwd' }] },
      { anlagen: [{ ...a, dateiname: 'rechnung\u202epdf.exe' }] },
      { anlagen: [a, a] },
      { anlagen: Array.from({ length: 6 }, anlage) },
      { anlagen: [{ ...a, inhalt: 'AAAA' }] },
      { titel: 'kurz' },
    ]) {
      const f = await fehlerVon(im(A.gv, (ctx) => meldeEreignis(ctx, meldung(x) as never)));
      expect(f.code, JSON.stringify(x).slice(0, 80)).toBe('UNGUELTIG');
    }
  });

  // ADR 0001 §5 (RT4-T-04): Aufrufen dürfen alle aktiven Rollen des eigenen
  // Mandanten; Meldungen anderer sehen nur GV und TCB (Portal-Lesen), wie in der
  // Portal-Übersicht. Früher sah hier jede Rolle alle Meldungen – auch
  // Mitarbeitende die vertraulichen Meldungen der Geschäftsführung.
  it('Portal-Meldungen lesen: GV/TCB alle, andere Rollen nur eigene, ohne Rolle NICHT_GEFUNDEN', async () => {
    const r = await im(A.gv, (ctx) => meldeEreignis(ctx, meldung() as never));
    for (const [a, sieht] of [
      [A.tcb, true],
      [A.gv, true],
      [A.ma, false],
    ] as const) {
      const l = await im(a, (ctx) => ladePortalMeldungen(ctx, { mandantId: w.mandant }));
      expect(PortalMeldungenSchema.parse(l)).toEqual(l);
      expect(l.meldungen.some((m) => m.id === r.id)).toBe(sieht);
    }
    // Kanzleipersonen auch mit Bezug: Portal-Endpunkt nur für Mandantenkontakte
    // (zweite Schicht neben `NUR_MANDANT`, Befund 137).
    for (const a of [A.leser, A.zbt, A.ohneRolle, A.gvFremd, A.ohneBezug, A.leerTenant]) {
      expect(
        (await fehlerVon(im(a, (ctx) => ladePortalMeldungen(ctx, { mandantId: w.mandant })))).code,
      ).toBe('NICHT_GEFUNDEN');
    }
  });

  it('Portal-Meldungen lesen: Mitarbeitende sehen ihre eigene Meldung (etwa aus früherer Rolle), keine fremde', async () => {
    // Meldung der Mitarbeiterin aus einer früheren Rolle (direkt angelegt, Quelle PORTAL).
    const eigene = await inTenant(w, (tx) =>
      legeEreignisAn(tx, {
        programmId: w.programm,
        typ: 'T-02',
        titel: 'Eigene Meldung der Mitarbeiterin',
        beschreibung: 'Gemeldet, als sie noch Tax-Compliance-Beauftragte war.',
        quelle: 'PORTAL',
        gemeldetVon: w.p.ma,
        ereignisDatum: new Date('2026-09-01T00:00:00Z'),
        zeitpunkt: new Date('2026-10-02T09:00:00Z'),
      }),
    );
    const fremd = await im(A.gv, (ctx) => meldeEreignis(ctx, meldung() as never));
    const l = await im(A.ma, (ctx) => ladePortalMeldungen(ctx, { mandantId: w.mandant }));
    expect(l.meldungen.map((m) => m.id)).toContain(eigene.id);
    expect(l.meldungen.map((m) => m.id)).not.toContain(fremd.id);
    expect(l.meldungen.every((m) => m.gemeldetVon === w.p.ma)).toBe(true);
    // Die Portal-Übersicht wendet dieselbe Regel an (siehtPortalMeldung).
    const u = await im(A.ma, (ctx) => ladePortalUebersicht(ctx, { mandantId: w.mandant }));
    expect(u.meldungen.map((m) => m.id)).toContain(eigene.id);
    expect(u.meldungen.map((m) => m.id)).not.toContain(fremd.id);
  });

  it('Portal-Meldungen lesen: Melderecht = Ergebnis von „Ereignis melden"; Programm vorhanden', async () => {
    const gesehen = new Set<boolean>();
    for (const [wer, a] of Object.entries({ gv: A.gv, tcb: A.tcb, ma: A.ma })) {
      const l = await im(a, (ctx) => ladePortalMeldungen(ctx, { mandantId: w.mandant }));
      expect(l.programmVorhanden, wer).toBe(true);
      let tatsaechlich = true;
      try {
        await im(a, (ctx) => meldeEreignis(ctx, meldung() as never));
      } catch (e) {
        expect((await fehlerVon(Promise.reject(e))).code, wer).toBe('NICHT_BERECHTIGT');
        tatsaechlich = false;
      }
      expect(l.melden, wer).toBe(tatsaechlich);
      gesehen.add(tatsaechlich);
    }
    expect(gesehen).toEqual(new Set([true, false]));
  });

  // ---------------------------------------------------------------------------
  // Lesen und Anlagen (TS-09)
  // ---------------------------------------------------------------------------

  it('Liste und Detail: vertragskonform, ohne Dokument-ID; Anlage nur über ladeEreignisAnlage', async () => {
    const eingabe = meldung();
    const r = await im(A.gv, (ctx) => meldeEreignis(ctx, eingabe as never));
    const liste = await im(A.leser, (ctx) => ladeEreignisse(ctx, { mandantId: w.mandant }));
    expect(EreignisListeSchema.parse(liste)).toEqual(liste);
    expect(liste.ereignisse.some((e) => e.id === r.id)).toBe(true);
    const detail = await im(A.leser, (ctx) =>
      ladeEreignis(ctx, { mandantId: w.mandant, ereignisId: r.id }),
    );
    expect(EreignisDetailSchema.parse(detail)).toEqual(detail);
    expect(detail.anlagen).toEqual([
      {
        dateiname: 'Mietvertrag Lager.pdf',
        mime: 'application/pdf',
        groesse: 2048,
        sha256: eingabe.anlagen[0]!.sha256,
      },
    ]);
    expect(JSON.stringify(detail)).not.toContain(eingabe.anlagen[0]!.dokumentId);
    const v = await im(A.leser, (ctx) =>
      ladeEreignisAnlage(ctx, {
        mandantId: w.mandant,
        ereignisId: r.id,
        sha256: eingabe.anlagen[0]!.sha256,
      }),
    );
    expect(v).toEqual(eingabe.anlagen[0]);
    // Anlage zur Meldung eines anderen Mandanten (gleicher Tenant) unter dem eigenen Mandanten.
    const fremdeMeldung = meldung({ mandantId: w.fremd });
    const rf = await im(A.gvFremd, (ctx) => meldeEreignis(ctx, fremdeMeldung as never));
    const fremdSha = fremdeMeldung.anlagen[0]!.sha256;
    expect(
      (
        await fehlerVon(
          im(A.leser, (ctx) =>
            ladeEreignisAnlage(ctx, { mandantId: w.mandant, ereignisId: rf.id, sha256: fremdSha }),
          ),
        )
      ).code,
    ).toBe('NICHT_GEFUNDEN');
    // Unbekannter Hash, Ereignis eines anderen Mandanten, Mandantenkontakt → NICHT_GEFUNDEN.
    const fremd = await neuesEreignis('T-02', w.programmFremd);
    for (const [a, eid, sha] of [
      [A.leser, r.id, 'b'.repeat(64)],
      [A.leser, fremd.id, eingabe.anlagen[0]!.sha256],
      [A.gv, r.id, eingabe.anlagen[0]!.sha256],
    ] as const) {
      expect(
        (
          await fehlerVon(
            im(a, (ctx) =>
              ladeEreignisAnlage(ctx, { mandantId: w.mandant, ereignisId: eid, sha256: sha }),
            ),
          )
        ).code,
      ).toBe('NICHT_GEFUNDEN');
    }
    expect(
      (
        await fehlerVon(
          im(A.leser, (ctx) =>
            ladeEreignisAnlage(ctx, { mandantId: w.mandant, ereignisId: r.id, sha256: 'ZZ' }),
          ),
        )
      ).code,
    ).toBe('UNGUELTIG');
  });

  it('Liste: fremde Tenants, ohne Bezug, Mandantenkontakte → NICHT_GEFUNDEN; Stichtag', async () => {
    for (const a of [A.fremdTenant, A.leerTenant, A.ohneBezug, A.fremdBezug, A.gv]) {
      expect(
        (await fehlerVon(im(a, (ctx) => ladeEreignisse(ctx, { mandantId: w.mandant })))).code,
      ).toBe('NICHT_GEFUNDEN');
    }
    const e = await neuesEreignis();
    const alt = await im(A.leser, (ctx) =>
      ladeEreignisse(ctx, { mandantId: w.mandant, stand: '2026-09-15' }),
    );
    expect(alt.historisch).toBe(true);
    expect(alt.ereignisse.some((x) => x.id === e.id)).toBe(false);
  });
});
