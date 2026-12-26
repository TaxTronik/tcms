// Lücke „Abschnitt der CMS-Beschreibung leer" im Kontext (DB_TESTS=1, eigener
// Tenant): Texte dürfen unsichtbare Zeichen enthalten, füllen damit aber keinen
// Abschnitt.
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  ladeBeschreibung,
  legeBeschreibungsversionAn,
  speichereBeschreibungsabschnitt,
} from '../bereiche/programm-beschreibung/beschreibung';
import { akteureVon, legeProgrammAn, rufe } from '../bereiche/risiken-kontrollen/__tests__/fixture';
import { ladeKontext } from './tcms-kontext';

it.skipIf(process.env['DB_TESTS'] !== '1')(
  'ein Abschnitt nur aus unsichtbaren Zeichen bleibt eine Lücke',
  async () => {
    const p = await legeProgrammAn(randomUUID());
    const { hb } = akteureVon(p);
    const { mandantId } = p;
    const { versionId } = await rufe(hb, (ctx) => legeBeschreibungsversionAn(ctx, { mandantId }));
    const luecken = async (text: string) => {
      await rufe(hb, async (ctx) => {
        const { versionen } = await ladeBeschreibung(ctx, { mandantId });
        const v = versionen.find((x) => x.id === versionId)!;
        await speichereBeschreibungsabschnitt(ctx, {
          mandantId,
          versionId,
          key: 'kultur',
          bloecke: [{ typ: 'text', text }],
          bisher: v.abschnittMerkmale!.find((x) => x.key === 'kultur')!.sha256,
        });
      });
      const k = await rufe(hb, (ctx) => ladeKontext(ctx, { mandantId }));
      return k.grundelemente.find((g) => g.key === 'kultur')!.luecken;
    };
    const LEER = 'Abschnitt der CMS-Beschreibung leer';
    expect(await luecken(' \u200b\n\u2800 ')).toContain(LEER);
    expect(await luecken('Die Leitung bekennt sich zu den Zielen.')).not.toContain(LEER);
  },
  60_000,
);
