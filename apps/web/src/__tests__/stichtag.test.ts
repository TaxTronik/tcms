// Stichtag-Selektor der Demo: Zwischenstände beim Tippen führen nirgendwohin.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { StichtagSelector } from '../components/ui/client';
import { stichtagZiel } from '../components/ui/stichtag';

vi.mock('next/navigation', () => ({
  usePathname: () => '/staff',
  useRouter: () => ({ push: () => undefined }),
  useSearchParams: () => new URLSearchParams(),
}));

describe('Stichtag-Selektor (Befund 65)', () => {
  const HEUTE = '2026-10-16';

  it.each([
    // Zwischenstände beim Tippen der Jahreszahl
    ['0006-10-16', HEUTE, null],
    ['0202-06-30', HEUTE, null],
    ['', HEUTE, null],
    ['1989-12-31', HEUTE, null],
    // Gültige Stände
    ['1990-01-01', HEUTE, '1990-01-01'],
    ['2026-06-30', HEUTE, '2026-06-30'],
    ['2026-06-30', '2026-06-30', null],
    // Heute und Zukunft: aktueller Stand ohne Parameter
    [HEUTE, '2026-06-30', ''],
    ['2027-01-01', '2026-06-30', ''],
    [HEUTE, HEUTE, null],
  ])('„%s“ bei Stand %s → %s', (eingabe, stand, ziel) => {
    expect(stichtagZiel(eingabe, stand, HEUTE)).toBe(ziel);
  });

  it('das Feld nennt den frühesten und den spätesten Tag', () => {
    const feld = renderToStaticMarkup(
      createElement(StichtagSelector, { stand: HEUTE, heute: HEUTE }),
    );
    expect(feld).toMatch(/<input[^>]*type="date"[^>]*min="1990-01-01"/);
    expect(feld).toMatch(/<input[^>]*max="2026-10-16"/);
  });
});
