import { describe, expect, it } from 'vitest';
import { abschnittHatText, type Abschnitt } from '../index';

describe('abschnittHatText', () => {
  const abschnitt = (...bloecke: Abschnitt['bloecke']): Abschnitt => ({ key: 'kultur', bloecke });
  /** Steht für die Zählregel des Vertrags: hier zählen nur Buchstaben. */
  const zaehle = (s: string) => s.replace(/\P{L}/gu, '').length;

  it('zählt nur Freitext, und nur mit der übergebenen Regel', () => {
    expect(abschnittHatText(undefined, zaehle)).toBe(false);
    expect(abschnittHatText(abschnitt(), zaehle)).toBe(false);
    expect(abschnittHatText(abschnitt({ typ: 'baustein', art: 'ZIELE' }), zaehle)).toBe(false);
    expect(abschnittHatText(abschnitt({ typ: 'text', text: ' \u200b\u2800' }), zaehle)).toBe(false);
    expect(
      abschnittHatText(
        abschnitt({ typ: 'text', text: '\u200b' }, { typ: 'text', text: 'Leitbild' }),
        zaehle,
      ),
    ).toBe(true);
  });
});
