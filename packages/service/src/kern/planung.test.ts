import { addTage, isoDatum, perioden, type Periode, type Turnus } from '@tcms/domain';
import { describe, expect, it } from 'vitest';
import { abgedeckt, gleichePlanAb, planungsBeginn, type Spanne } from './planung';

const tag = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const spanne = (p: Periode) => ({ periodeVon: p.von, periodeBis: p.bis, label: p.label });
const label = (xs: readonly { label: string }[]) => xs.map((x) => x.label);

/** Plan aus Version 1; ersetzbar ist, was nach heute endet. */
function vorher(turnus: Turnus, wirksamAb: Date, bis: Date, heute: Date) {
  const alle = perioden(turnus, planungsBeginn(wirksamAb), bis).map(spanne);
  return {
    ersetzbar: alle.filter((d) => d.periodeBis.getTime() > heute.getTime()),
    feste: alle
      .filter((d) => d.periodeBis.getTime() <= heute.getTime())
      .map((d) => ({ ...d, entfallen: false })),
  };
}

describe('Planungsbeginn', () => {
  it('nie vor dem Wirksamkeitszeitraum; die unmittelbar davor endende Periode gehört dazu', () => {
    const ab = tag('2027-01-01');
    expect(isoDatum(planungsBeginn(ab))).toBe('2026-12-31');
    expect(isoDatum(planungsBeginn(ab, tag('2026-10-20')))).toBe('2026-12-31');
    expect(isoDatum(planungsBeginn(ab, tag('2027-03-02')))).toBe('2027-03-02');
  });
});

