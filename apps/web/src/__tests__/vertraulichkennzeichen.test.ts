// Kennzeichen „vertraulich" im Rückblick: Der heutige Wert steht nur daneben,
// wenn er vom Wert zum Stichtag abweicht.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/server/feststellungen-daten', () => ({ FESTSTELLUNG_STATUS_BADGE: {} }));
const { VertraulichStand } = await import('../components/feststellungen/badges');

const text = (vertraulich: boolean, aktuell: boolean) =>
  renderToStaticMarkup(createElement(VertraulichStand, { vertraulich, aktuell }))
    .replace(/<[^>]*>/g, '|')
    .split('|')
    .map((t) => t.trim())
    .filter(Boolean);

describe('Vertraulich zum Stichtag und heute', () => {
  it.each([
    [false, false, []],
    [true, true, ['vertraulich']],
    [false, true, ['heute: vertraulich']],
    [true, false, ['vertraulich', 'heute: nicht vertraulich']],
  ])('Stichtag %s, heute %s', (stichtag, heute, erwartet) => {
    expect(text(stichtag, heute)).toEqual(erwartet);
  });
});
