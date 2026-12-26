// =============================================================================
// Meldungen ungültiger Eingaben, geprüft über das ganze Endpunktregister: Was die
// Prüfung mit `eingabeMeldung` in `felder` einer Antwort schreibt, ist für jedes Feld
// und jede Art von Fehler deutsch – nie der englische Standardtext von zod. Der Test
// prüft jeden Knoten jedes Eingabeschemas mit falschen Werten aller Arten und
// vergleicht mit dem Standardtext, den zod für denselben Fehler gebildet hätte.
// =============================================================================

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ENDPUNKT_LISTE } from '../endpunkte';
import { eingabeMeldung } from '../meldung';
import { einzeilig, freitext, mitTextBasis } from '../zeichen';

type Def = Record<string, unknown> & { type: string };
const def = (s: z.ZodType) => (s as unknown as { _zod: { def: Def } })._zod.def;

/** Jeder Knoten eines Schemas mit Pfad (auch Hüllen und Zweige). */
function knoten(wurzel: z.ZodType, praefix: string): { pfad: string; schema: z.ZodType }[] {
  const out: { pfad: string; schema: z.ZodType }[] = [];
  const gesehen = new Set<z.ZodType>();
  const gehe = (s: z.ZodType, pfad: string) => {
    if (gesehen.has(s)) return;
    gesehen.add(s);
    const d = def(s);
    // Ein `transform` prüft nichts und bekommt nie ungeprüfte Werte.
    if (d.type === 'transform') return;
    out.push({ pfad, schema: s });
    const kinder: [string, unknown][] = [
      ...Object.entries((d['shape'] as Record<string, unknown> | undefined) ?? {}).map(
        ([k, v]): [string, unknown] => [`.${k}`, v],
      ),
      ['[]', d['element']],
      ['', d['innerType']],
      ['', d['in']],
      ['', d['out']],
      ['{schluessel}', d['keyType']],
      ['{}', d['valueType']],
      ['', d['left']],
      ['', d['right']],
      ...[d['options'], d['items']].flatMap((l) =>
        Array.isArray(l) ? l.map((o, i): [string, unknown] => [`|${i}`, o]) : [],
      ),
    ];
    for (const [name, kind] of kinder) {
      if (kind && typeof kind === 'object' && '_zod' in kind) gehe(kind as z.ZodType, pfad + name);
    }
  };
  gehe(wurzel, praefix);
  return out;
}

const viele = (n: number, wert: unknown) => Array.from({ length: n }, () => wert);
/** Falsche Werte aller Arten: Typ, fehlend, Länge, Bereich, Format, Auswahl, Zusatzfeld. */
const PROBEN: unknown[] = [
  undefined,
  null,
  true,
  '',
  'x',
  '9999999999',
  'a'.repeat(100_001),
  '1989-12-31',
  '2026-02-30',
  -1,
  1.5,
  1e300,
  NaN,
  [],
  viele(3, 'x'),
  viele(7001, '3c3c3c3c-3333-4333-8333-33333333abcd'),
  {},
  { unbekannt: 1 },
];

const englisch = z.locales.en().localeError;
const STANDARD = /\b(Invalid|Too (big|small)|Unrecognized|expected|must be|received)\b/;

type Fehler = z.core.$ZodIssue & { errors?: z.core.$ZodIssue[][] };
/** Meldungen samt den Zweigen von Alternativen, die wie der Standardtext aussehen. */
function standardtexte(issues: readonly Fehler[]): string[] {
  return issues.flatMap((i) => {
    const roh = englisch(i as Parameters<typeof englisch>[0]);
    const text = typeof roh === 'string' ? roh : roh?.message;
    const eigene = i.message === text || i.message === '' || STANDARD.test(i.message);
    return [
      ...(eigene ? [`${i.code}: ${i.message}`] : []),
      ...(i.errors ?? []).flatMap((zweig) => standardtexte(zweig as Fehler[])),
    ];
  });
}

