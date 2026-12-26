import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AnzeigeStatus } from '@tcms/domain';
import { AufgabeKarte } from '../components/portal/aufgabe';

// #63: Zurückgeben kann auch die zweite Person beim Mandanten; die Karte nennt niemanden,
// die Detailseite nennt die Person.
describe('Aufgabenkarte im Portal', () => {
  const karte = (anzeige: AnzeigeStatus, art: 'DURCHFUEHREN' | 'BESTAETIGEN' = 'DURCHFUEHREN') =>
    renderToStaticMarkup(
      createElement(AufgabeKarte, {
        a: {
          d: {
            id: 'd1',
            code: 'K-EC-23',
            titel: 'Abstimmung',
            periodeLabel: 'September 2026',
            faelligAm: new Date('2026-10-20T00:00:00Z'),
            anzeige,
            status: anzeige,
            nachweise: 1,
            mindestNachweise: 1,
          },
          art,
          eigene: true,
          zustaendig: 'Murat Beispiel',
          nachweis: 'Liste',
          ziel: 'Umsätze abstimmen.',
        },
      }),
    );

  it('nennt bei einer zurückgegebenen Aufgabe nicht die Kanzlei', () => {
    const html = karte('ZURUECKGEWIESEN');
    expect(html).toContain('zur Überarbeitung zurückgegeben');
    expect(html).not.toMatch(/von der Kanzlei/);
  });

  it('nennt sonst die Fälligkeit', () => {
    expect(karte('FAELLIG')).toContain('fällig am 20.10.2026');
  });

  it('führt die zweite Person zu ihrem Schritt, solange sie noch nicht bestätigt hat', () => {
    const stufen = [
      ...karte('ZUR_GEGENZEICHNUNG', 'BESTAETIGEN').matchAll(
        /<span class="st ([a-z]*)">.*?<\/span>([^<]+)<\/span>/g,
      ),
    ].map(([, zustand, text]) => [text, zustand]);
    expect(stufen).toEqual([
      ['Erfasst', 'done'],
      ['Bestätigen', 'now'],
      ['Kanzlei prüft', ''],
    ]);
  });
});
