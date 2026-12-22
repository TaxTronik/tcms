// Offene Risikovorschläge (Befund 21): Kontext, Phase 2, Risikoliste und Profil
// leiten sie aus dem gültigen Profil gegen das Inventar ab, auch im Rückblick;
// nach Version 1 lässt sich ein Vorschlag aufnehmen oder begründet ablehnen.
import type { Akteur } from '@tcms/contract';
import type { Geschaeftsprofil } from '@tcms/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { kanzlei, kontakt } from '../../programm-beschreibung/testwelt';
import { ladeProfil, ladeRisiken } from '../lesen';
import {
  profilAendern,
  vorgeschlagenesRisikoAblehnen,
  vorgeschlagenesRisikoAufnehmen,
} from '../profil';
import { hbVon, im, kontext, lies, richteEin, type Ablauf } from './ablauf';
import { BEGRUENDUNG, fehlerVon } from './fixture';

const AKTIV = process.env['DB_TESTS'] === '1';
const NEU = 'EC-UST-14';

const profilStaende = (w: Ablauf) =>
  lies(w, (tx) => tx.profilStand.findMany({ orderBy: [{ version: 'asc' }, { id: 'asc' }] }));
/** Ändert das Profil ab dem genannten Tag und liefert die Antwort der Operation. */
const aendere = async (w: Ablauf, gueltigAb: string, fn: (p: Geschaeftsprofil) => void) => {
  const offen = (await profilStaende(w)).find((s) => s.gueltigBis === null)!;
  const profil = structuredClone(offen.antworten as unknown as Geschaeftsprofil);
  fn(profil);
  return im(w, hbVon(w), (ctx) =>
    profilAendern(ctx, {
      mandantId: w.mandant,
      profilStandId: offen.id,
      profil,
      gueltigAb,
      ereignisseAnlegen: false,
    }),
  );
};
/** Entscheidung über `code` in allen Lesewegen, dazu der Stand von Phase 2. */
const sicht = async (w: Ablauf, code: string, stand?: string) => {
  const k = await kontext(w, stand);
  const lesen = { mandantId: w.mandant, ...(stand ? { stand } : {}) };
  const [liste, profil] = await im(w, hbVon(w), async (ctx) => [
    await ladeRisiken(ctx, lesen),
    await ladeProfil(ctx, lesen),
  ]);
  const phase2 = k.phasen.find((p) => p.nr === 2)!;
  return {
    kontext: k.vorschlaege.find((v) => v.code === code)?.entscheidung ?? null,
    offenLautKontext: k.vorschlaege
      .filter((v) => v.entscheidung === 'VORGESCHLAGEN')
      .map((v) => v.code),
    offenLautProfil: profil.vorschlaege
      .filter((v) => v.entscheidung === 'OFFEN')
      .map((v) => v.code),
    anzahlListe: liste.vorschlaegeOffen,
    profil: profil.vorschlaege.find((v) => v.code === code)?.entscheidung ?? null,
    phase2: phase2.bedingungen.find((a) => a.text.includes('Vorschläge'))!.erfuellt,
  };
};
const OFFEN = {
  kontext: 'VORGESCHLAGEN',
  offenLautKontext: [NEU],
  offenLautProfil: [NEU],
  anzahlListe: 1,
  profil: 'OFFEN',
  phase2: false,
};

