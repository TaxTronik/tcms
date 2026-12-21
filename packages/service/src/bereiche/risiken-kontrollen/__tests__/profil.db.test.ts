// =============================================================================
// Geschäftsprofil gegen PostgreSQL (DB_TESTS=1, DATABASE_URL = tcms_app):
// Profiländerung als neuer Stand (TS-05: kein Gabeln, veralteter Stand →
// KONFLIKT), Trigger (Neubewertung, Ereignisse), Aufnahme eines
// vorgeschlagenen Risikos (nur deterministische Vorschläge, Personen der
// Kanzleiseite sind keine Mandantenkontakte), Rechte negativ.
// =============================================================================

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { erzeugeClient, mitTenant, type Prisma, type PrismaClient } from '@tcms/db';
import { kontrollenFuerRisiko, schlageRisikenVor } from '@tcms/domain';
import type { DienstKontext } from '../../../kontext';
import {
  erfasseEreignis,
  fuegeFolgeHinzu,
  legeFolgenAn,
  verwerfeFolge,
} from '../../feststellungen-ereignisse/ereignisse';
import { ladeKontrolle, ladeProfil, ladeRisiko } from '../lesen';
import { profilAendern, vorgeschlagenesRisikoAufnehmen } from '../profil';
import { risikoBewertungBestaetigen } from '../risiken';
import {
  akteureVon,
  BEGRUENDUNG,
  fehlerVon,
  gleichzeitig,
  HEUTE,
  kanzlei,
  kontakt,
  legeProgrammAn,
  rufe,
  type Programm,
} from './fixture';

const AKTIV = process.env['DB_TESTS'] === '1';

