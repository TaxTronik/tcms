// Risikovorschläge auf der Profilseite: Jeder offene Vorschlag lässt sich aufnehmen oder
// begründet ablehnen. Der Dialog sendet den angezeigten Profilstand (TS-05), Kernrisiken,
// fehlendes Recht und historische Stände sperren ihn sichtbar mit Grund.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import ProfilSeite from '../app/staff/clients/[id]/tcms/profil/page';
import type { ProfilStandView } from '../server/profil-daten';
import type { DialogProps } from '../test/dialog';

const MANDANT = 'm-demo';
const t = (iso: string) => new Date(`${iso}T00:00:00Z`);
const v = (code: string, entscheidung: string, kern = false) => ({
  code,
  kern,
  entscheidung,
  grund: `weil ${code} (P4)`,
  frage: 'P4',
});
const zustand = vi.hoisted(() => ({
  historisch: false,
  darf: true,
  geplant: false,
  dialoge: [] as DialogProps[],
}));

vi.mock('@/components/tcms/kopf', () => ({ TcmsKopf: () => null }));
vi.mock('@/components/profil/profil-anzeige', () => ({
  ProfilAnzeige: () => null,
  ProfilDiffListe: () => null,
}));
vi.mock('@/components/ui/client', () => ({
  BegruendungsDialog: (p: DialogProps) => {
    zustand.dialoge.push(p);
    return createElement('button', { disabled: p.disabled, title: p.disabledGrund }, p.ausloeser);
  },
}));
vi.mock('@/server/actions/profil', () => ({
  aendereProfil: async () => null,
  lehneVorschlagAb: async () => null,
  nimmVorgeschlagenesRisikoAuf: async () => null,
}));
vi.mock('@/server/setup-daten', () => ({ ladeSetupProgramm: async () => null }));
vi.mock('@/server/seite', () => ({
  NUR_AKTUELL: 'Änderungen nur im aktuellen Stand möglich',
  ladeStaffSeite: async () => ({
    ctx: {
      mandant: { id: MANDANT },
      programm: { version1Am: t('2026-01-01') },
      historisch: zustand.historisch,
      stand: t('2026-10-16'),
      heute: t('2026-10-16'),
      risiken: [],
      ziele: [],
      personen: new Map(),
      mandantPersonen: [],
      teilbereich: null,
    },
    darfBearbeiten: zustand.darf && !zustand.historisch,
    basis: '/tcms',
    standIso: '2026-10-16',
    standFeld: zustand.historisch ? '2026-10-16' : '',
    heuteIso: '2026-10-16',
    mitStand: (h: string) => h,
  }),
}));
vi.mock('@/server/profil-daten', async () => {
  const { leeresProfil } = await import('@tcms/domain');
  const stand = (id: string, ab: string, bis: string | null, gebraucht = false) => {
    const antworten = structuredClone(leeresProfil());
    antworten.p4.gebrauchtware = gebraucht;
    return {
      id,
      antworten,
      gueltigAb: t(ab),
      gueltigBis: bis ? t(bis) : null,
      erstelltVon: null,
      createdAt: t(ab),
    } satisfies ProfilStandView;
  };
  return {
    ladeProfilDaten: async () => ({
      staende: zustand.geplant
        ? [stand('p1', '2026-01-01', '2026-12-01'), stand('p2', '2026-12-01', null, true)]
        : [stand('p1', '2026-01-01', null)],
      vorschlaege: [
        v('EC-UST-13', 'OFFEN'),
        v('EC-VER-01', 'OFFEN', true),
        v('EC-UST-08', 'ABGELEHNT'),
      ],
      risiken: [{ code: 'EC-UST-08', entscheidung: 'ABGELEHNT', ablehnungsgrund: 'Grund' }],
    }),
  };
});

describe('Vorschläge auf der Profilseite', () => {
  const rendere = async () =>
    renderToStaticMarkup(
      await ProfilSeite({
        params: Promise.resolve({ id: MANDANT }),
        searchParams: Promise.resolve({}),
      }),
    );
  const dialog = (code: string) => zustand.dialoge.find((d) => d.felder?.['code'] === code);

  beforeEach(() => {
    Object.assign(zustand, { historisch: false, darf: true, geplant: false, dialoge: [] });
  });

  it('offene Vorschläge: Ablehnen mit Begründung und dem angezeigten Profilstand', async () => {
    const html = await rendere();
    expect(html).toContain('id="vorschlaege"');
    expect(zustand.dialoge).toHaveLength(2);
    expect(dialog('EC-UST-13')).toMatchObject({
      felder: { mandantId: MANDANT, profilStandId: 'p1', code: 'EC-UST-13', stand: '' },
      min: 30,
      disabled: false,
    });
    // Schon entschieden: kein zweites Ablehnen, aber weiterhin aufnehmen.
    expect(dialog('EC-UST-08')).toBeUndefined();
    expect(html).toContain('Doch aufnehmen');
  });

  it('Kernrisiken sind gesperrt und sagen, warum', async () => {
    await rendere();
    expect(dialog('EC-VER-01')).toMatchObject({
      disabled: true,
      disabledGrund: 'Kernrisiken sind immer aktiv und lassen sich nicht ablehnen',
    });
  });

  it('im historischen Stand und ohne Recht gesperrt', async () => {
    zustand.historisch = true;
    await rendere();
    expect(dialog('EC-UST-13')).toMatchObject({
      disabled: true,
      disabledGrund: 'Änderungen nur im aktuellen Stand möglich',
      felder: { stand: '2026-10-16' },
    });
    Object.assign(zustand, { historisch: false, darf: false, dialoge: [] });
    await rendere();
    expect(dialog('EC-UST-13')).toMatchObject({
      disabled: true,
      disabledGrund: 'Dieser Schritt ist zuständigen Personen vorbehalten.',
    });
  });

  it('im Voraus erfasster Stand: Ablehnen nennt diesen Stand', async () => {
    zustand.geplant = true;
    await rendere();
    expect(dialog('EC-UST-14')).toMatchObject({ felder: { profilStandId: 'p2' } });
    expect(dialog('EC-UST-13')).toMatchObject({ felder: { profilStandId: 'p1' } });
  });
});
