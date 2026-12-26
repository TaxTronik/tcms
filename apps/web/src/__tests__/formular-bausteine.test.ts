// Gemeinsame Formularbausteine der Demo (components/ui): Absenden ohne Zurücksetzen, geladener Stand,
// Zeichenzähler, Ablagefläche und Dialogebene. Ohne DOM: Die Regeln sind reine Funktionen, das Markup
// prüft renderToStaticMarkup.
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  AktionsForm,
  GeladenerStand,
  sendeFormular,
  standFolge,
  type AbsendeEreignis,
} from '../components/ui/formular';
import { uebernimmDateien } from '../components/ui/ablage';
import { DetailDrawer, DialogFormular } from '../components/ui/dialog';
import { textLage, zaehlerText } from '../components/ui/text';
import { ZaehlerFeld } from '../components/ui/textfeld';
import { SetupForm } from '../components/setup/setup-form';

vi.mock('next/navigation', () => ({
  usePathname: () => '/staff',
  useRouter: () => ({ push: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));
// Dialoge hängen per Portal am <body>; hier steht ihr Inhalt an Ort und Stelle.
vi.mock('react-dom', async (original) => ({
  ...(await original<typeof import('react-dom')>()),
  createPortal: (inhalt: ReactNode) => inhalt,
}));
vi.stubGlobal('document', {});

const html = (knoten: ReactNode) => renderToStaticMarkup(knoten);
const ZWSP = '\u200b';

describe('sendeFormular: absenden ohne Zurücksetzen (Befunde 32, 34, 35)', () => {
  function ereignis(o: { ziel?: object; absender?: object } = {}) {
    const formular = {};
    const preventDefault = vi.fn();
    const e: AbsendeEreignis = {
      target: o.ziel ?? formular,
      currentTarget: formular,
      nativeEvent: { submitter: o.absender },
      preventDefault,
    };
    return { e, preventDefault };
  }

  it('verhindert das eigene Absenden des Browsers und reicht den Absendeknopf weiter', () => {
    const absender = { name: 'ziel', value: 'weiter' };
    const { e, preventDefault } = ereignis({ absender });
    const senden = vi.fn();
    const laeuft = { current: false };
    sendeFormular(e, { laeuft, senden });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(senden).toHaveBeenCalledExactlyOnceWith(absender);
    expect(laeuft.current).toBe(true);
  });

  it('Doppelklick: während einer Übermittlung wird nicht noch einmal gesendet', () => {
    const { e, preventDefault } = ereignis();
    const senden = vi.fn();
    const laeuft = { current: false };
    sendeFormular(e, { laeuft, senden });
    sendeFormular(e, { laeuft, senden });
    expect(senden).toHaveBeenCalledOnce();
    // Auch das zweite Absenden darf nicht beim Browser landen (React setzte sonst zurück).
    expect(preventDefault).toHaveBeenCalledTimes(2);
  });

  it('ein Dialog im React-Baum darunter sendet das umgebende Formular nicht mit', () => {
    const { e, preventDefault } = ereignis({ ziel: {} });
    const senden = vi.fn();
    const laeuft = { current: false };
    sendeFormular(e, { laeuft, senden });
    expect(senden).not.toHaveBeenCalled();
    expect(preventDefault).not.toHaveBeenCalled();
    expect(laeuft.current).toBe(false);
  });

  it('abgelehnte Rückfrage: nichts gesendet, danach wieder absendbar', () => {
    const { e } = ereignis();
    const senden = vi.fn();
    const laeuft = { current: false };
    sendeFormular(e, { laeuft, vorher: () => false, senden });
    expect(senden).not.toHaveBeenCalled();
    sendeFormular(e, { laeuft, vorher: () => true, senden });
    expect(senden).toHaveBeenCalledOnce();
  });
});

describe('Geladener Stand: Felder und Merkmal gemeinsam (TS-05)', () => {
  it.each([
    ['a', 'a', false, 'gleich'],
    ['a', 'a', true, 'gleich'],
    ['a', 'b', false, 'uebernehmen'],
    ['a', 'b', true, 'halten'],
  ] as const)('gehalten %s, geladen %s, eingegeben %s → %s', (gehalten, geladen, ein, folge) => {
    expect(standFolge(gehalten, geladen, ein)).toBe(folge);
  });

  it('zeigt anfangs Feld und Merkmal des geladenen Stands ohne Hinweis', () => {
    const markup = html(
      createElement(AktionsForm, {
        action: async () => null,
        children: createElement(GeladenerStand, {
          stand: 'a',
          children: createElement('input', { type: 'hidden', name: 'bisher', value: 'a' }),
        }),
      }),
    );
    expect(markup).toContain('<input type="hidden" name="bisher" value="a"/>');
    expect(markup).not.toContain('role="status"');
  });
});

describe('Zeichenzähler (Befund 58)', () => {
  it('zählt zur Mindestlänge nur sichtbare Zeichen', () => {
    expect(textLage('a'.repeat(30), 30, 4000).ok).toBe(true);
    for (const text of [
      ZWSP.repeat(60),
      '\u2800'.repeat(60),
      `a${ZWSP.repeat(28)}b`,
      ' '.repeat(40),
    ])
      expect(textLage(text, 30, 4000)).toMatchObject({ zuKurz: true, ok: false });
  });

  it('meldet Überlänge mit der Zahl der überzähligen Zeichen', () => {
    const lage = textLage('a'.repeat(4434), 30, 4000);
    expect(lage).toMatchObject({ zuLang: true, ok: false });
    expect(zaehlerText(lage, 30, 4000)).toBe('4.434 von höchstens 4.000 Zeichen – 434 zu viel');
    expect(textLage('a'.repeat(4000), 30, 4000).ok).toBe(true);
    // Der Vertrag misst den getrimmten Text.
    expect(textLage(` ${'a'.repeat(4000)}\n`, 30, 4000).ok).toBe(true);
  });

  it('nennt erst die Mindestlänge, danach die Obergrenze', () => {
    expect(zaehlerText(textLage('kurz', 30, 4000), 30, 4000)).toBe('4 von mindestens 30 Zeichen');
    expect(zaehlerText(textLage('a'.repeat(54), 30, 4000), 30, 4000)).toBe(
      '54 von höchstens 4.000 Zeichen',
    );
  });

  it('das Feld behält überlangen Text vollständig und verweist auf den Zähler', () => {
    const wert = 'a'.repeat(40);
    const feld = html(
      createElement(ZaehlerFeld, { id: 'b', wert, onChange: () => undefined, min: 5, max: 30 }),
    );
    expect(feld).toContain(wert);
    expect(feld).not.toMatch(/maxlength/i);
    expect(feld).toMatch(/aria-invalid="true" aria-describedby="b-zaehler"/);
    expect(feld).toContain('40 von höchstens 30 Zeichen – 10 zu viel');
  });
});

describe('Ablagefläche (Befund 59)', () => {
  const dateien = (...namen: string[]) =>
    Object.assign(namen.map((n) => new File(['x'], n))) as unknown as FileList;

  it('übernimmt abgelegte Dateien ins Dateifeld selbst', () => {
    const files = dateien('vertrag.pdf');
    const feld = { files: null as FileList | null };
    const preventDefault = vi.fn();
    const r = uebernimmDateien({ preventDefault, dataTransfer: { files } }, feld, false);
    expect(feld.files).toBe(files);
    expect(r?.map((f) => f.name)).toEqual(['vertrag.pdf']);
    expect(preventDefault).toHaveBeenCalledOnce();
  });

  it('gesperrt oder ohne Dateien ändert sich nichts, die Seite bleibt trotzdem stehen', () => {
    const vorher = dateien('alt.pdf');
    for (const [files, gesperrt] of [
      [dateien('neu.pdf'), true],
      [dateien(), false],
    ] as const) {
      const feld = { files: vorher };
      const preventDefault = vi.fn();
      expect(uebernimmDateien({ preventDefault, dataTransfer: { files } }, feld, gesperrt)).toBe(
        null,
      );
      expect(feld.files).toBe(vorher);
      expect(preventDefault).toHaveBeenCalledOnce();
    }
  });
});

describe('Einrichtungsassistent: Eingabetaste (Befund 56)', () => {
  const absendeknoepfe = (schritt: number, darf = true) =>
    [
      ...html(
        createElement(SetupForm, {
          aktion: async () => null,
          mandantId: 'm',
          gesehen: 0,
          schritt,
          daten: {},
          darf,
          children: null,
        }),
      ).matchAll(/<button[^>]*type="submit"[^>]*>/g),
    ].map((m) => m[0]);

  it('der erste Absendeknopf führt weiter, im letzten Schritt speichert er nur', () => {
    for (const schritt of [1, 2, 3, 4])
      expect(absendeknoepfe(schritt)[0], `Schritt ${schritt}`).toContain('value="weiter"');
    expect(absendeknoepfe(5)[0]).toContain('value="speichern"');
  });

  it('er ist für Tab-Reihenfolge und Vorleseprogramme nicht vorhanden und mit gesperrt', () => {
    expect(absendeknoepfe(2)[0]).toMatch(/aria-hidden="true"/);
    expect(absendeknoepfe(2)[0]).toMatch(/tabindex="-1"/i);
    expect(absendeknoepfe(2, false)[0]).toMatch(/disabled=""/);
  });
});

describe('Dialogebene (Befund 67)', () => {
  it('der Drawer ist ein <dialog> mit Namen und steht schon im Servermarkup', () => {
    const markup = html(
      createElement(DetailDrawer, {
        param: 'risiko',
        titel: 'Risikodetail EC-UST-03',
        kopf: 'Kopf',
        children: 'Inhalt',
      }),
    );
    expect(markup).toMatch(/^<dialog open="" class="ebene" aria-label="Risikodetail EC-UST-03">/);
    expect(markup).toContain('aria-label="Schließen"');
  });

  it('der gesperrte Absendeknopf nennt, was der Begründung fehlt (Regel 4)', () => {
    const knopf = (begruendung?: { min: number; max: number; hinweis: string }) =>
      /<button type="submit"[^>]*>/.exec(
        html(
          createElement(DialogFormular, {
            titel: 'Antrag',
            action: async () => null,
            bestaetigen: 'Absenden',
            begruendung,
            onSchliessen: () => undefined,
          }),
        ),
      )![0];
    expect(knopf({ min: 30, max: 2000, hinweis: '' })).toMatch(
      /disabled="" title="Begründung: 0 von mindestens 30 Zeichen"/,
    );
    expect(knopf()).not.toMatch(/disabled|title/);
  });
});
