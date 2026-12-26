import type { ComponentProps, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DurchfuehrungView, KontrolleView } from '../server/kontext';

// Verstrichener Turnus, im Rückblick unvollständiger Plan und später entfernte
// Durchführungen: Kontrollmatrix, Kontrolldetail und Kalender zeigen sie
// sichtbar, nicht nur im Tooltip.

const zustand = vi.hoisted(() => ({ ctx: {} as Record<string, unknown> }));
vi.mock('@/components/tcms/kopf', () => ({ TcmsKopf: () => null }));
vi.mock('@/components/ui/client', () => ({
  DetailDrawer: (p: { children: ReactNode }) => p.children,
  AktionsForm: (p: { children: ReactNode }) => p.children,
  BegruendungsDialog: () => null,
  SubmitButton: () => null,
  ToggleGroupLink: () => null,
}));
vi.mock('@/server/actions/kontrollen', () => ({
  designBeurteilen: null,
  frequenzAbweichungBeantragen: null,
  frequenzAbweichungEntscheiden: null,
  frequenzAbweichungAufheben: null,
  verantwortlicheAendern: null,
}));
vi.mock('@/server/aktion', () => ({ KEIN_RECHT: 'vorbehalten' }));
vi.mock('@/server/kontrollen-daten', () => ({
  ladeKontrollenZusatz: async () => ({
    feststellungen: new Map(),
    offeneAbweichungen: new Map(),
    detail: null,
  }),
}));
vi.mock('@/server/seite', () => ({
  NUR_AKTUELL: 'nur aktuell',
  ladeStaffSeite: async () => ({
    ctx: zustand.ctx,
    basis: '/staff/clients/demo/tcms',
    mitStand: (href: string) => href,
    darfBearbeiten: true,
    standFeld: '',
    nutzer: { id: 'p1' },
  }),
}));

const { default: Kontrollmatrix } = await import('../app/staff/clients/[id]/tcms/kontrollen/page');
const { default: Kalender } = await import('../app/staff/clients/[id]/tcms/kalender/page');

const tag = (s: string) => new Date(`${s}T00:00:00Z`);
const monatlich = { turnus: 'MONATLICH', anlass: false } as const;

const kontrolle = (ueber: Partial<KontrolleView>): KontrolleView => ({
  id: 'k1',
  code: 'K-EC-01',
  standId: 'ks1',
  version: 1,
  titel: 'Umsatzabgleich',
  ziel: 'Ziel',
  art: 'D',
  ausfuehrung: 'M',
  vorlage: monatlich,
  abweichung: null,
  partei: 'KANZLEI',
  schluessel: true,
  durchfuehrendId: 'p1',
  vertretungId: null,
  gegenzeichnerId: 'p2',
  gegenzeichnungMandant: false,
  nachweis: 'Protokoll',
  mindestNachweise: 1,
  schritte: [],
  kennzahlen: [],
  toleranzEur: null,
  faelligNachTagen: 14,
  design: 'ANGEMESSEN',
  designVon: 'p1',
  designAm: tag('2026-01-10'),
  designBegruendung: 'dokumentiert',
  risikoIds: [],
  risikoCodes: [],
  ableitung: {
    effektiv: monatlich,
    mindest: monatlich,
    vorlage: monatlich,
    abweichendVonVorlage: false,
    begruendung: 'Vorlage',
    quelle: null,
    gt: 'FP',
  } as unknown as KontrolleView['ableitung'],
  frequenz: monatlich,
  gt: 'FP',
  betrieb: 'KEINE',
  turnusVerstrichenSeit: null,
  letzte: null,
  naechste: null,
  planUnvollstaendig: false,
  pflichtattributeOk: true,
  pflichtattributeLuecken: [],
  ...ueber,
});

const durchfuehrung = (ueber: Partial<DurchfuehrungView>) =>
  ({
    id: 'd1',
    kontrolleId: 'k1',
    code: 'K-EC-01',
    periodeLabel: 'September 2026',
    faelligAm: tag('2026-10-14'),
    anzeige: 'GEPLANT',
    ausserplanmaessig: false,
    durchgefuehrtVon: null,
    gt: 'FP',
    entfernt: false,
    ...ueber,
  }) as DurchfuehrungView;

const setze = (k: Partial<KontrolleView>, d: DurchfuehrungView[] = [], historisch = false) => {
  zustand.ctx = {
    programm: {
      wirksamAb: tag('2026-01-01'),
      wirksamBis: tag('2026-08-31'),
      erklaerungsTurnus: 'MONATLICH',
    },
    stand: tag('2026-10-16'),
    historisch,
    mandant: { id: 'demo' },
    personen: new Map(),
    mandantPersonen: [],
    risiken: [],
    kontrollen: [kontrolle(k)],
    durchfuehrungen: d,
  };
};
const html = async (
  Seite: typeof Kontrollmatrix | typeof Kalender,
  sp: Record<string, string> = {},
) =>
  renderToStaticMarkup(
    await Seite({
      params: Promise.resolve({ id: 'demo' }),
      searchParams: Promise.resolve(sp),
    } as ComponentProps<typeof Kontrollmatrix>),
  );

