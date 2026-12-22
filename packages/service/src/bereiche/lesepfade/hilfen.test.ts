import { describe, expect, it, vi } from 'vitest';
import {
  ArbeitskorbAntwortSchema,
  DienstFehler,
  KontextEingabeSchema,
  StandSchema,
} from '@tcms/contract';
import {
  alsJson,
  antwortNach,
  langeAntwortNach,
  mitListenBezug,
  nurKanzlei,
  pruefeEingabe,
  VertragsFehler,
} from './hilfen';
import { kanzlei, kontakt } from './testhilfen';

const M = 'a1000000-0000-4000-8000-000000004711';

describe('Hilfen lesepfade', () => {
  it('alsJson: Date → ISO, undefined entfällt, alles Nicht-JSON wird abgewiesen', () => {
    expect(alsJson({ a: new Date('2026-10-16T00:00:00Z'), b: undefined, c: [1, null] })).toEqual({
      a: '2026-10-16T00:00:00.000Z',
      c: [1, null],
    });
    for (const x of [new Map(), new Set(), () => 1, 1n, Number.NaN, new (class K {})()]) {
      expect(() => alsJson({ x })).toThrow(VertragsFehler);
    }
  });

  it('antwortNach: unbekannte Felder → interner Fehler, nie UNGUELTIG', () => {
    expect(antwortNach(StandSchema, 't', '2026-10-16')).toBe('2026-10-16');
    const e = (() => {
      try {
        antwortNach(KontextEingabeSchema, 't', { mandantId: M, geheim: 'x' });
      } catch (f) {
        return f;
      }
    })();
    expect(e).toBeInstanceOf(VertragsFehler);
    expect(e).not.toBeInstanceOf(DienstFehler);
    expect(String((e as Error).message)).not.toContain('geheim');
  });

  describe('langeAntwortNach', () => {
    const korb = (beschreibungen: unknown[]) => ({
      heute: '2026-10-16',
      durchfuehrungen: [],
      gegenzeichnungen: [],
      vierAugen: [],
      p153: [],
      p153BeiAnderen: { anzahl: 1, mandantIds: [M] },
      ereignisse: [],
      beschreibungen,
      mandantenZustaendig: 1,
    });
    const viele = Array.from({ length: 1001 }, (_, i) => ({
      mandant: { id: M, name: 'Muster' },
      id: `b${i}`,
      nummer: `${i}.0`,
      angefordertVon: null,
      angefordertAm: new Date(i),
    }));

    it('dasselbe Ergebnis wie antwortNach, in der Reihenfolge der Listen', async () => {
      const antwort = await langeAntwortNach(ArbeitskorbAntwortSchema, 't', korb(viele));
      expect(antwort).toEqual(antwortNach(ArbeitskorbAntwortSchema, 't', alsJson(korb(viele))));
      expect(antwort.beschreibungen).toHaveLength(viele.length);
    });

    it('weist unbekannte Felder an jeder Stelle ab', async () => {
      const geheim = { ...viele[0], geheim: 'x' };
      for (const wert of [
        { ...korb(viele), geheim: 'x' },
        { ...korb(viele), geheim: [] },
        korb([geheim, ...viele]),
        korb([...viele, geheim]),
      ])
        await expect(langeAntwortNach(ArbeitskorbAntwortSchema, 't', wert)).rejects.toThrow(
          VertragsFehler,
        );
    });

    it('prüft in Abschnitten und gibt dazwischen die Ereignisschleife frei', async () => {
      // Jede Zeitabfrage liegt hinter der Grenze: nach jedem Abschnitt eine Pause.
      let zeit = 0;
      vi.spyOn(performance, 'now').mockImplementation(() => (zeit += 1000));
      const pause = vi.spyOn(globalThis, 'setImmediate');
      try {
        await langeAntwortNach(ArbeitskorbAntwortSchema, 't', korb(viele));
        expect(pause).toHaveBeenCalledTimes(6);
      } finally {
        vi.restoreAllMocks();
      }
    });
  });

  it('pruefeEingabe: UNGUELTIG mit Feldern', () => {
    try {
      pruefeEingabe(KontextEingabeSchema, { mandantId: 'x' });
      expect.unreachable();
    } catch (f) {
      expect(f).toBeInstanceOf(DienstFehler);
      expect((f as DienstFehler).code).toBe('UNGUELTIG');
      expect(Object.keys((f as DienstFehler).felder ?? {})).toEqual(['mandantId']);
    }
  });

  it('nurKanzlei und Listenbezug ersetzen den Bezug, statt ihn zu ergänzen', () => {
    expect(() => nurKanzlei(kontakt(M, M))).toThrow(DienstFehler);
    const a = kanzlei(M, 'b1000000-0000-4000-8000-000000000001', { zustaendig: true });
    const b = mitListenBezug(nurKanzlei(a), {
      id: M.toUpperCase(),
      zustaendigBerufstraeger: false,
      hauptbearbeitung: true,
    });
    expect(b.mandant).toEqual({ id: M, zustaendigBerufstraeger: false, hauptbearbeitung: true });
    expect(Object.isFrozen(b) && Object.isFrozen(b.mandant)).toBe(true);
  });
});