describe.skipIf(!AKTIV)('Offene Risikovorschläge', () => {
  let w: Ablauf;
  let standId: string;
  const lehneAb = (x: Record<string, unknown> = {}, akteur: Akteur = hbVon(w)) =>
    im(w, akteur, (ctx) =>
      vorgeschlagenesRisikoAblehnen(ctx, {
        mandantId: w.mandant,
        profilStandId: standId,
        code: NEU,
        begruendung: BEGRUENDUNG,
        ...x,
      }),
    );
  const nimmAuf = () =>
    im(w, hbVon(w), (ctx) =>
      vorgeschlagenesRisikoAufnehmen(ctx, {
        mandantId: w.mandant,
        code: NEU,
        verantwortliche: {
          berufstraeger: { id: w.bt, name: 'StB' },
          hauptbearbeitung: { id: w.hb, name: 'HB' },
          vertretung: null,
        },
      }),
    );
  const code = async (p: Promise<unknown>) => (await fehlerVon(p)).code;

  beforeAll(async () => {
    if (!AKTIV) return;
    w = await richteEin({
      am: '2026-01-10',
      stichtag: '2026-01-31',
      ab: '2026-02-01',
      bis: '2026-12-31',
      ablehnen: ['EC-UST-13'],
    });
    w.stelle('2026-03-10T09:00:00Z');
    const r = await aendere(w, '2026-03-10', (p) => (p.p4.gebrauchtware = true));
    expect(r.neuVorgeschlagen).toEqual([NEU]);
    standId = r.profilStandId;
  }, 60_000);

  it('nach einer Profiländerung überall offen, im Stand davor nicht', async () => {
    expect(await sicht(w, NEU)).toEqual(OFFEN);
    expect(await sicht(w, NEU, '2026-03-09')).toEqual({
      kontext: null,
      offenLautKontext: [],
      offenLautProfil: [],
      anzahlListe: 0,
      profil: null,
      phase2: true,
    });
    // Ablehnungen aus der Einrichtung bleiben Ablehnungen.
    expect((await sicht(w, 'EC-UST-13')).kontext).toBe('ABGELEHNT');
  }, 60_000);

  it('Ablehnung nur mit Begründung, Recht, gesehenem Profilstand und für offene Vorschläge', async () => {
    expect(await code(lehneAb({ begruendung: 'zu kurz' }))).toBe('UNGUELTIG');
    expect(await code(lehneAb({ code: 'EC-UST-99' }))).toBe('UNGUELTIG');
    // Kernrisiken sind immer aktiv; übernommen und abgelehnt ist schon entschieden.
    expect(await code(lehneAb({ code: 'EC-VER-01' }))).toBe('UNGUELTIG');
    expect(await code(lehneAb({ code: 'EC-UST-01' }))).toBe('KONFLIKT');
    expect(await code(lehneAb({ code: 'EC-UST-13' }))).toBe('KONFLIKT');
    // Ein Deaktivieren gibt es nicht; die Meldung verweist auch nicht darauf (#61).
    expect(await fehlerVon(lehneAb({ code: 'EC-UST-01' }))).toMatchObject({
      message: 'EC-UST-01 ist bereits im Risikoinventar; ablehnen lässt es sich nicht mehr.',
    });
    const alt = (await profilStaende(w))[0]!.id;
    expect(await code(lehneAb({ profilStandId: alt }))).toBe('KONFLIKT');
    expect(await code(lehneAb({}, kanzlei(w, w.dritte, w.mandant, {})))).toBe('NICHT_BERECHTIGT');
    expect(await code(lehneAb({}, kontakt(w, w.gv, w.mandant)))).toBe('NICHT_GEFUNDEN');
    expect(await code(lehneAb({}, kanzlei(w, w.hb, w.mandantB, { hb: true })))).toBe(
      'NICHT_GEFUNDEN',
    );
    expect((await sicht(w, NEU)).profil).toBe('OFFEN');
  }, 60_000);

  it('abgelehnt und später doch aufgenommen: jeder Stichtag zeigt die damalige Entscheidung', async () => {
    w.stelle('2026-04-10T09:00:00Z');
    const r = await lehneAb();
    expect(r).toMatchObject({ code: NEU });
    expect(await code(lehneAb())).toBe('KONFLIKT');
    const abgelehnt = {
      kontext: 'ABGELEHNT',
      offenLautKontext: [],
      offenLautProfil: [],
      anzahlListe: 0,
      profil: 'ABGELEHNT',
      phase2: true,
    };
    expect(await sicht(w, NEU)).toEqual(abgelehnt);
    const audit = await lies(w, (tx) =>
      tx.auditEvent.findMany({
        where: { aktion: 'tcms.risiko.abgelehnt', objektId: r.risikoId },
        orderBy: { pos: 'asc' },
      }),
    );
    expect(audit.map((a) => a.detail)).toMatchObject([
      { code: NEU, begruendung: BEGRUENDUNG, profilStandId: standId },
    ]);

    w.stelle('2026-05-10T09:00:00Z');
    await nimmAuf();
    expect(await sicht(w, NEU)).toMatchObject({ kontext: null, profil: 'UEBERNOMMEN' });
    expect(await code(lehneAb())).toBe('KONFLIKT');
    expect(await sicht(w, NEU, '2026-04-30')).toEqual(abgelehnt);
    expect(await sicht(w, NEU, '2026-03-31')).toEqual(OFFEN);
  }, 60_000);

  it('im Voraus erfasster Profilstand: offen erst ab seiner Gültigkeit, Ablehnung schon vorher', async () => {
    const x = await richteEin({
      am: '2026-01-10',
      stichtag: '2026-01-31',
      ab: '2026-02-01',
      bis: '2026-12-31',
    });
    x.stelle('2026-03-10T09:00:00Z');
    const r = await aendere(x, '2026-04-01', (p) => (p.p4.gebrauchtware = true));
    expect(await sicht(x, NEU)).toMatchObject({ kontext: null, profil: null, phase2: true });
    x.stelle('2026-04-02T09:00:00Z');
    expect(await sicht(x, NEU)).toEqual(OFFEN);
    x.stelle('2026-03-12T09:00:00Z');
    const lehneAbAus = (profilStandId: string) =>
      im(x, hbVon(x), (ctx) =>
        vorgeschlagenesRisikoAblehnen(ctx, {
          mandantId: x.mandant,
          profilStandId,
          code: NEU,
          begruendung: BEGRUENDUNG,
        }),
      );
    // Der heute gültige Stand schlägt es nicht vor.
    expect(await code(lehneAbAus((await profilStaende(x))[0]!.id))).toBe('UNGUELTIG');
    await lehneAbAus(r.profilStandId);
    x.stelle('2026-04-02T09:00:00Z');
    expect(await sicht(x, NEU)).toMatchObject({ profil: 'ABGELEHNT', phase2: true });
  }, 60_000);

  it('zwei gleichzeitige Ablehnungen: genau eine wirkt', async () => {
    const x = await richteEin({
      am: '2026-01-10',
      stichtag: '2026-01-31',
      ab: '2026-02-01',
      bis: '2026-12-31',
    });
    x.stelle('2026-03-10T09:00:00Z');
    const r = await aendere(x, '2026-03-10', (p) => (p.p4.gebrauchtware = true));
    const ablehnen = () =>
      im(x, hbVon(x), (ctx) =>
        vorgeschlagenesRisikoAblehnen(ctx, {
          mandantId: x.mandant,
          profilStandId: r.profilStandId,
          code: NEU,
          begruendung: BEGRUENDUNG,
        }),
      );
    const zwei = await Promise.allSettled([ablehnen(), ablehnen()]);
    expect(zwei.filter((y) => y.status === 'fulfilled')).toHaveLength(1);
    expect(await lies(x, (tx) => tx.risiko.count({ where: { code: NEU } }))).toBe(1);
  }, 60_000);
});
