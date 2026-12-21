// §-153-Block der Demo (AGENTS.md Regel 5, Befund 62): keine Vorauswahl, die Frist heißt für alle
// Optionen gleich und ist nur gesperrt, wenn die gewählte Option keine hat.
import { p153HatFrist } from '@tcms/contract';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { P153Block, P153Frist } from '../components/feststellungen/p153-block';
import { P153_OPTIONEN } from '../server/feststellungen-daten';

vi.mock('@/server/actions/feststellungen', () => ({ entscheideP153: async () => null }));

const frist = (mitFrist: boolean | null) =>
  renderToStaticMarkup(
    createElement(P153Frist, { feldId: 'frist', mitFrist, heuteIso: '2026-10-16' }),
  );

describe('§-153-Block', () => {
  it('ohne Vorauswahl, Frist neutral benannt und zunächst weder Pflicht noch gesperrt', () => {
    const html = renderToStaticMarkup(
      createElement(P153Block, {
        mandantId: 'm',
        feststellungId: 'f',
        bisher: null,
        optionen: P153_OPTIONEN.map((wert) => ({
          wert,
          titel: wert,
          text: '',
          mitFrist: p153HatFrist(wert),
        })),
        darf: true,
        sperrGrund: null,
        sperrHinweis: null,
        ergebnis: null,
        offen: true,
        heuteIso: '2026-10-16',
      }),
    );
    expect(html.match(/type="radio"/g)).toHaveLength(4);
    expect(html).not.toContain('checked');
    expect(html).not.toContain('Frist für Berichtigung');
    expect(html).toMatch(/<label[^>]*for="p153-frist-f">Frist<\/label>/);
    const feld = /<input[^>]*name="frist"[^>]*>/.exec(html)![0];
    expect(feld).not.toMatch(/disabled|required/);
  });

  it('Option ohne Frist: Feld gesperrt mit Tooltip; mit Frist: Pflicht', () => {
    expect(frist(false)).toMatch(/title="Die gewählte Entscheidung hat keine Frist\."/);
    expect(frist(false)).toMatch(/<input[^>]*disabled/);
    expect(frist(true)).toMatch(/<input[^>]*required/);
    expect(frist(true)).not.toMatch(/disabled|title=/);
  });
});
