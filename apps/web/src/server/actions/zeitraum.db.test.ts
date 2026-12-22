// =============================================================================
// Wirksamkeitszeitraum fortsetzen über die Demo (DB_TESTS=1, geseedete
// Wegwerf-Datenbank): Die Programmübersicht zeigt das verstrichene Ende und
// öffnet den Dialog mit dem gesehenen Ende; die Action setzt ab genau diesem
// Ende fort. Beispiel Elektronik (Ende 31.12.2025) wird je Lauf um drei Jahre verlängert,
// weitere Läufe setzen dort fort.
// =============================================================================

import { randomBytes } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { DEMO_IDS, DEMO_TENANT_ID } from '@tcms/db/demo';
import { mitTenant } from '@tcms/db';
import { isoDatum } from '@tcms/domain';
import type { FormDialogProps } from '../../test/dialog';

const AKTIV = process.env['DB_TESTS'] === '1';

class Umleitung extends Error {
  constructor(readonly ziel: string) {
    super(`Umleitung nach ${ziel}`);
  }
}
const t = vi.hoisted(() => ({ sitzung: '', dialoge: [] as FormDialogProps[] }));
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => (t.sitzung ? { value: t.sitzung } : undefined),
    set: () => undefined,
    delete: () => undefined,
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/navigation', () => ({
  redirect: (ziel: string) => {
    throw new Umleitung(ziel);
  },
  notFound: () => {
    throw new Umleitung('404');
  },
}));
vi.mock('@/components/tcms/kopf', () => ({ TcmsKopf: () => null }));
vi.mock('@/components/ui/heatmap', () => ({ RiskHeatmap: () => null }));
// Felder und Sperre des Dialogs, wie die Seite sie übergibt (gerendert erst nach dem Öffnen).
vi.mock('@/components/feststellungen/dialog', () => ({
  FormDialog: (p: FormDialogProps) => {
    t.dialoge.push(p);
    return p.children;
  },
}));

const { erzeugeCookie } = await import('../sitzung-regeln');
const { setzeZeitraumFort } = await import('./zeitraum');
const { default: Cockpit } = await import('../../app/staff/clients/[id]/tcms/page');

const M = DEMO_IDS.elektronik;
const als = (personId: string) => {
  t.sitzung = erzeugeCookie(personId);
};
const form = (felder: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(felder)) fd.set(k, v);
  return fd;
};
const seite = async (sp: Record<string, string> = {}, mandantId: string = M) => {
  t.dialoge = [];
  const html = renderToStaticMarkup(
    await Cockpit({
      params: Promise.resolve({ id: mandantId }),
      searchParams: Promise.resolve(sp),
    }),
  );
  return { html, dialog: t.dialoge[0]! };
};
const attribut = (html: string, name: string) =>
  new RegExp(`<input[^>]*name="wirksamBis"[^>]*>`).exec(html)![0].match(`${name}="([^"]*)"`)?.[1];

describe.skipIf(!AKTIV)('Demo: Wirksamkeitszeitraum fortsetzen', () => {
  beforeAll(() => {
    process.env['SESSION_SECRET'] ??= randomBytes(32).toString('hex');
  });

  it('historischer Stand und fehlendes Recht: gesperrt mit Grund', async () => {
    als(DEMO_IDS.anna);
    const historisch = (await seite({ stand: '2025-11-15' })).dialog;
    expect(historisch).toMatchObject({
      disabled: true,
      disabledGrund: 'Änderungen nur im aktuellen Stand möglich',
      felder: { bisher: '2025-12-31', stand: '2025-11-15' },
    });
    expect(
      await setzeZeitraumFort(null, form({ ...historisch.felder!, wirksamBis: '2026-12-31' })),
    ).toEqual({ fehler: 'Änderungen nur im aktuellen Stand möglich' });

    // Thomas Probe liest Beispiel Outdoor, ist dort aber nicht zuständig.
    als(DEMO_IDS.thomas);
    const fremd = (await seite({}, DEMO_IDS.outdoor)).dialog;
    const grund = 'Dieser Schritt ist zuständigen Personen vorbehalten.';
    expect(fremd).toMatchObject({ disabled: true, disabledGrund: grund });
    const ende = fremd.felder!['bisher']!;
    expect(
      await setzeZeitraumFort(null, form({ ...fremd.felder!, wirksamBis: `2027${ende.slice(4)}` })),
    ).toEqual({ fehler: grund });
  });

  it('setzt vom gesehenen Ende aus fort; die alte Seite trifft danach auf einen Konflikt', async () => {
    als(DEMO_IDS.anna);
    const { html, dialog } = await seite();
    const bisher = isoDatum(
      (await mitTenant(DEMO_TENANT_ID, (tx) =>
        tx.tcmsProgramm.findFirstOrThrow({ where: { mandantId: M } }),
      ))!.wirksamBis!,
    );
    if (bisher === '2025-12-31') {
      expect(html).toContain('Der Wirksamkeitszeitraum endete am 31.12.2025.');
    }
    expect(dialog).toMatchObject({
      disabled: false,
      felder: { mandantId: M, bisher, stand: '' },
    });
    expect(html).toContain('höchstens drei Jahre');
    expect(attribut(html, 'value')! > bisher).toBe(true);
    // Spätestes erlaubtes Ende: Der Seed hat Beispiel Elektronik schon bis Ende 2026 geplant.
    const neu = attribut(html, 'max')!;
    const felder = { ...dialog.felder!, wirksamBis: neu };

    // Grenzen: nicht vor dem bisherigen Ende, nicht weiter als drei Jahre.
    expect(await setzeZeitraumFort(null, form({ ...felder, wirksamBis: bisher }))).toMatchObject({
      fehler: expect.stringContaining('nach dem bisherigen'),
    });
    expect(
      await setzeZeitraumFort(null, form({ ...felder, wirksamBis: '2099-12-31' })),
    ).toMatchObject({ fehler: expect.stringContaining('höchstens drei Jahre') });
    expect(await setzeZeitraumFort(null, form({ ...felder, wirksamBis: '' }))).toEqual({
      fehler: 'Bitte ein neues Ende als Datum angeben.',
    });

    const ziel = await setzeZeitraumFort(null, form(felder)).then(
      () => '',
      (e: unknown) => (e as Umleitung).ziel,
    );
    expect(ziel).toMatch(
      new RegExp(
        `^/staff/clients/${M}/tcms\\?fortgesetzt=${neu}&kontrollen=\\d+&durchfuehrungen=[1-9]\\d*#wirksamkeitszeitraum$`,
      ),
    );
    expect((await setzeZeitraumFort(null, form(felder)))?.fehler).toContain('endet inzwischen');

    const sp = Object.fromEntries(new URL(ziel, 'http://x').searchParams);
    const danach = await seite(sp);
    expect(danach.dialog.felder?.['bisher']).toBe(neu);
    expect(danach.html).toContain('Durchführungen geplant');
  });
});
