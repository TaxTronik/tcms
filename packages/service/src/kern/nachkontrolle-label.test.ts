import { describe, expect, it } from 'vitest';
import { NACHKONTROLLE_LABEL, periodeFuerKanzlei, periodeFuerPortal } from './nachkontrolle-label';

const ANLASS = 'Nachkontrolle F-2026-001';
const ALT = 'außerplanmäßig (Nachkontrolle F-2026-001)';

describe('Periodenbezeichnung der Nachkontrolle (Befund 41)', () => {
  it('Portal: ohne Nummer, auch bei älteren Einträgen und ihren Nachträgen; andere unverändert', () => {
    expect(periodeFuerPortal(NACHKONTROLLE_LABEL)).toBe(NACHKONTROLLE_LABEL);
    expect(periodeFuerPortal(ALT)).toBe(NACHKONTROLLE_LABEL);
    expect(periodeFuerPortal(`${ALT} · Nachtrag`)).toBe(`${NACHKONTROLLE_LABEL} · Nachtrag`);
    for (const x of ['Oktober 2026', 'außerplanmäßig (Ereignis 2026-T-0001)'])
      expect(periodeFuerPortal(x)).toBe(x);
  });

  it('Kanzlei: Nummer aus dem Anlass; ohne passenden Anlass unverändert', () => {
    const kanzlei = (periodeLabel: string, anlass: string | null) =>
      periodeFuerKanzlei({ periodeLabel, anlass });
    expect(kanzlei(NACHKONTROLLE_LABEL, ANLASS)).toBe(ALT);
    expect(kanzlei(ALT, ANLASS)).toBe(ALT);
    expect(kanzlei(NACHKONTROLLE_LABEL, null)).toBe(NACHKONTROLLE_LABEL);
    expect(kanzlei('Oktober 2026', ANLASS)).toBe('Oktober 2026');
  });
});