describe.skipIf(!AKTIV)('Geschäftsprofil: Fachoperationen', () => {
  const tenant = randomUUID();
  const tenantFremd = randomUUID();
  let a: Programm;
  let b: Programm;
  let c: Programm;
  let zweite: PrismaClient;
  let akt: ReturnType<typeof akteureVon>;

  beforeAll(async () => {
    zweite = erzeugeClient(process.env['DATABASE_URL']);
    a = await legeProgrammAn(tenant);
    b = await legeProgrammAn(tenant);
    c = await legeProgrammAn(tenantFremd);
    akt = akteureVon(a);
  }, 120_000);

  afterAll(async () => {
    await zweite?.$disconnect();
  });

  const lies = <T>(fn: Parameters<typeof mitTenant<T>>[1]) => mitTenant(tenant, fn);
  const offenerStand = (x: Programm) =>
    mitTenant(x.tenantId, (tx) =>
      tx.profilStand.findFirstOrThrow({ where: { programmId: x.programmId, gueltigBis: null } }),
    );
  const verantwortliche = (x: Programm) => ({
    berufstraeger: { id: x.personen.bt, name: 'StB Test' },
    hauptbearbeitung: { id: x.personen.hb, name: 'Bearbeitung' },
    vertretung: { id: x.personen.vertretung, name: 'Vertretung' },
  });

  async function rechteNegativ(
    lauf: (ctx: DienstKontext, mandantId: string) => Promise<unknown>,
  ): Promise<void> {
    expect(await fehlerVon(rufe(akt.leser, (ctx) => lauf(ctx, a.mandantId)))).toMatchObject({
      code: 'NICHT_BERECHTIGT',
      grund: 'BEARBEITEN',
    });
    for (const akteur of [
      kanzlei(tenant, a.personen.bt, b.mandantId, { admin: true, bt: true, zustaendig: true }),
      kontakt(tenant, a.personen.gv, a.mandantId),
      kanzlei(tenantFremd, c.personen.bt, a.mandantId, { admin: true, bt: true, zustaendig: true }),
    ]) {
      const f = await fehlerVon(rufe(akteur, (ctx) => lauf(ctx, a.mandantId)));
      expect(f.code).toBe('NICHT_GEFUNDEN');
    }
  }

  describe('Profil ändern', () => {
    it('neuer Stand, Trigger, Ereignisse; veralteter Stand → KONFLIKT', async () => {
      const st = await offenerStand(a);
      const profil = structuredClone(a.profil);
      // P2: neues Lager in CZ → T-02 (Lager/Registrierung) und Neubewertung.
      profil.p2.lager.push({ land: 'CZ', seit: '2026-09', art: 'PAN-EU' });
      const r = await rufe(akt.hb, (ctx) =>
        profilAendern(ctx, {
          mandantId: a.mandantId,
          profilStandId: st.id,
          profil,
          gueltigAb: HEUTE,
          ereignisseAnlegen: true,
        }),
      );
      expect(r.version).toBe(2);
      expect(r.ereignisse.length).toBeGreaterThan(0);
      const staende = await lies((tx) =>
        tx.profilStand.findMany({ where: { programmId: a.programmId } }),
      );
      expect(staende.filter((s) => s.gueltigBis === null)).toHaveLength(1);
      const ev = await lies((tx) =>
        tx.auditEvent.findMany({
          where: { programmId: a.programmId, aktion: 'tcms.profil.geaendert' },
        }),
      );
      expect(ev).toHaveLength(1);
      const angelegt = await lies((tx) =>
        tx.ereignis.findMany({ where: { programmId: a.programmId, quelle: 'STAMMDATEN' } }),
      );
      expect(angelegt.map((e) => e.nummer).sort()).toEqual([...r.ereignisse].sort());
      for (const e of angelegt) expect(e.gemeldetVon).toBe(a.personen.hb);
      // Erneut auf dem alten Stand → KONFLIKT.
      const f = await fehlerVon(
        rufe(akt.hb, (ctx) =>
          profilAendern(ctx, {
            mandantId: a.mandantId,
            profilStandId: st.id,
            profil: a.profil,
            gueltigAb: HEUTE,
            ereignisseAnlegen: false,
          }),
        ),
      );
      expect(f.code).toBe('KONFLIKT');
      const p = await rufe(akt.hb, (ctx) => ladeProfil(ctx, { mandantId: a.mandantId }));
      expect(p.staende).toHaveLength(2);
      // Im Voraus erfasster Stand (gültig in 30 Tagen) mit Gebrauchtware → EC-UST-14:
      // erscheint in den Ständen, die Vorschläge folgen aber dem heute gültigen Stand.
      const offen2 = p.staende.find((x) => x.gueltigBis === null)!;
      const kuenftig = structuredClone(offen2.antworten);
      kuenftig.p4.gebrauchtware = true;
      const spaeter = new Date(Date.parse(`${HEUTE}T00:00:00Z`) + 30 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      await rufe(akt.hb, (ctx) =>
        profilAendern(ctx, {
          mandantId: a.mandantId,
          profilStandId: offen2.id,
          profil: kuenftig,
          gueltigAb: spaeter,
          ereignisseAnlegen: false,
        }),
      );
      const p2 = await rufe(akt.hb, (ctx) => ladeProfil(ctx, { mandantId: a.mandantId }));
      expect(p2.staende).toHaveLength(3);
      expect(p2.vorschlaege.map((v) => v.code)).not.toContain('EC-UST-14');
      expect(p2.vorschlaege.map((v) => v.code)).toEqual(
        schlageRisikenVor(offen2.antworten).map((v) => v.code),
      );
    });

    it('TS-05: zwei gleichzeitige Änderungen desselben Stands → genau eine, keine Gabelung', async () => {
      const st = await offenerStand(b);
      const akteureB = akteureVon(b);
      const lauf = (land: string, client?: PrismaClient) => {
        const profil = structuredClone(b.profil);
        profil.p3.laender.push(land);
        return rufe(
          akteureB.hb,
          (ctx) =>
            profilAendern(ctx, {
              mandantId: b.mandantId,
              profilStandId: st.id,
              profil,
              gueltigAb: HEUTE,
              ereignisseAnlegen: false,
            }),
          client,
        );
      };
      expect(
        await gleichzeitig(
          () => lauf('IT'),
          () => lauf('ES', zweite),
        ),
      ).toEqual({
        erfolge: 1,
        codes: ['KONFLIKT'],
      });
      const staende = await lies((tx) =>
        tx.profilStand.findMany({ where: { programmId: b.programmId } }),
      );
      expect(staende.filter((s) => s.gueltigBis === null)).toHaveLength(1);
      expect(staende.map((s) => s.version).sort()).toEqual([1, 2]);
    });

    it('Vergleich auf Werten: Cent-Änderung über die Lieferschwelle ist eine Änderung, Umsortieren nicht (Befund 25)', async () => {
      const d = await legeProgrammAn(tenant);
      const akteureD = akteureVon(d);
      const aendern = async (fn: (p: typeof d.profil) => void, ereignisseAnlegen = true) => {
        const st = await offenerStand(d);
        const profil = structuredClone(st.antworten as unknown as typeof d.profil);
        fn(profil);
        return rufe(akteureD.hb, (ctx) =>
          profilAendern(ctx, {
            mandantId: d.mandantId,
            profilStandId: st.id,
            profil,
            gueltigAb: HEUTE,
            ereignisseAnlegen,
          }),
        );
      };
      await aendern((p) => {
        p.p10.euFernverkaeufeVorjahrEur = 0;
        p.p10.euFernverkaeufeLfdEur = 9_999.6;
      }, false);
      // Beide Beträge lauten gerundet „10.000 €"; der Schwellenstatus wechselt trotzdem.
      const r = await aendern((p) => {
        p.p10.euFernverkaeufeLfdEur = 10_000.4;
      });
      expect(r.version).toBe(3);
      const t04 = await mitTenant(tenant, (tx) =>
        tx.ereignis.findMany({ where: { programmId: d.programmId, typ: 'T-04' } }),
      );
      expect(t04.map((e) => e.nummer)).toEqual(r.ereignisse);
      // Reine Umsortierung einer Liste ist keine Änderung.
      const f = await fehlerVon(aendern((p) => p.p3.laender.reverse()));
      expect(f).toMatchObject({
        code: 'UNGUELTIG',
        message: 'Keine Änderung gegenüber dem letzten Profilstand.',
      });
    });

    it('Eingaben: Vergangenheit, unverändert, unvollständig, Zusatzfelder, Rechte', async () => {
      const st = await offenerStand(a);
      const basis = {
        mandantId: a.mandantId,
        profilStandId: st.id,
        gueltigAb: HEUTE,
        ereignisseAnlegen: false,
      };
      const aktuell = st.antworten as unknown as typeof a.profil;
      const geaendert = structuredClone(aktuell);
      geaendert.p6.zahlungswege = ['Rechnung'];
      const leer = structuredClone(aktuell);
      leer.p6.zahlungswege = [];
      for (const eingabe of [
        { ...basis, profil: geaendert, gueltigAb: '2026-10-15' },
        { ...basis, profil: geaendert, gueltigAb: '2028-01-01' },
        { ...basis, profil: aktuell },
        { ...basis, profil: leer },
        { ...basis, profil: { ...geaendert, p13: {} } },
        { ...basis, profil: { ...geaendert, p1: { ...geaendert.p1, extra: 1 } } },
        { ...basis, profil: geaendert, stand: HEUTE },
      ]) {
        const f = await fehlerVon(rufe(akt.hb, (ctx) => profilAendern(ctx, eingabe as never)));
        expect(f.code).toBe('UNGUELTIG');
      }
      await rechteNegativ((ctx, mandantId) =>
        profilAendern(ctx, { ...basis, mandantId, profil: geaendert }),
      );
    });
  });

  describe('Markierung „neu bewerten“ aus einer Profiländerung (Befund 9)', () => {
    const lage = async (p: Programm, code: string) => {
      const risikoId = p.risiken.get(code)!;
      const d = await rufe(akteureVon(p).hb, (ctx) =>
        ladeRisiko(ctx, { mandantId: p.mandantId, risikoId }),
      );
      return {
        neuBewerten: d.risiko.neuBewerten,
        markiert: d.risiko.hinweise.filter((h) => h.quelle === 'MARKIERT').map((h) => h.text),
      };
    };
    const aendere = async (
      p: Programm,
      wie: (x: Programm['profil']) => void,
      ereignisseAnlegen: boolean,
    ) => {
      const profil = structuredClone(p.profil);
      wie(profil);
      const profilStandId = (await offenerStand(p)).id;
      return rufe(akteureVon(p).hb, (ctx) =>
        profilAendern(ctx, {
          mandantId: p.mandantId,
          profilStandId,
          profil,
          gueltigAb: HEUTE,
          ereignisseAnlegen,
        }),
      );
    };
    /** Folge „Risiko neu bewerten“ an einem anderen Ereignis: anlegen und wieder verwerfen. */
    const verworfeneFolge = async (p: Programm, code: string) => {
      const { hb } = akteureVon(p);
      const z = { mandantId: p.mandantId };
      const e = await rufe(hb, (ctx) =>
        erfasseEreignis(ctx, {
          ...z,
          typ: 'T-13',
          titel: 'Irrtümlich gemeldete Änderung',
          beschreibung: 'Meldung aus Versehen erfasst, siehe Rückfrage.',
          quelle: 'MANUELL',
          datum: HEUTE,
        }),
      );
      const f = await rufe(hb, (ctx) =>
        fuegeFolgeHinzu(ctx, {
          ...z,
          ereignisId: e.id,
          art: 'RISIKO_NEU_BEWERTEN',
          ziel: code,
          text: 'neu bewerten',
        }),
      );
      await rufe(hb, (ctx) =>
        legeFolgenAn(ctx, { ...z, ereignisId: e.id, folgen: [{ folgeId: f.id }] }),
      );
      await rufe(hb, (ctx) =>
        verwerfeFolge(ctx, {
          ...z,
          ereignisId: e.id,
          folgeId: f.id,
          begruendung: BEGRUENDUNG,
        }),
      );
    };

    it('ohne eigene Folge: bleibt beim Verwerfen einer fremden Folge, erst die Neubewertung hebt sie auf', async () => {
      const p = await legeProgrammAn(randomUUID());
      const r = await aendere(p, (x) => (x.p9.ioss = true), false);
      expect(r.neuBewerten.map((x) => x.code)).toContain('EC-UST-02');
      const markiert = {
        neuBewerten: true,
        markiert: ['wegen einer Profiländerung zur Neubewertung markiert'],
      };
      expect(await lage(p, 'EC-UST-02')).toEqual(markiert);
      await verworfeneFolge(p, 'EC-UST-02');
      expect(await lage(p, 'EC-UST-02')).toEqual(markiert);
      const risikoId = p.risiken.get('EC-UST-02')!;
      const stand = await mitTenant(p.tenantId, (tx) =>
        tx.risikoStand.findFirstOrThrow({ where: { risikoId, gueltigBis: null } }),
      );
      await rufe(akteureVon(p).hb, (ctx) =>
        risikoBewertungBestaetigen(ctx, {
          mandantId: p.mandantId,
          risikoId,
          standId: stand.id,
          begruendung: BEGRUENDUNG,
        }),
      );
      expect(await lage(p, 'EC-UST-02')).toEqual({ neuBewerten: false, markiert: [] });
      // Danach trägt nur noch die Folge die Markierung: Verwerfen hebt sie auf.
      await verworfeneFolge(p, 'EC-UST-02');
      expect(await lage(p, 'EC-UST-02')).toEqual({ neuBewerten: false, markiert: [] });
    });

    it('mit Ereignissen: eine eigene Folge trägt die Markierung, Risiken ohne Folge behalten sie', async () => {
      const p = await legeProgrammAn(randomUUID());
      const r = await aendere(
        p,
        (x) => {
          x.p3.laender = [...x.p3.laender, 'IT'];
          x.p9.ossSeit = '2022-01';
        },
        true,
      );
      const angelegt = await mitTenant(p.tenantId, (tx) =>
        tx.ereignisFolge.findMany({
          where: { status: 'ANGELEGT', art: 'RISIKO_NEU_BEWERTEN' },
          orderBy: { id: 'asc' },
        }),
      );
      const ohneFolge = r.neuBewerten
        .map((x) => x.code)
        .filter((c) => !angelegt.some((f) => f.ziel === c));
      expect(angelegt.length).toBeGreaterThan(0);
      expect(ohneFolge.length).toBeGreaterThan(0);
      for (const code of ohneFolge) {
        await verworfeneFolge(p, code);
        expect((await lage(p, code)).neuBewerten, code).toBe(true);
      }
      // Die eigene Folge der Profiländerung verworfen: keine Quelle mehr.
      for (const f of angelegt)
        await rufe(akteureVon(p).hb, (ctx) =>
          verwerfeFolge(ctx, {
            mandantId: p.mandantId,
            ereignisId: f.ereignisId,
            folgeId: f.id,
            begruendung: BEGRUENDUNG,
          }),
        );
      expect(await lage(p, angelegt[0]!.ziel!)).toEqual({ neuBewerten: false, markiert: [] });
    });
  });

  describe('Vorgeschlagenes Risiko aufnehmen', () => {
    it('legt Risiko und Kontrollen an; Vorbelegung aus Eingabe und Kontaktrollen; zweites Mal KONFLIKT', async () => {
      const x = await legeProgrammAn(tenant);
      const ax = akteureVon(x);
      const r = await rufe(ax.hb, (ctx) =>
        vorgeschlagenesRisikoAufnehmen(ctx, {
          mandantId: x.mandantId,
          code: x.offenerVorschlag,
          verantwortliche: verantwortliche(x),
        }),
      );
      expect(r.code).toBe(x.offenerVorschlag);
      const risiko = await lies((tx) =>
        tx.risiko.findUniqueOrThrow({ where: { id: r.risikoId }, include: { staende: true } }),
      );
      expect(risiko).toMatchObject({ entscheidung: 'UEBERNOMMEN', freigabe: 'BEWERTET' });
      expect(risiko.ownerId).toBe(x.personen.tcb);
      expect(risiko.staende).toHaveLength(1);
      for (const code of r.neueKontrollen) {
        const k = await lies((tx) =>
          tx.kontrolle.findFirstOrThrow({
            where: { programmId: x.programmId, code },
            include: { staende: true },
          }),
        );
        const s = k.staende[0]!;
        const erlaubt = [
          x.personen.bt,
          x.personen.hb,
          x.personen.vertretung,
          x.personen.tcb,
          x.personen.ma,
          x.personen.gv,
          null,
        ];
        expect(erlaubt).toContain(s.durchfuehrendId);
        expect(s.gegenzeichnerId).not.toBe(s.durchfuehrendId);
      }
      const ev = await lies((tx) =>
        tx.auditEvent.findMany({
          where: { objektId: r.risikoId, aktion: 'tcms.risiko.aufgenommen' },
        }),
      );
      expect(ev).toHaveLength(1);
      const f = await fehlerVon(
        rufe(ax.hb, (ctx) =>
          vorgeschlagenesRisikoAufnehmen(ctx, {
            mandantId: x.mandantId,
            code: x.offenerVorschlag,
            verantwortliche: verantwortliche(x),
          }),
        ),
      );
      expect(f.code).toBe('KONFLIKT');
    }, 60_000);

    /**
     * Legt die Katalogkontrolle des offenen Vorschlags schon vorher an (verknüpft mit
     * einem bestehenden Risiko, Brutto gering, Vorlage „ohne Turnus, bei Auslösung“)
     * und gibt ihr eine Frequenzabweichung – offen oder freigegeben.
     */
    async function mitBestehenderKontrolle(freigegeben: boolean) {
      const x = await legeProgrammAn(tenant);
      const code = kontrollenFuerRisiko(x.offenerVorschlag)[0]!.code;
      expect(x.kontrollen.has(code)).toBe(false);
      const risikoId = [...x.risiken.values()][0]!;
      const kontrolleId = await mitTenant(tenant, async (tx) => {
        await tx.risikoStand.updateMany({
          where: { risikoId, gueltigBis: null },
          data: { s: 'N', w: 'SELTEN', r: 1 },
        });
        const muster = await tx.kontrolle.findFirstOrThrow({
          where: { programmId: x.programmId },
          include: { staende: { where: { gueltigBis: null }, orderBy: { id: 'asc' } } },
          orderBy: { id: 'asc' },
        });
        const {
          id: _i,
          tenantId: _t,
          kontrolleId: _k,
          gueltigBis: _g,
          schritte,
          kennzahlen,
          ...stand
        } = muster.staende[0]!;
        const k = await tx.kontrolle.create({
          data: {
            programmId: x.programmId,
            code,
            aktivAb: muster.aktivAb,
            createdAt: muster.createdAt,
            staende: {
              create: {
                ...stand,
                schritte: schritte as Prisma.InputJsonValue,
                kennzahlen: kennzahlen as Prisma.InputJsonValue,
                version: 1,
                vorlageTurnus: 'KEIN',
                vorlageAnlass: true,
                abweichungTurnus: freigegeben ? 'KEIN' : 'JAEHRLICH',
                abweichungAnlass: true,
                abweichungBegruendung: BEGRUENDUNG,
                abweichungFreigegebenVon: freigegeben ? x.personen.bt : null,
              },
            },
            risiken: { create: [{ risikoId }] },
          },
        });
        return k.id;
      });
      const r = await rufe(akteureVon(x).hb, (ctx) =>
        vorgeschlagenesRisikoAufnehmen(ctx, {
          mandantId: x.mandantId,
          code: x.offenerVorschlag,
          verantwortliche: verantwortliche(x),
        }),
      );
      const ev = (aktion: string) =>
        mitTenant(tenant, (tx) =>
          tx.auditEvent.findMany({ where: { objektId: kontrolleId, aktion } }),
        );
      const stand = await mitTenant(tenant, (tx) =>
        tx.kontrolleStand.findFirstOrThrow({ where: { kontrolleId, gueltigBis: null } }),
      );
      const geplant = await mitTenant(tenant, (tx) =>
        tx.durchfuehrung.count({ where: { kontrolleId, status: 'GEPLANT' } }),
      );
      return { x, r, code, kontrolleId, ev, stand, geplant };
    }

    it('bestehende Kontrolle mit freigegebener Abweichung unter der neuen Mindestfrequenz: aufgehoben, neu geplant, protokolliert (Befunde 3, 35)', async () => {
      const { x, r, code, kontrolleId, ev, stand, geplant } = await mitBestehenderKontrolle(true);
      expect(r.verknuepft).toContain(code);
      expect(r.neuGeplant).toContainEqual(
        expect.objectContaining({ code, vorher: 'KEIN', nachher: 'MONATLICH' }),
      );
      expect([stand.abweichungTurnus, stand.abweichungFreigegebenVon]).toEqual([null, null]);
      expect(geplant).toBeGreaterThan(0);
      for (const aktion of [
        'tcms.kontrolle.abweichung_aufgehoben',
        'tcms.kontrolle.risiko_verknuepft',
        'tcms.kontrolle.frequenz_geaendert',
        'tcms.kontrolle.neu_geplant',
      ])
        expect(await ev(aktion), aktion).toHaveLength(1);
      const aufgenommen = await mitTenant(tenant, (tx) =>
        tx.auditEvent.findFirstOrThrow({
          where: { objektId: r.risikoId, aktion: 'tcms.risiko.aufgenommen' },
        }),
      );
      expect(aufgenommen.detail).toMatchObject({ verknuepft: [code], neueKontrollen: [] });
      // Die Kontrollspur zeigt das neue Risiko.
      const d = await rufe(akteureVon(x).hb, (ctx) =>
        ladeKontrolle(ctx, { mandantId: x.mandantId, kontrolleId }),
      );
      expect(d.kontrolle.risikoIds).toContain(r.risikoId);
      expect(d.audit.map((z) => z.aktion)).toContain('tcms.kontrolle.risiko_verknuepft');
    }, 60_000);

    it('bestehende Kontrolle mit offener Abweichung: Planung folgt der abgeleiteten Frequenz, Antrag bleibt (Befund 3)', async () => {
      const { r, code, ev, stand, geplant } = await mitBestehenderKontrolle(false);
      expect(r.neuGeplant).toContainEqual(
        expect.objectContaining({ code, vorher: 'KEIN', nachher: 'MONATLICH' }),
      );
      expect([stand.abweichungTurnus, stand.abweichungFreigegebenVon]).toEqual(['JAEHRLICH', null]);
      expect(geplant).toBeGreaterThan(0);
      expect(await ev('tcms.kontrolle.abweichung_aufgehoben')).toHaveLength(0);
      expect(await ev('tcms.kontrolle.frequenz_geaendert')).toHaveLength(1);
    }, 60_000);

    it('Vorab-Stand: ein heute gültiger Vorschlag (Lesepfad) lässt sich weiter aufnehmen (Befund 14)', async () => {
      const x = await legeProgrammAn(tenant);
      const ax = akteureVon(x);
      const st = await offenerStand(x);
      // Ab in 30 Tagen nur noch Inland: der offene Vorschlag entfällt erst dann.
      const kuenftig = structuredClone(x.profil);
      kuenftig.p3 = { ...kuenftig.p3, laender: ['DE'] };
      expect(schlageRisikenVor(kuenftig).some((v) => v.code === x.offenerVorschlag)).toBe(false);
      const spaeter = new Date(Date.parse(`${HEUTE}T00:00:00.000Z`) + 30 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      await rufe(ax.hb, (ctx) =>
        profilAendern(ctx, {
          mandantId: x.mandantId,
          profilStandId: st.id,
          profil: kuenftig,
          gueltigAb: spaeter,
          ereignisseAnlegen: false,
        }),
      );
      const p = await rufe(ax.hb, (ctx) => ladeProfil(ctx, { mandantId: x.mandantId }));
      expect(p.vorschlaege.map((v) => v.code)).toContain(x.offenerVorschlag);
      const r = await rufe(ax.hb, (ctx) =>
        vorgeschlagenesRisikoAufnehmen(ctx, {
          mandantId: x.mandantId,
          code: x.offenerVorschlag,
          verantwortliche: verantwortliche(x),
        }),
      );
      expect(r.code).toBe(x.offenerVorschlag);
    }, 60_000);

    it('TS-05: zwei gleichzeitige Aufnahmen → genau eine', async () => {
      const x = await legeProgrammAn(tenant);
      const ax = akteureVon(x);
      const lauf = (client?: PrismaClient) =>
        rufe(
          ax.hb,
          (ctx) =>
            vorgeschlagenesRisikoAufnehmen(ctx, {
              mandantId: x.mandantId,
              code: x.offenerVorschlag,
              verantwortliche: verantwortliche(x),
            }),
          client,
        );
      expect(
        await gleichzeitig(
          () => lauf(),
          () => lauf(zweite),
        ),
      ).toEqual({ erfolge: 1, codes: ['KONFLIKT'] });
      const n = await lies((tx) =>
        tx.risiko.count({ where: { programmId: x.programmId, code: x.offenerVorschlag } }),
      );
      expect(n).toBe(1);
    }, 60_000);

    it('nicht vorgeschlagen, Kontakt als Kanzleiperson, gleiche Personen, Rechte', async () => {
      const nichtVorgeschlagen = await fehlerVon(
        rufe(akt.hb, (ctx) =>
          vorgeschlagenesRisikoAufnehmen(ctx, {
            mandantId: a.mandantId,
            code: 'EC-XXX-99',
            verantwortliche: verantwortliche(a),
          }),
        ),
      );
      expect(nichtVorgeschlagen.code).toBe('UNGUELTIG');
      const kontaktAlsKanzlei = await fehlerVon(
        rufe(akt.hb, (ctx) =>
          vorgeschlagenesRisikoAufnehmen(ctx, {
            mandantId: a.mandantId,
            code: a.offenerVorschlag,
            verantwortliche: {
              ...verantwortliche(a),
              hauptbearbeitung: { id: a.personen.tcb, name: 'Kontakt' },
            },
          }),
        ),
      );
      expect(kontaktAlsKanzlei.code).toBe('UNGUELTIG');
      const gleich = await fehlerVon(
        rufe(akt.hb, (ctx) =>
          vorgeschlagenesRisikoAufnehmen(ctx, {
            mandantId: a.mandantId,
            code: a.offenerVorschlag,
            verantwortliche: {
              ...verantwortliche(a),
              hauptbearbeitung: { id: a.personen.bt.toUpperCase(), name: 'BT' },
            },
          }),
        ),
      );
      expect(gleich.code).toBe('UNGUELTIG');
      await rechteNegativ((ctx, mandantId) =>
        vorgeschlagenesRisikoAufnehmen(ctx, {
          mandantId,
          code: a.offenerVorschlag,
          verantwortliche: verantwortliche(a),
        }),
      );
      // Nichts angelegt.
      const n = await lies((tx) =>
        tx.risiko.count({ where: { programmId: a.programmId, code: a.offenerVorschlag } }),
      );
      expect(n).toBe(0);
    });
  });
});
