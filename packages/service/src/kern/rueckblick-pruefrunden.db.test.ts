// =============================================================================
// Rückblick auf Prüfrunden einer Durchführung gegen PostgreSQL (DB_TESTS=1, eigener
// Tenant): Einreichung, Bestätigung und Zurückweisung überschreiben an der Zeile die
// vorige Runde. Kontext, Kontrolldetail und Durchführungsdetail zeigen zu jedem
// früheren Tag, was an diesem Tag galt.
// =============================================================================

import { beforeAll, describe, expect, it } from 'vitest';
import type { Akteur } from '@tcms/contract';
import { ladeDurchfuehrung } from '../bereiche/durchfuehrung/lesen';
import * as D from '../bereiche/durchfuehrung/operationen';
import { gibFrei, speichere, verweis } from '../bereiche/durchfuehrung/testfall';
import { kontakt } from '../bereiche/programm-beschreibung/testwelt';
import {
  btVon,
  durchfuehrungId,
  hbVon,
  im,
  kontext,
  kontrolleVon,
  leitungVon,
  richteEin,
  type Ablauf,
} from '../bereiche/risiken-kontrollen/__tests__/ablauf';
import { BEGRUENDUNG } from '../bereiche/risiken-kontrollen/__tests__/fixture';
import { ladeKontrolle } from '../bereiche/risiken-kontrollen/lesen';
import { am } from './rueckblick-testhilfe';

const AKTIV = process.env['DB_TESTS'] === '1';

