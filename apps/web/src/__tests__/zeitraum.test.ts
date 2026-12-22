import { addTage, isoDatum, tageZwischen, utc } from '@tcms/domain';
import { describe, expect, it } from 'vitest';
import {
  ENDE_NAHT_TAGE,
  fortsetzung,
  zeitraumEnde,
  zeitraumSpanne,
} from '../components/tcms/zeitraum';

const ENDE = utc(2026, 12, 31);

describe('Ende des Wirksamkeitszeitraums', () => {
  it('kündigt das Ende rechtzeitig an und nennt es danach verstrichen', () => {
    expect(zeitraumEnde(ENDE, addTage(ENDE, -ENDE_NAHT_TAGE - 1))).toBeNull();
    expect(zeitraumEnde(ENDE, addTage(ENDE, -ENDE_NAHT_TAGE))).toEqual({
      art: 'NAHT',
      text: 'Der Wirksamkeitszeitraum endet am 31.12.2026 (in 90 Tagen). Ohne Fortsetzung endet mit ihm die Planung der Kontrollen.',
    });
    expect(zeitraumEnde(ENDE, ENDE)?.text).toContain('endet am 31.12.2026 (heute)');
    expect(zeitraumEnde(ENDE, utc(2027, 1, 1))).toEqual({
      art: 'VERSTRICHEN',
      text: 'Der Wirksamkeitszeitraum endete am 31.12.2026. Ohne Fortsetzung werden keine weiteren Kontrollen geplant.',
    });
  });

  it('erlaubt ein neues Ende vom Tag danach bis drei Jahre später', () => {
    expect(fortsetzung(ENDE, utc(2026, 10, 16))).toEqual({
      bisher: '2026-12-31',
      min: '2027-01-01',
      max: '2029-12-31',
      vorschlag: '2027-12-31',
    });
    // Vorschlag: ganze Jahre, bis das Ende wieder in der Zukunft liegt.
    expect(fortsetzung(ENDE, utc(2028, 2, 1)).vorschlag).toBe('2028-12-31');
    expect(fortsetzung(ENDE, utc(2035, 1, 1)).vorschlag).toBe('2029-12-31');
    // 29. Februar: in Gemeinjahren der 28.
    expect(fortsetzung(utc(2028, 2, 29), utc(2028, 1, 1)).vorschlag).toBe('2029-02-28');
  });

  it('nennt nach einer Fortsetzung über den Jahreswechsel auch das Jahr des Beginns', () => {
    expect(zeitraumSpanne(utc(2026, 7, 1), ENDE)).toBe('01.07. – 31.12.2026');
    expect(zeitraumSpanne(utc(2025, 7, 1), ENDE)).toBe('01.07.2025 – 31.12.2026');
  });

  it('bleibt in der Grenze des Dienstes (3 × 366 Tage)', () => {
    for (let i = 0; i < 1500; i += 7) {
      const ende = addTage(ENDE, i);
      const { max } = fortsetzung(ende, ende);
      expect(tageZwischen(ende, new Date(`${max}T00:00:00Z`)), isoDatum(ende)).toBeLessThanOrEqual(
        3 * 366,
      );
    }
  });
});
