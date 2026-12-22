import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormDialogProps } from '../test/dialog';

// Triage-Panel des Ereigniseingangs: Eine ohne Neubewertung erledigte
// Risikofolge ersetzt die zweite Person nicht (Dienst `hindernisEreignis`).
// Das Panel zeigt sie und folgt für Abschließen und Verwerfen den
// Rechte-Kennzeichen des Dienstes statt einer eigenen Rechnung.

const zustand = vi.hoisted(() => ({
  historisch: false,
  detail: {} as Record<string, unknown>,
  dialoge: [] as FormDialogProps[],
}));
vi.mock('@/components/tcms/kopf', () => ({ TcmsKopf: () => null }));
vi.mock('@/components/ui/client', () => ({
  AktionsForm: (p: { children: ReactNode }) => p.children,
  SubmitButton: (p: { children: ReactNode; disabled?: boolean }) =>
    `[${p.disabled ? 'gesperrt' : 'frei'}:${String(p.children)}]`,
}));
vi.mock('@/components/feststellungen/dialog', () => ({
  FormDialog: (p: FormDialogProps) => {
    zustand.dialoge.push(p);
    return null;
  },
  Gesperrt: (p: { grund: string | null; children: ReactNode }) => [p.grund, p.children],
}));
vi.mock('@/server/actions/ereignisse', () => ({
  beantrageEreignisVerwerfen: null,
  bestaetigeEreignisVerwerfen: null,
  erfasseEreignis: null,
  erledigeFolge: null,
  fuegeFolgeHinzu: null,
  legeFolgenAn: null,
  lehneEreignisVerwerfenAb: null,
  nehmeInPruefung: null,
  schliesseEreignisAb: null,
  verwerfeFolge: null,
}));
vi.mock('@/server/aktion', () => ({ KEIN_RECHT: 'vorbehalten' }));
vi.mock('@/server/ereignisse-daten', () => ({
  FOLGE_STATUS_BADGE: {},
  FOLGE_STATUS_LABEL: { ERLEDIGT: 'erledigt', VERWORFEN: 'verworfen', ANGELEGT: 'angelegt' },
  typInfo: () => ({ code: 'T-05', titel: 'Typ', icon: 'Bell', ton: 'brand' }),
  ladeEreignisDetail: async () => zustand.detail,
}));
vi.mock('@/server/seite', () => ({
  NUR_AKTUELL: 'nur aktuell',
  ladeStaffSeite: async () => ({
    ctx: {
      programm: {},
      historisch: zustand.historisch,
      heute: new Date('2026-10-16T00:00:00Z'),
      stand: new Date('2026-10-16T00:00:00Z'),
      mandant: { id: 'demo' },
      personen: new Map(),
      mandantPersonen: [],
      feststellungen: [],
      kontrollen: [],
      risiken: [
        { id: 'r1', code: 'EC-UST-02', titel: 'Steuersatz', netto: 'HOCH', neuBewerten: true },
      ],
      ereignisse: [
        {
          id: 'e1',
          nummer: '2026-T-0001',
          typ: 'T-05',
          titel: 'Neue Warengruppe',
          beschreibung: '',
          quelle: 'MANUELL',
          status: 'IN_TRIAGE',
          gemeldetVon: null,
          gemeldetAm: new Date('2026-10-12T09:00:00Z'),
          ereignisDatum: new Date('2026-10-12T00:00:00Z'),
          triagiertVon: null,
          triagiertAm: null,
          folgen: [],
        },
      ],
    },
    basis: '/staff/clients/demo/tcms',
    mitStand: (href: string) => href,
    darfBearbeiten: true,
    standIso: '2026-10-16',
    heuteIso: '2026-10-16',
    nutzer: { id: 'p1' },
  }),
}));

const { default: Ereigniseingang } = await import('../app/staff/clients/[id]/tcms/ereignisse/page');

