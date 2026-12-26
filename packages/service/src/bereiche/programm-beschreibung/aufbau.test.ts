// Plan des Einrichtungsassistenten: Ein Entwurf lässt sich jederzeit speichern,
// auch mit unzulässigen Angaben. Jedes Lesen rechnet daraus den Plan.
import { describe, expect, it } from 'vitest';
import { berechnePlan } from './aufbau';
import { neuerEntwurf, pruefeSchritt1 } from './entwurf';

const HEUTE = new Date('2026-10-16T00:00:00Z');
const ZU_LANG = 'Der Wirksamkeitszeitraum ist länger als drei Jahre – bitte prüfen.';

describe('berechnePlan: Dauer des Wirksamkeitszeitraums', () => {
  const lage = (wirksamAb: string, wirksamBis: string) => {
    const e = neuerEntwurf(HEUTE, null);
    Object.assign(e.zeitraum, { wirksamAb, wirksamBis });
    const plan = berechnePlan(e, {
      heute: HEUTE,
      mandant: { id: 'm', name: 'Mandant', berufstraegerId: null, bearbeitungId: null },
      kanzlei: [],
      mandantPersonen: [],
      mandantRollen: [],
    });
    return { plan, zuLang: pruefeSchritt1(e, HEUTE).includes(ZU_LANG) };
  };

  it('plant bis zur zulässigen Höchstdauer', () => {
    const { plan, zuLang } = lage('2027-01-01', '2030-01-03');
    expect(zuLang).toBe(false);
    const { perioden } = plan.kontrollen.find((k) => k.ableitung.effektiv.turnus === 'MONATLICH')!;
    // Dezember 2026 endet unmittelbar vor dem Beginn und gehört dazu.
    expect([perioden[0]?.label, perioden.at(-1)?.label]).toEqual([
      'Dezember 2026',
      'Dezember 2029',
    ]);
    expect(plan.durchfuehrungen).toBeGreaterThan(0);
  });

  it.each([
    ['einen Tag darüber', '2027-01-01', '2030-01-04'],
    ['über Jahrtausende', '1990-01-01', '9999-12-31'],
  ])('rechnet %s keine Perioden, die Meldung nennt den Grund', (_, ab, bis) => {
    const { plan, zuLang } = lage(ab, bis);
    expect(zuLang).toBe(true);
    expect(plan.kontrollen.length).toBeGreaterThan(0);
    expect(plan.kontrollen.flatMap((k) => k.perioden)).toHaveLength(0);
    expect(plan.durchfuehrungen).toBe(0);
    // Der Zeitraum ist angegeben, nur zu lang – kein Hinweis auf fehlende Angaben.
    expect(plan.zeitraum).not.toBeNull();
  });
});
