import { describe, expect, it } from 'vitest';
import {
  ereignisZumStand,
  feststellungsStatusZumStand,
  folgeZumStand,
  massnahmenZumStand,
  nachkontrolleZumStand,
  p153OffenAm,
  p153EntscheidungZumStand,
  vertraulichZumStand,
  verwerfenAntragZumStand,
  wuerdigungZumStand,
  type SpaeterEintrag,
} from './rueckrechnung';

const ende = new Date('2026-10-15T23:59:59.999Z');
const vorher = new Date('2026-10-10T09:00:00Z');
const danach = new Date('2026-10-20T09:00:00Z');
const e = (aktion: string, detail: Record<string, unknown> = {}): SpaeterEintrag => ({
  aktion,
  objektId: 'x',
  detail,
});

describe('Rückrechnung zum Stichtag (rein)', () => {
  it('nimmt die Würdigung vor der ersten späteren Änderung und erhält Folgeentscheidungen', () => {
    const alt = { schwere: 'HOCH' as const, auswirkung: 'UNKLAR' as const, ursache: null };
    const neu = { schwere: 'GERING' as const, auswirkung: 'NEIN' as const, ursache: 'Neue Belege' };
    const audit = [
      e('tcms.feststellung.wuerdigung', { vorher: alt }),
      e('tcms.feststellung.wuerdigung', { vorher: neu }),
    ];
    expect(wuerdigungZumStand(neu, audit)).toEqual(alt);
    expect(wuerdigungZumStand(neu, [])).toEqual(neu);
    const f = { p153Entscheidung: 'KEINE_PFLICHT' as const, p153EntschiedenAm: danach };
    expect(
      p153EntscheidungZumStand(
        f,
        [e('tcms.feststellung.p153_entschieden', { vorher: 'WEITERE_KLAERUNG' })],
        ende,
      ),
    ).toBe('WEITERE_KLAERUNG');
    expect(p153EntscheidungZumStand(f, [], ende)).toBeNull();
    expect(p153EntscheidungZumStand(f, [], danach)).toBe('KEINE_PFLICHT');
  });

  it('Maßnahmen: später angelegte fehlen, später erledigte sind offen, Frist der offenen', () => {
    const m = (createdAt: Date, frist: string, erledigtAm: Date | null = null) => ({
      createdAt,
      frist: new Date(frist),
      status: erledigtAm ? ('ERLEDIGT' as const) : ('OFFEN' as const),
      erledigtAm,
    });
    const r = massnahmenZumStand(
      [
        m(vorher, '2026-11-01T00:00:00Z', vorher),
        m(vorher, '2026-12-01T00:00:00Z', danach),
        m(danach, '2026-10-20T00:00:00Z'),
      ],
      ende,
    );
    expect(r.bestand).toHaveLength(2);
    expect(r.offen).toHaveLength(1);
    expect(r.aeltesteFrist).toEqual(new Date('2026-12-01T00:00:00Z'));
  });

  it('Feststellung: Ausgangsstatus des ersten späteren Wechsels, sonst später geschlossen → Nachkontrolle', () => {
    const f = { status: 'VERWORFEN' as const, geschlossenAm: null };
    expect(
      feststellungsStatusZumStand(
        f,
        [e('tcms.feststellung.verwerfen_bestaetigt', { von: 'IN_WUERDIGUNG' })],
        ende,
      ),
    ).toBe('IN_WUERDIGUNG');
    expect(feststellungsStatusZumStand(f, [], ende)).toBe('VERWORFEN');
    expect(
      feststellungsStatusZumStand({ status: 'GESCHLOSSEN', geschlossenAm: danach }, [], ende),
    ).toBe('NACHKONTROLLE');
    expect(p153OffenAm({ auswirkung: 'UNKLAR' }, false, 'IN_WUERDIGUNG')).toBe(true);
    expect(p153OffenAm({ auswirkung: 'UNKLAR' }, false, 'VERWORFEN')).toBe(false);
    expect(p153OffenAm({ auswirkung: 'NEIN' }, false, 'ERFASST')).toBe(false);
  });

  it('Feststellung: Nachkontrolle, die zum Stichtag verknüpft war', () => {
    const nk = (durchfuehrungId: string, davor?: string | null) =>
      e('tcms.feststellung.nachkontrolle', {
        durchfuehrungId,
        ...(davor === undefined ? {} : { vorher: davor }),
      });
    const f = { nachkontrolleId: 'dritte' };
    const gabEs =
      (...ids: string[]) =>
      (id: string) =>
        ids.includes(id);
    // Spätere Einträge nennen, was davor verknüpft war.
    const spaeter = [nk('zweite', 'erste'), nk('dritte', 'zweite')];
    expect(nachkontrolleZumStand(f, spaeter, gabEs('erste'))).toBe('erste');
    expect(nachkontrolleZumStand(f, spaeter, gabEs('erste', 'zweite'))).toBe('zweite');
    expect(nachkontrolleZumStand(f, spaeter, gabEs('erste', 'zweite', 'dritte'))).toBe('dritte');
    expect(nachkontrolleZumStand({ nachkontrolleId: 'erste' }, [nk('erste', null)], gabEs())).toBe(
      null,
    );
    // Altbestand ohne Angabe: aus den Einträgen bis zum Stichtag, sonst unbekannt.
    expect(nachkontrolleZumStand(f, [nk('erste'), nk('dritte')], gabEs('erste'))).toBe('erste');
    expect(nachkontrolleZumStand(f, [nk('dritte')], gabEs('erste'))).toBeNull();
    // Ohne Einträge (aktueller Stand, Seed-Daten) die heutige.
    expect(nachkontrolleZumStand(f, [], gabEs('dritte'))).toBe('dritte');
    expect(nachkontrolleZumStand({ nachkontrolleId: null }, [], gabEs())).toBeNull();
  });

  it('Feststellung: vertraulich zum Stichtag aus dem ersten späteren Wechsel', () => {
    const w = (vertraulich: boolean) => e('tcms.feststellung.vertraulich', { vertraulich });
    expect(vertraulichZumStand({ vertraulich: true }, [w(true)])).toBe(false);
    expect(vertraulichZumStand({ vertraulich: true }, [w(false), w(true)])).toBe(true);
    expect(vertraulichZumStand({ vertraulich: false }, [w(false)])).toBe(true);
    expect(vertraulichZumStand({ vertraulich: true }, [])).toBe(true);
  });

  it('Feststellung: Verwerfen-Antrag aus dem ersten späteren Eintrag', () => {
    const zeile = {
      verwerfenBegruendung: 'heute',
      verwerfenBeantragtVon: 'hb',
      verwerfenBestaetigtVon: 'bt',
      verwerfenAntragId: 'a2',
    };
    const heute = { begruendung: 'heute', beantragtVon: 'hb', bestaetigtVon: 'bt', antragId: 'a2' };
    const beantragt = e('tcms.feststellung.verwerfen_beantragt');
    const bestaetigt = e('tcms.feststellung.verwerfen_bestaetigt');
    const abgelehnt = (detail = {}) =>
      e('tcms.feststellung.verwerfen_abgelehnt', {
        begruendung: 'damals',
        beantragtVon: 'zwei',
        ...detail,
      });
    expect(verwerfenAntragZumStand(zeile, [])).toEqual(heute);
    expect(verwerfenAntragZumStand(zeile, [bestaetigt])).toEqual({ ...heute, bestaetigtVon: null });
    expect(verwerfenAntragZumStand(zeile, [beantragt, bestaetigt])).toBeNull();
    const damals = { begruendung: 'damals', beantragtVon: 'zwei', bestaetigtVon: null };
    expect(verwerfenAntragZumStand(zeile, [abgelehnt({ antragId: 'a1' }), beantragt])).toEqual({
      ...damals,
      antragId: 'a1',
    });
    // Altbestand ohne Kennung.
    expect(verwerfenAntragZumStand(zeile, [abgelehnt()])).toEqual({ ...damals, antragId: '' });
    expect(verwerfenAntragZumStand({ ...zeile, verwerfenBeantragtVon: null }, [])).toBeNull();
  });

  it('Ereignis: Triage und Abschluss nach dem Stichtag; Verwerfen-Antrag zum Stand', () => {
    const basis = {
      status: 'VERWORFEN' as const,
      triagiertVon: 'p',
      triagiertAm: vorher,
      verwerfenBegruendung: 'heute',
    };
    expect(ereignisZumStand({ ...basis, triagiertAm: danach }, [], ende)).toEqual({
      status: 'NEU',
      triagiertVon: null,
      triagiertAm: null,
      verwerfenBegruendung: 'heute',
    });
    const bestaetigt = ereignisZumStand(basis, [e('tcms.ereignis.verwerfen_bestaetigt')], ende);
    expect(bestaetigt).toMatchObject({ status: 'IN_TRIAGE', verwerfenBegruendung: 'heute' });
    expect(
      ereignisZumStand(
        basis,
        [e('tcms.ereignis.verwerfen_beantragt'), e('tcms.ereignis.verwerfen_bestaetigt')],
        ende,
      ).verwerfenBegruendung,
    ).toBeNull();
    const abgelehnt = ereignisZumStand(
      { ...basis, status: 'IN_TRIAGE', verwerfenBegruendung: null },
      [e('tcms.ereignis.verwerfen_abgelehnt', { begruendung: 'damals' })],
      ende,
    );
    expect(abgelehnt).toMatchObject({ status: 'IN_TRIAGE', verwerfenBegruendung: 'damals' });
    // Ohne spätere Einträge: der gespeicherte Zustand.
    expect(ereignisZumStand(basis, [], ende)).toEqual(basis);
  });

  it('Folge: später hinzugefügt fehlt; später verworfen, erledigt oder angelegt zurückgerechnet', () => {
    const f = (
      status: 'VORGESCHLAGEN' | 'ANGELEGT' | 'ERLEDIGT' | 'VERWORFEN',
      erledigtAm: Date | null = null,
    ) => ({
      id: 'f',
      art: 'RISIKO_NEU_BEWERTEN',
      ziel: 'EC-UST-01',
      status,
      erledigtAm,
      objektId: 'obj',
    });
    expect(
      folgeZumStand(f('VORGESCHLAGEN'), [e('tcms.ereignis.folge_hinzugefuegt')], ende),
    ).toBeNull();
    expect(
      folgeZumStand(
        f('VERWORFEN'),
        [e('tcms.ereignis.folge_verworfen', { vorher: 'ANGELEGT' })],
        ende,
      ),
    ).toEqual({ status: 'ANGELEGT', objektId: 'obj' });
    expect(folgeZumStand(f('ERLEDIGT', danach), [], ende)).toEqual({
      status: 'ANGELEGT',
      objektId: 'obj',
    });
    expect(folgeZumStand(f('ERLEDIGT', danach), [e('tcms.ereignis.folge_angelegt')], ende)).toEqual(
      { status: 'VORGESCHLAGEN', objektId: null },
    );
    expect(folgeZumStand(f('ERLEDIGT', vorher), [], ende)).toEqual({
      status: 'ERLEDIGT',
      objektId: 'obj',
    });
  });

  it('Ereignis: Abschluss durch Neubewertung wie von Hand, mit dem Antrag bis zum Stichtag', () => {
    const heute = {
      status: 'ERLEDIGT' as const,
      triagiertVon: 'p',
      triagiertAm: vorher,
      verwerfenBegruendung: null,
    };
    const frueher = (aktion: string, detail = {}) => ({
      ...e(aktion, detail),
      actorId: 'hb',
      at: vorher,
    });
    const beantragt = frueher('tcms.ereignis.verwerfen_beantragt', { begruendung: 'damals' });
    const abgelehnt = frueher('tcms.ereignis.verwerfen_abgelehnt', { begruendung: 'damals' });
    for (const aktion of ['tcms.ereignis.abgeschlossen', 'tcms.ereignis.erledigt']) {
      const stand = (davor: (typeof beantragt)[]) =>
        ereignisZumStand(heute, [e(aktion)], ende, davor);
      expect(stand([])).toMatchObject({ status: 'IN_TRIAGE', verwerfenBegruendung: null });
      expect(stand([beantragt]).verwerfenBegruendung).toBe('damals');
      expect(stand([beantragt, abgelehnt]).verwerfenBegruendung).toBeNull();
    }
  });

  it('Folge: Schritte am Ereignis – mit Angabe je Folge und im Altbestand ohne sie', () => {
    const folge = {
      id: 'f',
      art: 'RISIKO_NEU_BEWERTEN',
      ziel: 'EC-UST-01',
      status: 'VERWORFEN' as const,
      erledigtAm: null,
      objektId: 'neu',
    };
    const davor = (aktion: string) => ({ ...e(aktion), actorId: null, at: vorher });
    const stand = (
      f: Parameters<typeof folgeZumStand>[0],
      ereignis: SpaeterEintrag[],
      frueher: ReturnType<typeof davor>[] = [],
    ) => folgeZumStand(f, [], ende, { ereignis, frueher });
    const verworfen = (detail: Record<string, unknown>) => [
      e('tcms.ereignis.verwerfen_bestaetigt', detail),
    ];
    const angabe = (vorher: string) => verworfen({ folgen: [{ id: 'f', vorher }] });
    expect(stand(folge, angabe('ANGELEGT'))).toEqual({ status: 'ANGELEGT', objektId: 'neu' });
    expect(stand(folge, angabe('VORGESCHLAGEN'))?.status).toBe('VORGESCHLAGEN');
    // Nicht genannt: schon vor dem Verwerfen des Ereignisses verworfen.
    expect(stand(folge, verworfen({ folgen: [{ id: 'x' }] }))?.status).toBe('VERWORFEN');
    const alt = verworfen({ folgenVerworfen: 1 });
    expect(stand(folge, alt)?.status).toBe('VORGESCHLAGEN');
    expect(stand(folge, alt, [davor('tcms.ereignis.folge_angelegt')])?.status).toBe('ANGELEGT');
    expect(stand(folge, alt, [davor('tcms.ereignis.folge_verworfen')])?.status).toBe('VERWORFEN');

    const erledigt = { ...folge, status: 'ERLEDIGT' as const, erledigtAm: danach };
    const durch = (detail: Record<string, unknown>) => [e('tcms.ereignis.folge_erledigt', detail)];
    expect(stand(erledigt, durch({ folgen: [{ id: 'f', objektId: 'risiko' }] }))).toEqual({
      status: 'ANGELEGT',
      objektId: 'risiko',
    });
    // Altbestand: das überschriebene Objekt ist unbekannt; andere Folgen bleiben unberührt.
    const altDurch = (ziel: string) => durch({ folge: 'RISIKO_NEU_BEWERTEN', ziel });
    expect(stand(erledigt, altDurch('EC-UST-01'))?.objektId).toBeNull();
    expect(stand(erledigt, altDurch('EC-UST-02'))?.objektId).toBe('neu');
  });
});