describe('Meldungen ungültiger Eingaben sind deutsch', () => {
  it('jedes Feld jedes Endpunkts, jede Art von Fehler', () => {
    const befunde = new Set<string>();
    const codes = new Set<string>();
    let geprueft = 0;
    for (const e of ENDPUNKT_LISTE) {
      for (const [art, s] of [
        ['body', e.bodySchema],
        ['query', e.querySchema],
        ['params', e.paramsSchema],
      ] as const) {
        if (!s) continue;
        for (const { pfad, schema } of knoten(s as z.ZodType, `${e.name} ${art}`)) {
          for (const wert of PROBEN) {
            const p = schema.safeParse(wert, { error: eingabeMeldung, reportInput: true });
            if (p.success) continue;
            geprueft += 1;
            for (const i of p.error.issues) codes.add(i.code);
            for (const b of standardtexte(p.error.issues)) befunde.add(`${pfad} ${b}`);
          }
        }
      }
    }
    expect([...befunde].slice(0, 20)).toEqual([]);
    expect(geprueft).toBeGreaterThan(1000);
    // Der Vergleich prüft nur, was die Proben auslösen: jede Fehlerart des Registers.
    for (const c of ['invalid_type', 'too_big', 'too_small', 'invalid_format', 'invalid_value'])
      expect([...codes], c).toContain(c);
    expect([...codes]).toContain('unrecognized_keys');
  });

  it('nennt Grenzen mit deutschen Zahlen und behält eigene Meldungen des Vertrags', () => {
    const texte = (s: z.ZodType, wert: unknown) =>
      s.safeParse(wert, { error: eingabeMeldung }).error?.issues.map((i) => i.message);
    expect(texte(mitTextBasis(z.string().max(4000)), 'a'.repeat(4001))).toEqual([
      'Höchstens 4.000 Zeichen.',
    ]);
    expect(texte(z.string().min(1), '')).toEqual(['Pflichtfeld.']);
    expect(texte(z.string().length(6), '1')).toEqual(['Genau 6 Zeichen.']);
    expect(texte(z.string(), undefined)).toEqual(['Pflichtfeld.']);
    expect(texte(z.number().int().min(1).max(1000), 0)).toEqual(['Mindestens 1.']);
    expect(texte(z.number().int().min(1).max(1000), 1001)).toEqual(['Höchstens 1.000.']);
    expect(texte(z.number().int(), 1.5)).toEqual(['Bitte eine ganze Zahl angeben.']);
    expect(texte(z.number().positive(), 0)).toEqual(['Muss größer als 0 sein.']);
    expect(texte(z.number(), '1')).toEqual(['Bitte eine Zahl angeben.']);
    expect(texte(z.array(z.string()).max(2), viele(3, 'x'))).toEqual(['Höchstens 2 Einträge.']);
    expect(texte(z.array(z.string()).min(1), [])).toEqual(['Mindestens ein Eintrag.']);
    expect(texte(z.enum(['A', 'B']), 'C')).toEqual(['Ungültige Auswahl.']);
    expect(texte(z.enum(['A', 'B'], { message: 'Klasse wählen' }), 'C')).toEqual(['Klasse wählen']);
    expect(texte(z.iso.date(), '2026-02-30')).toEqual(['Bitte ein gültiges Datum angeben.']);
    expect(texte(z.object({}).strict(), { a: 1, b: 2 })).toEqual(['Unbekannte Felder: a, b.']);
  });

  it('Freitexte und einzeilige Texte melden ihre Längen auch ohne die Fehlerkarte deutsch', () => {
    const texte = (s: z.ZodType, wert: string) =>
      s.safeParse(wert).error?.issues.map((i) => i.message);
    for (const s of [freitext(30, 4000), einzeilig(30, 4000)]) {
      expect(texte(s, 'a'.repeat(4001))).toEqual(['Höchstens 4.000 Zeichen.']);
      expect(texte(s, 'kurz')).toEqual(['Mindestens 30 Zeichen.']);
      expect(texte(s, 'a'.repeat(4000))).toBeUndefined();
    }
    expect(texte(einzeilig(1, 200), ' ')).toEqual(['Pflichtfeld.']);
    expect(texte(einzeilig(5, 200, 'Titel: mindestens 5 Zeichen'), 'a')).toEqual([
      'Titel: mindestens 5 Zeichen',
    ]);
  });
});
