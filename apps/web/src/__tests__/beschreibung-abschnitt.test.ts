import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AbschnittAnsicht } from '../components/beschreibung/abschnitt';

describe('Abschnitt der CMS-Beschreibung im Lesemodus', () => {
  const html = (text: string) =>
    renderToStaticMarkup(
      createElement(AbschnittAnsicht, {
        abschnitt: { key: 'kultur', bloecke: [{ typ: 'text', text }] },
        vorlage: { key: 'kultur', nr: '1', titel: 'Compliance-Kultur' },
        quelle: { modus: 'snapshot', stand: null, satz: null },
      }),
    );

  it('nennt die Lücke auch bei einem Text nur aus unsichtbaren Zeichen', () => {
    expect(html('\u200b\u2800')).toContain('Lücke in diesem Abschnitt');
    expect(html('Die Leitung bekennt sich zu den Zielen.')).not.toContain('Lücke');
  });
});
