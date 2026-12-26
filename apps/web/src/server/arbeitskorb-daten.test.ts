import { describe, expect, it } from 'vitest';
import { ArbeitskorbAntwortSchema } from '@tcms/contract';
import { vierAugenHref } from './arbeitskorb-daten';

describe('Links der Vier-Augen-Bestätigungen im Arbeitskorb', () => {
  const basis = '/staff/clients/m/tcms';

  it('führen je Art zum Objekt der Bestätigung', () => {
    const arten = ArbeitskorbAntwortSchema.shape.vierAugen.element.shape.art.options;
    expect(
      Object.fromEntries(
        arten.map((art) => [
          art,
          vierAugenHref({ art, objektId: art === 'RISIKOFREIGABE' ? null : 'x' }, basis),
        ]),
      ),
    ).toEqual({
      UEBERSTEUERUNG: `${basis}/risiken?risiko=x`,
      FREQUENZ: `${basis}/kontrollen?kontrolle=x`,
      VERWERFEN: `${basis}/feststellungen/x`,
      EREIGNIS_VERWERFEN: `${basis}/ereignisse?e=x`,
      RISIKOFREIGABE: `${basis}/risiken`,
      ENTFALLEN: `${basis}/durchfuehrungen/x`,
    });
  });
});