describe('Abgleich mit dem bestehenden Plan', () => {
  it('engerer Turnus: auch der verstrichene Teil der laufenden Periode wird geplant (Befund 3)', () => {
    const basis = {
      wirksamAb: tag('2026-02-01'),
      bis: tag('2026-12-31'),
      heute: tag('2026-11-20'),
      ab: addTage(tag('2026-11-20'), 1),
      turnus: 'MONATLICH' as const,
    };
    const quartal = gleichePlanAb({
      ...basis,
      ...vorher('QUARTALSWEISE', basis.wirksamAb, basis.bis, basis.heute),
    });
    expect(label(quartal.weg)).toEqual(['Q4 2026']);
    expect(label(quartal.neu)).toEqual(['Oktober 2026', 'November 2026', 'Dezember 2026']);

    const jahr = gleichePlanAb({
      ...basis,
      ...vorher('JAEHRLICH', basis.wirksamAb, basis.bis, basis.heute),
    });
    expect(label(jahr.weg)).toEqual(['Geschäftsjahr 2026']);
    expect(jahr.neu).toHaveLength(12);
    expect(jahr.neu[0]!.label).toBe('Januar 2026');
  });

  it('vor Beginn des Wirksamkeitszeitraums: nichts davor (Befund 15)', () => {
    const basis = {
      wirksamAb: tag('2027-01-01'),
      bis: tag('2027-06-30'),
      heute: tag('2026-10-26'),
      ab: addTage(tag('2026-10-26'), 1),
    };
    const r = gleichePlanAb({
      ...basis,
      turnus: 'MONATLICH',
      ...vorher('QUARTALSWEISE', basis.wirksamAb, basis.bis, basis.heute),
    });
    expect(label(r.weg)).toEqual(['Q4 2026', 'Q1 2027', 'Q2 2027']);
    expect(label(r.neu)[0]).toBe('Dezember 2026');
    expect(r.neu).toHaveLength(7);
    // Durchführungen vor dem Zeitraum aus früheren Neuplanungen entfallen dabei.
    const alt = { periodeVon: tag('2026-11-01'), periodeBis: tag('2026-11-30'), label: 'alt' };
    const r2 = gleichePlanAb({ ...basis, turnus: 'MONATLICH', ersetzbar: [alt], feste: [] });
    expect(label(r2.weg)).toEqual(['alt']);
  });

  it('begonnene und abgeschlossene Teilperioden entstehen nicht noch einmal', () => {
    const q = (n: number) =>
      perioden('QUARTALSWEISE', tag('2026-01-01'), tag('2026-12-31'))[n - 1]!;
    const r = gleichePlanAb({
      turnus: 'MONATLICH',
      wirksamAb: tag('2026-02-01'),
      bis: tag('2026-12-31'),
      ab: addTage(tag('2026-11-20'), 1),
      ersetzbar: perioden('JAEHRLICH', tag('2026-12-31'), tag('2026-12-31')).map(spanne),
      // Q1 und Q2 geprüft, Q3 entfallen (deckt keinen Monat ab).
      feste: [
        { ...spanne(q(1)), entfallen: false },
        { ...spanne(q(2)), entfallen: false },
        { ...spanne(q(3)), entfallen: true },
      ],
    });
    expect(label(r.neu)[0]).toBe('Juli 2026');
    expect(r.neu).toHaveLength(6);
  });

  it('weiterer Turnus: Durchführungen am Ende des Zeitraums bleiben, wenn sie sonst ausfielen', () => {
    const basis = {
      wirksamAb: tag('2026-02-01'),
      bis: tag('2026-07-31'),
      heute: tag('2026-05-10'),
      ab: addTage(tag('2026-05-10'), 1),
    };
    const r = gleichePlanAb({
      ...basis,
      turnus: 'QUARTALSWEISE',
      ...vorher('MONATLICH', basis.wirksamAb, basis.bis, basis.heute),
    });
    expect(label(r.weg)).toEqual(['Mai 2026', 'Juni 2026']);
    expect(label(r.neu)).toEqual(['Q2 2026']);
    expect(label(r.behalten)).toEqual(['Juli 2026']);
  });

  it('Fortsetzung: ab dem Tag nach dem bisherigen Ende, auch wenn er zurückliegt', () => {
    const r = gleichePlanAb({
      turnus: 'QUARTALSWEISE',
      wirksamAb: tag('2026-02-01'),
      ab: tag('2026-08-01'),
      bis: tag('2027-03-31'),
      // Letzte Durchführungen des bisherigen Zeitraums bis 31.07., Juli begonnen.
      ersetzbar: [],
      feste: perioden('MONATLICH', tag('2026-01-31'), tag('2026-07-31')).map((p) => ({
        ...spanne(p),
        entfallen: false,
      })),
    });
    expect(label(r.neu)).toEqual(['Q3 2026', 'Q4 2026', 'Q1 2027']);
  });

  it('ohne Turnus (nur Anlass) entfallen alle ersetzbaren', () => {
    const r = gleichePlanAb({
      turnus: 'KEIN',
      wirksamAb: tag('2026-02-01'),
      bis: tag('2026-12-31'),
      ab: addTage(tag('2026-05-10'), 1),
      ...vorher('MONATLICH', tag('2026-02-01'), tag('2026-12-31'), tag('2026-05-10')),
    });
    expect([r.neu, r.behalten]).toEqual([[], []]);
    expect(r.weg).toHaveLength(8);
  });

  it('Eigenschaft: abgedeckte Tage bleiben abgedeckt, nichts doppelt, nichts vor dem Zeitraum', () => {
    const turnusse: Turnus[] = ['MONATLICH', 'QUARTALSWEISE', 'JAEHRLICH'];
    const zeitraeume = [
      ['2026-01-01', '2026-12-31'],
      ['2026-02-15', '2026-08-31'],
      ['2026-04-01', '2027-03-31'],
      ['2026-11-01', '2027-04-30'],
    ] as const;
    let faelle = 0;
    for (const [von, bis] of zeitraeume) {
      const wirksamAb = tag(von);
      const horizont = tag(bis);
      for (let heute = addTage(wirksamAb, -70); heute < horizont; heute = addTage(heute, 9)) {
        for (const alt of turnusse) {
          for (const neu of turnusse) {
            const plan = vorher(alt, wirksamAb, horizont, heute);
            const r = gleichePlanAb({
              turnus: neu,
              wirksamAb,
              ab: addTage(heute, 1),
              bis: horizont,
              ...plan,
            });
            const nachher: Spanne[] = [...plan.feste, ...r.behalten, ...r.neu.map(spanne)];
            // Tage im Zeitraum (samt dem Ende der Periode unmittelbar davor).
            const luecken = [...plan.feste, ...plan.ersetzbar].filter((d) => {
              const ab = Math.max(+d.periodeVon, +planungsBeginn(wirksamAb));
              return !abgedeckt(new Date(ab), d.periodeBis, nachher);
            });
            const fall = `${von}..${bis} am ${isoDatum(heute)}: ${alt} -> ${neu}`;
            expect(label(luecken), fall).toEqual([]);
            const schluessel = nachher.map((d) => `${isoDatum(d.periodeVon)}|${+d.periodeBis}`);
            expect(new Set(schluessel).size, `${fall}: doppelt`).toBe(schluessel.length);
            for (const p of r.neu) {
              expect(p.bis >= addTage(wirksamAb, -1), `${fall}: ${p.label}`).toBe(true);
              expect(abgedeckt(p.von, p.bis, plan.feste), `${fall}: ${p.label}`).toBe(false);
            }
            if (alt === neu) expect([r.neu, r.weg], fall).toEqual([[], []]);
            faelle++;
          }
        }
      }
    }
    expect(faelle).toBeGreaterThan(500);
  });
});