const erlaubt = { erlaubt: true, verweigerung: null };
const nein = { erlaubt: false, verweigerung: null };
const folge = (ueber: Record<string, unknown>) => ({
  id: 'f1',
  art: 'RISIKO_NEU_BEWERTEN',
  artLabel: 'Risiko neu bewerten',
  ziel: 'EC-UST-02',
  text: 'Steuersatzrisiko ansehen',
  zustaendig: null,
  frist: null,
  status: 'ERLEDIGT',
  erledigtAm: new Date('2026-10-15T09:00:00Z'),
  objektId: 'r1',
  neubewertet: false,
  durchfuehrung: null,
  feststellung: null,
  verwerfen: null,
  angelegt: null,
  ...ueber,
});
const setze = (folgen: unknown[], abschliessen = nein, beantragen = erlaubt) => {
  zustand.dialoge = [];
  zustand.historisch = false;
  zustand.detail = {
    id: 'e1',
    rechte: { abschliessen, verwerfen: { beantragen, bestaetigen: nein } },
    folgen,
    anlagen: [],
    meldung: null,
    verwerfenAntrag: null,
    verwerfen: null,
    verlauf: [],
  };
};
const seite = async () =>
  renderToStaticMarkup(
    await Ereigniseingang({
      params: Promise.resolve({ id: 'demo' }),
      searchParams: Promise.resolve({}),
    }),
  );
const verwerfen = () => zustand.dialoge.find((d) => d.titel === 'Ereignis 2026-T-0001 verwerfen')!;

describe('Abschluss eines Ereignisses', () => {
  beforeEach(() => setze([folge({}), folge({ id: 'f2', status: 'VERWORFEN', neubewertet: null })]));

  it('zeigt die Risikofolge ohne Neubewertung und den Weg über die zweite Person', async () => {
    const html = await seite();
    expect(html).toContain('ohne dokumentierte Neubewertung');
    expect(html).toContain('<strong>Zweite Person nötig:</strong>');
    expect(html).toContain('[gesperrt:Ereignis abschließen]');
    // Der Dienst lässt das Verwerfen zu, also auch die Oberfläche.
    expect(verwerfen()).toMatchObject({ disabled: false });
  });

  it('mit Neubewertung: abschließen möglich, verwerfen mit Grund gesperrt', async () => {
    setze([folge({ neubewertet: true, objektId: 'stand2' })], erlaubt, nein);
    const html = await seite();
    expect(html).not.toContain('ohne dokumentierte Neubewertung');
    expect(html).not.toContain('Zweite Person nötig');
    expect(html).toContain('[frei:Ereignis abschließen]');
    expect(verwerfen()).toMatchObject({
      disabled: true,
      disabledGrund: expect.stringContaining('Folgen sind bereits angelegt'),
    });
  });

  it('nur verworfene und wirkungslose Folgen: nennt den fehlenden Nachweis', async () => {
    setze([
      folge({ art: 'HINWEIS', artLabel: 'Hinweis', ziel: null, objektId: null, neubewertet: null }),
      folge({ id: 'f2', status: 'VERWORFEN', neubewertet: null }),
    ]);
    const html = await seite();
    expect(html).toContain('<strong>Zweite Person nötig:</strong>');
    expect(html).not.toContain('ohne dokumentierte Neubewertung');
  });

  it('offene Folgen: kein Hinweis auf die zweite Person', async () => {
    setze([folge({ status: 'ANGELEGT', neubewertet: null })], nein, nein);
    const html = await seite();
    expect(html).not.toContain('Zweite Person nötig');
    expect(html).toContain('Erst wenn jede Folge erledigt oder begründet verworfen ist');
  });
});

describe('Markierung „neu bewerten" am betroffenen Risiko', () => {
  it('ist im historischen Stand als heutiger Wert gekennzeichnet', async () => {
    setze([folge({ neubewertet: true })], nein, nein);
    expect(await seite()).toContain('>neu bewerten</span>');
    zustand.historisch = true;
    const html = await seite();
    expect(html).toContain('>heute: neu bewerten</span>');
    expect(html).not.toContain('>neu bewerten</span>');
  });
});
