import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// Rollen am Mandanten sind nicht versioniert: Im historischen Stand stehen sie
// auf der Seite Kommunikation ausdrücklich als heutige Rollen.

const zustand = vi.hoisted(() => ({ historisch: false }));
const jana = {
  id: 'gv',
  name: 'Jana Beispiel',
  mandantRolle: 'GESETZLICHER_VERTRETER',
  kanzleiRolle: null,
  funktion: null,
};
vi.mock('@/components/tcms/kopf', () => ({ TcmsKopf: () => null }));
vi.mock('@/components/ui/client', () => ({ AktionsForm: () => null, SubmitButton: () => null }));
vi.mock('@/components/feststellungen/dialog', () => ({ FormDialog: () => null }));
vi.mock('@/server/actions/ziele', () => ({ zieleFreigabeAnfordern: null }));
vi.mock('@/server/aktion', () => ({ KEIN_RECHT: 'vorbehalten' }));
vi.mock('@/server/kommunikation-daten', () => ({
  ladeFreigaben: async () =>
    ['ZIELE', 'KENNTNISNAHME'].map((art) => ({
      id: art,
      art,
      titel: art,
      status: 'OFFEN',
      empfaengerId: 'gv',
      angefordertVon: null,
      angefordertAm: new Date('2026-09-01T09:00:00Z'),
      erledigtAm: null,
      codeAblauf: null,
      anmerkung: null,
    })),
}));
vi.mock('@/server/seite', () => ({
  NUR_AKTUELL: 'nur aktuell',
  ladeStaffSeite: async () => ({
    ctx: {
      programm: {},
      historisch: zustand.historisch,
      stand: new Date('2026-09-15T00:00:00Z'),
      mandant: { id: 'demo' },
      beschreibungen: [],
      kontrollen: [],
      ereignisse: [],
      ziele: [],
      personen: new Map([['gv', jana]]),
      mandantPersonen: [jana],
      kontaktRollen: [{ kontaktId: 'gv', rolle: 'GESETZLICHER_VERTRETER' }],
    },
    basis: '/staff/clients/demo/tcms',
    mitStand: (href: string) => href,
    darfBearbeiten: true,
    standIso: '2026-09-15',
    standFeld: '',
  }),
}));

const { default: Kommunikation } = await import(
  '../app/staff/clients/[id]/tcms/kommunikation/page'
);
const seite = async (historisch: boolean) => {
  zustand.historisch = historisch;
  return renderToStaticMarkup(
    await Kommunikation({
      params: Promise.resolve({ id: 'demo' }),
      searchParams: Promise.resolve({}),
    }),
  );
};

describe('Rollen auf der Seite Kommunikation', () => {
  it('nennt sie im historischen Stand als heutige Rollen', async () => {
    const html = await seite(true);
    expect(html).toContain('>Rolle heute</th>');
    expect(html).toContain('Meldeberechtigt (heutige Rollen):');
    expect(html).toContain('heute: Gesetzliche Vertretung');
  });

  it('ohne Zusatz im aktuellen Stand', async () => {
    const html = await seite(false);
    expect(html).toContain('>Rolle</th>');
    expect(html).toContain('Gesetzliche Vertretung');
    expect(html).not.toContain('heute');
  });
});