describe.skipIf(!AKTIV)('Rückblick: Prüfrunden einer Durchführung', () => {
  let w: Ablauf;
  /** Fachliche und Audit-Zeit gemeinsam stellen. */
  const um = <T>(tag: string, fn: () => Promise<T>) => {
    const iso = `${tag}T09:00:00Z`;
    return am(iso, () => {
      w.stelle(iso);
      return fn();
    });
  };

  beforeAll(async () => {
    w = await am('2026-01-10T09:00:00Z', () =>
      richteEin({ am: '2026-01-10', stichtag: '2026-01-31', ab: '2026-02-01', bis: '2026-12-31' }),
    );
  }, 60_000);

  /** Durchführende Person, Vertretung und eine dritte Person der Kanzlei zur Gegenzeichnung. */
  const beteiligte = async (code: string) => {
    const s = (await kontrolleVon(w, code)).staende[0]!;
    const staff = new Map<string, Akteur>([
      [w.bt, btVon(w)],
      [w.hb, hbVon(w)],
      [w.dritte, leitungVon(w)],
    ]);
    const von = (id: string) => staff.get(id) ?? kontakt(w, id, w.mandant);
    const ids = [s.durchfuehrendId!, s.vertretungId!];
    const frei = [w.bt, w.dritte].find((id) => !ids.includes(id))!;
    return { erste: von(ids[0]!), zweite: von(ids[1]!), pruefer: von(frei), stand: s };
  };

  /** Führt die Schritte an ihren Tagen aus und vergleicht danach jeden Tag mit dem Rückblick. */
  const pruefe = async (
    code: string,
    label: string,
    schritte: (h: {
      p: Awaited<ReturnType<typeof beteiligte>>;
      ziel: { mandantId: string; durchfuehrungId: string };
      reicheEin: (a: Akteur) => Promise<unknown>;
      weiseZurueck: () => Promise<unknown>;
      bestaetige: (a: Akteur) => Promise<unknown>;
    }) => [string, () => Promise<unknown>][],
    danach: string,
  ) => {
    const p = await beteiligte(code);
    const ziel = { mandantId: w.mandant, durchfuehrungId: await durchfuehrungId(w, code, label) };
    const { kontrolleId } = p.stand;
    const reicheEin = async (a: Akteur) => {
      await im(w, a, (ctx) =>
        speichere(ctx, {
          ...ziel,
          schritte: (p.stand.schritte as unknown[]).map(() => ({ erledigt: true, kommentar: '' })),
          werte: (p.stand.kennzahlen as unknown as { key: string; differenzAus?: unknown }[]).map(
            (k) => ({
              key: k.key,
              wert: k.differenzAus ? null : 100,
              bemerkung: 'geprüft',
              erklaert: true,
            }),
          ),
          ergebnis: 'OHNE_BEFUND',
          ergebnisKommentar: null,
        }),
      );
      const { inhalt } = await im(w, btVon(w), (ctx) => ladeDurchfuehrung(ctx, ziel));
      return im(w, a, (ctx) => D.reicheDurchfuehrungEin(ctx, { ...ziel, bisher: inhalt }));
    };
    const weiseZurueck = () =>
      im(w, p.pruefer, (ctx) =>
        D.weiseDurchfuehrungZurueck(ctx, { ...ziel, begruendung: BEGRUENDUNG }),
      );
    const bestaetige = async (a: Akteur) => {
      const { fassung } = await im(w, btVon(w), (ctx) => ladeDurchfuehrung(ctx, ziel));
      return im(w, a, (ctx) => D.bestaetigeDurchfuehrung(ctx, { ...ziel, bisher: fassung }));
    };
    const sicht = async (stand?: string) => {
      const k = await kontext(w, stand);
      const [kd, dd] = await im(w, btVon(w), async (ctx) => [
        await ladeKontrolle(ctx, { mandantId: w.mandant, kontrolleId, stand }),
        await ladeDurchfuehrung(ctx, { ...ziel, stand }),
      ]);
      const kurz = (d: {
        anzeige: string;
        durchgefuehrtVon: string | null;
        mandantBestaetigtVon: string | null;
        eingereichtAm: Date | string | null;
      }) => [
        d.anzeige,
        d.durchgefuehrtVon,
        d.mandantBestaetigtVon,
        d.eingereichtAm && new Date(d.eingereichtAm).toISOString(),
      ];
      const { ueberfaellig, ohneGegenzeichnung } = k.zeitraum!;
      return {
        kontext: kurz(k.durchfuehrungen.find((d) => d.id === ziel.durchfuehrungId)!),
        kontrolle: kurz(kd.durchfuehrungen.find((d) => d.id === ziel.durchfuehrungId)!),
        detail: kurz(dd),
        nachweise: dd.nachweise.map((n) => n.gesperrt),
        betrieb: k.kontrollen.find((x) => x.id === kontrolleId)!.betrieb,
        zeitraum: [ueberfaellig, ohneGegenzeichnung],
      };
    };
    const damals: [string, Awaited<ReturnType<typeof sicht>>][] = [];
    for (const [tag, schritt] of schritte({ p, ziel, reicheEin, weiseZurueck, bestaetige })) {
      await um(tag, schritt);
      const s = await um(tag, () => sicht());
      // Alle Lesepfade nennen schon am Tag selbst dasselbe.
      expect([s.kontrolle, s.detail]).toEqual([s.kontext, s.kontext]);
      damals.push([tag, s]);
    }
    const rueck: typeof damals = [];
    for (const [tag] of damals) rueck.push([tag, await um(danach, () => sicht(tag))]);
    expect(rueck).toEqual(damals);
    return damals.map(([, s]) => s.kontext[0]);
  };

  it('mehrere Einreichungen durch verschiedene Personen, danach entfallen', async () => {
    const anzeigen = await pruefe(
      'K-EC-01',
      'Februar 2026',
      ({ p, ziel, reicheEin, weiseZurueck }) => [
        [
          '2026-03-03',
          async () => {
            await im(w, p.erste, (ctx) => D.beginneDurchfuehrung(ctx, ziel));
            await im(w, p.erste, (ctx) => D.haengeNachweisAn(ctx, { ...ziel, verweis: verweis() }));
          },
        ],
        ['2026-03-05', () => reicheEin(p.zweite)],
        ['2026-03-09', weiseZurueck],
        ['2026-03-11', () => reicheEin(p.erste)],
        ['2026-03-26', weiseZurueck],
        ['2026-03-30', () => reicheEin(p.zweite)],
        ['2026-04-02', weiseZurueck],
        [
          '2026-04-07',
          async () => {
            await im(w, hbVon(w), (ctx) =>
              D.beantrageEntfallen(ctx, { ...ziel, begruendung: BEGRUENDUNG }),
            );
            await im(w, btVon(w), (ctx) => gibFrei(ctx, ziel));
          },
        ],
      ],
      '2026-05-04',
    );
    expect(anzeigen).toEqual([
      'IN_DURCHFUEHRUNG',
      'ZUR_GEGENZEICHNUNG',
      'ZURUECKGEWIESEN',
      'ZUR_GEGENZEICHNUNG',
      'UEBERFAELLIG',
      'ZUR_GEGENZEICHNUNG',
      'UEBERFAELLIG',
      'ENTFALLEN',
    ]);
  }, 60_000);

  it('Bestätigung beim Mandanten gilt für ihre Prüfrunde', async () => {
    await pruefe(
      'K-EC-23',
      'Q1 2026',
      ({ p, ziel, reicheEin, weiseZurueck, bestaetige }) => [
        [
          '2026-04-08',
          async () => {
            await im(w, p.erste, (ctx) => D.haengeNachweisAn(ctx, { ...ziel, verweis: verweis() }));
            await reicheEin(p.erste);
          },
        ],
        ['2026-04-09', () => bestaetige(p.zweite)],
        ['2026-04-13', weiseZurueck],
        ['2026-04-15', () => reicheEin(p.erste)],
        ['2026-04-16', () => bestaetige(p.zweite)],
      ],
      '2026-05-04',
    );
  }, 60_000);
});