/** Liste und Matrix. */
const ANSICHTEN: Record<string, string>[] = [{}, { ansicht: 'matrix' }];
const FORTSETZEN = 'href="/staff/clients/demo/tcms#wirksamkeitszeitraum"';
const PLAN_TEXT = 'die damals geplanten Perioden sind nicht vollständig dokumentiert';

describe('Turnus verstrichen', () => {
  beforeEach(() => setze({ turnusVerstrichenSeit: tag('2026-10-14') }));

  it.each(ANSICHTEN)('Kontrollmatrix nennt Zahl und Fortsetzung: %o', async (sp) => {
    const seite = await html(Kontrollmatrix, sp);
    expect(seite).toContain('Turnus verstrichen (1)');
    expect(seite).toContain('K-EC-01');
    expect(seite).toContain(FORTSETZEN);
  });

  it('Liste nennt das Datum statt eines Strichs, das Detail die Folge', async () => {
    expect(await html(Kontrollmatrix)).toContain('Turnus verstrichen seit 14.10.2026');
    const detail = await html(Kontrollmatrix, { kontrolle: 'k1' });
    expect(detail).toContain('<strong>Turnus verstrichen seit 14.10.2026:</strong>');
  });

  it('ohne verstrichenen Turnus kein Hinweis', async () => {
    setze({}, [durchfuehrung({})]);
    const seite = await html(Kontrollmatrix, { kontrolle: 'k1' });
    expect(seite).not.toContain('Turnus verstrichen');
    expect(seite).not.toContain(FORTSETZEN);
  });
});

describe('Turnus ohne planmäßige Durchführung', () => {
  const OHNE_PLAN = 'Ohne planmäßige Durchführung';
  const zusatz = durchfuehrung({ ausserplanmaessig: true, anzeige: 'OHNE_BEFUND' });

  it.each(ANSICHTEN)('nennt Kontrolle, Folge und Fortsetzung: %o', async (sp) => {
    for (const d of [[], [zusatz]]) {
      setze({}, d);
      const seite = await html(Kontrollmatrix, sp);
      expect(seite).toContain(`${OHNE_PLAN} (1)`);
      expect(seite).toContain(FORTSETZEN);
      const detail = await html(Kontrollmatrix, { ...sp, kontrolle: 'k1' });
      expect(detail).toContain(`<strong>${OHNE_PLAN}:</strong>`);
    }
  });

  it('nicht ohne Turnus, vor dem Zeitraum oder bei unvollständigem Plan im Rückblick', async () => {
    const ohne = async () =>
      expect(await html(Kontrollmatrix, { kontrolle: 'k1' })).not.toContain(OHNE_PLAN);
    setze({ frequenz: { turnus: 'KEIN', anlass: true } }, [zusatz]);
    await ohne();
    setze({ planUnvollstaendig: true }, [], true);
    await ohne();
    setze({});
    zustand.ctx['programm'] = { erklaerungsTurnus: 'MONATLICH', wirksamAb: null, wirksamBis: null };
    await ohne();
  });
});

describe('Plan im Rückblick', () => {
  it('unvollständiger Plan steht in Kontrollmatrix und Kalender', async () => {
    setze({ planUnvollstaendig: true }, [], true);
    for (const sp of ANSICHTEN) {
      const seite = await html(Kontrollmatrix, sp);
      expect(seite).toContain('Plan unvollständig (1)');
      expect(seite).toContain(PLAN_TEXT);
    }
    const kalender = await html(Kalender);
    expect(kalender).toContain('Plan unvollständig');
    expect(kalender).toContain(PLAN_TEXT);
    setze({}, [], true);
    expect(await html(Kontrollmatrix)).not.toContain('Plan unvollständig');
    expect(await html(Kalender)).not.toContain('Plan unvollständig');
  });

  it('später entfernte Durchführungen haben im Kalender ein eigenes Zeichen mit Legende', async () => {
    const zeichen = (seite: string) => seite.match(/border:1\.5px dashed/g)?.length ?? 0;
    setze({}, [durchfuehrung({ entfernt: true }), durchfuehrung({ id: 'd2' })], true);
    const seite = await html(Kalender);
    // Einmal in der Matrix, einmal in der Legende.
    expect(zeichen(seite)).toBe(2);
    expect(seite).toContain('nach dem Stichtag entfernt');
    // Ohne Verweis bleibt nur Text: Ein aria-label an einem <span> überginge das Vorleseprogramm.
    expect(seite).toContain(
      '>K-EC-01 September 2026: Geplant, nach dem Stichtag durch eine Neuplanung entfernt</span>',
    );
    // Im Detail der Kontrolle steht der Grund neben der sichtbaren Periode.
    const detail = await html(Kontrollmatrix, { kontrolle: 'k1' });
    expect(detail).toMatch(
      />September 2026<span class="sr-only">, nach dem Stichtag durch eine Neuplanung entfernt<\/span>/,
    );
    // Im aktuellen Stand gibt es sie nicht, also auch keine Legende.
    setze({}, [durchfuehrung({})]);
    expect(zeichen(await html(Kalender))).toBe(0);
  });
});
