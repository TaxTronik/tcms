// =============================================================================
// Statische Wächter der Demo-Oberfläche (apps/web/src, ohne Tests):
//
//   UI-Sprache     Texte (String-Literale, Template-Teile, JSX-Text) ohne die
//                  Formulierungen, die AGENTS.md („UI-Sprache“) ausschließt.
//   Client-Grenze  'use client'-Module importieren keine Servermodule (nur
//                  Server Actions aus `server/actions/`), weder Datenbank noch
//                  Dienstkern noch Node-Module. Vom Vertrag nur `basis` (ohne
//                  Importe).
//   Formulare      Absenden, Dialoge, Betrags- und Datumsfelder nur über die
//                  gemeinsamen Bausteine (`components/ui`).
//   Sperren        Ein gesperrtes Bedienelement nennt den Grund als Tooltip (Regel 4).
//   Farben         Textfarben und helle Flächen nur über Token mit dunkler Variante
//                  (app.css), nie fest im Bauteil.
//   Actions        Jede exportierte Server Action ('use server') bildet zuerst
//                  den Akteur der angemeldeten Person (Sitzung), bevor sie den
//                  Dienst oder die Datenbank aufruft. Ausnahmen begründet in
//                  OHNE_SITZUNG.
//   Stichtagsfeld  Das Formularfeld `stand` trägt nur `standFeld` (leer im
//                  aktuellen Stand), nie den Stichtag der Seite.
//   Beschriftung   `aria-label` nur an Elementen mit Rolle, sonst übergehen es
//                  Vorleseprogramme.
//   Auswahl        Detailansichten einer Auswahl (Drawer, Triage) haben einen
//                  `key`: Eingaben eines Objekts landen nie beim nächsten.
// =============================================================================

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EntwurfZielSchema,
  EreignisErfassenBodySchema,
  ErklaerungBodySchema,
  FeststellungErfassenBodySchema,
  FolgeHinzufuegenBodySchema,
  GegenzeichnungFeststellungSchema,
  MassnahmeErledigenBodySchema,
  TeilbereichSchrittSchema,
  WuerdigungBodySchema,
} from '@tcms/contract';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('..', import.meta.url));

function dateien(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === '__tests__' || e.name === 'test' ? [] : dateien(p);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts')
      ? [p]
      : [];
  });
}

const QUELLEN = dateien(SRC).map((pfad) => {
  const text = readFileSync(pfad, 'utf8');
  return {
    pfad: relative(SRC, pfad).split(sep).join('/'),
    text,
    quelle: ts.createSourceFile(pfad, text, ts.ScriptTarget.Latest, true),
  };
});

// -----------------------------------------------------------------------------
// UI-Sprache
// -----------------------------------------------------------------------------

/** Formulierungen der Tabelle „UI-Sprache“ (AGENTS.md) und gleichartige Zusicherungen. */
const VERBOTEN: [RegExp, string][] = [
  [/\bwirksam\b/i, '„wirksam“ → „abgeschlossen – ohne Befund“ bzw. „gilt“'],
  [/Wirksamkeit[^.]*\bbelegt/i, 'Wirksamkeitsaussage des Systems'],
  [/PS[-\s]?980[-\s]?konform/i, '„PS-980-konform“ → „Nachweis dokumentiert“'],
  [/nach IDW PS 980/i, 'Zusicherung „nach IDW PS 980“'],
  [/zertifiziert/i, '„zertifiziert“ → „Nachweis dokumentiert“'],
  [/prüfungssicher|revisionssicher|auditgesichert/i, 'Zusicherung → „im Audit protokolliert“'],
  [/compliance[-\s]?score|reifegrad/i, 'Score/Reifegrad → „dokumentiert“ bzw. „Lücken (n)“'],
  [/risiko beseitigt/i, '„Risiko beseitigt“ → „Nettoklasse gering“'],
  [/anonymisiert/i, '„anonymisiert“ → „Platzhalter ersetzt“'],
  [/empfehl|empfohlen/i, 'keine Empfehlung (Regel 5, Regel 7)'],
];

/** JSX-Attribute mit technischen Werten (keine Anzeige). */
const TECHNISCH = new Set(['id', 'htmlFor', 'name', 'className', 'key', 'href', 'type']);

function texte(q: ts.SourceFile): { zeile: number; text: string }[] {
  const out: { zeile: number; text: string }[] = [];
  const zeile = (n: ts.Node) => q.getLineAndCharacterOfPosition(n.getStart(q)).line + 1;
  const besuche = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
    if (
      ts.isJsxAttribute(n) &&
      ts.isIdentifier(n.name) &&
      TECHNISCH.has(n.name.text) &&
      n.initializer &&
      ts.isStringLiteral(n.initializer)
    )
      return;
    if (
      ts.isStringLiteral(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      ts.isTemplateHead(n) ||
      ts.isTemplateMiddle(n) ||
      ts.isTemplateTail(n)
    )
      out.push({ zeile: zeile(n), text: n.text });
    else if (ts.isJsxText(n)) out.push({ zeile: zeile(n), text: n.text });
    ts.forEachChild(n, besuche);
  };
  besuche(q);
  return out;
}

describe('UI-Sprache (AGENTS.md)', () => {
  it('kein Text der Oberfläche verwendet ausgeschlossene Formulierungen', () => {
    const treffer = QUELLEN.flatMap(({ pfad, quelle }) =>
      texte(quelle).flatMap(({ zeile, text }) =>
        VERBOTEN.filter(([m]) => m.test(text.replace(/\s+/g, ' '))).map(
          ([, grund]) => `${pfad}:${zeile} ${grund}: ${text.trim().slice(0, 80)}`,
        ),
      ),
    );
    expect(treffer).toEqual([]);
  });

  // #61: Weder Dienst noch Demo können ein Risiko deaktivieren oder reaktivieren, und
  // Neuadressieren bietet nur der Dienst an; kein Hinweis verspricht es.
  it('kein Hinweis verweist auf eine Bedienung, die es nicht gibt', () => {
    const FEHLT = /reaktivierung erfolgt|deaktiviert wird|neu adressieren/i;
    expect(
      QUELLEN.flatMap(({ pfad, quelle }) =>
        texte(quelle)
          .filter(({ text }) => FEHLT.test(text.replace(/\s+/g, ' ')))
          .map(({ zeile, text }) => `${pfad}:${zeile} ${text.trim()}`),
      ),
    ).toEqual([]);
  });

  it('der Wächter erkennt verbotene Texte (Selbsttest)', () => {
    const probe = ts.createSourceFile(
      'probe.tsx',
      `const a = 'Kontrolle wirksam'; const b = <p title="Nettoklasse (wirksam)">Wirksamkeit der Maßnahmen ist belegt</p>;
       const c = \`Programm \${x} zertifiziert\`; const d = <input id="wirksam-ab" />; // wirksam im Kommentar
       const wirksam = 1; const e = 'steuerwirksam, Wirksamkeitszeitraum';`,
      ts.ScriptTarget.Latest,
      true,
    );
    const gefunden = texte(probe).filter(({ text }) => VERBOTEN.some(([m]) => m.test(text)));
    expect(gefunden.map((t) => t.text.trim())).toEqual([
      'Kontrolle wirksam',
      'Nettoklasse (wirksam)',
      'Wirksamkeit der Maßnahmen ist belegt',
      'zertifiziert',
    ]);
  });
});

// -----------------------------------------------------------------------------
// Client-Grenze
// -----------------------------------------------------------------------------

const direktive = (q: ts.SourceFile): string | null => {
  const erste = q.statements[0];
  return erste && ts.isExpressionStatement(erste) && ts.isStringLiteral(erste.expression)
    ? erste.expression.text
    : null;
};

const importe = (q: ts.SourceFile): string[] =>
  q.statements
    .filter(ts.isImportDeclaration)
    .filter((i) => !i.importClause?.isTypeOnly)
    .map((i) => (i.moduleSpecifier as ts.StringLiteral).text);

/** Module, die im Browser nichts verloren haben (Server Actions ausgenommen). */
function serverModul(spez: string): boolean {
  if (/(^@\/server\/|\/server\/)actions\//.test(spez)) return false;
  if (spez === '@tcms/contract/basis') return false;
  return (
    /^@\/server\//.test(spez) ||
    /(^|\/)server\//.test(spez) ||
    /^@tcms\/(db|service|contract)(\/|$)/.test(spez) ||
    /^(node:|server-only$|next\/headers$)/.test(spez)
  );
}

describe('Client-Grenze', () => {
  it('Client-Komponenten importieren keine Servermodule', () => {
    const clients = QUELLEN.filter((d) => direktive(d.quelle) === 'use client');
    expect(clients.length).toBeGreaterThan(10);
    const verstoesse = clients.flatMap((d) =>
      importe(d.quelle)
        .filter(serverModul)
        .map((m) => `${d.pfad}: ${m}`),
    );
    expect(verstoesse).toEqual([]);
  });

  it('Selbsttest der Modulregel', () => {
    expect(serverModul('@/server/actions/portal-ereignis')).toBe(false);
    expect(serverModul('@/components/durchfuehrung/werte')).toBe(false);
    expect(serverModul('@tcms/domain')).toBe(false);
    expect(serverModul('@tcms/contract/basis')).toBe(false);
    for (const m of [
      '@/server/demo',
      '../../server/zeit',
      '@tcms/db',
      '@tcms/service',
      '@tcms/contract',
      '@tcms/contract/basis/x',
      '@tcms/contract/zeichen',
      'node:fs',
    ])
      expect(serverModul(m), m).toBe(true);
  });
});

// -----------------------------------------------------------------------------
// Formularbausteine (Befunde 32–35, 57, 58, 65, 67)
// -----------------------------------------------------------------------------

/** Verstöße gegen die Bausteinregeln in einer Datei, je „Zeile Regel“. */
function formularVerstoesse(pfad: string, q: ts.SourceFile): string[] {
  const out: string[] = [];
  const melde = (n: ts.Node, regel: string) =>
    out.push(`${pfad}:${q.getLineAndCharacterOfPosition(n.getStart(q)).line + 1} ${regel}`);
  const besuche = (n: ts.Node): void => {
    if (ts.isIdentifier(n) && n.text === 'useActionState' && pfad !== 'components/ui/formular.tsx')
      melde(n, 'useActionState statt useAktionsFormular/AktionsForm');
    if (ts.isStringLiteral(n) && /^key(down|up|press)$/.test(n.text))
      melde(n, 'eigener Tastatur-Listener statt Ebene/Modal');
    if (
      ts.isPropertyAccessExpression(n) &&
      n.name.text === 'length' &&
      ts.isCallExpression(n.expression) &&
      ts.isPropertyAccessExpression(n.expression.expression) &&
      n.expression.expression.name.text === 'trim' &&
      pfad.startsWith('components/') &&
      pfad !== 'components/ui/text.ts'
    )
      melde(n, 'trim().length statt textLage');
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) {
      const name = n.tagName.getText(q);
      const attribute = new Map(
        n.attributes.properties
          .filter(ts.isJsxAttribute)
          .map((a) => [
            a.name.getText(q),
            a.initializer && ts.isStringLiteral(a.initializer) ? a.initializer.text : null,
          ]),
      );
      const typ = attribute.get('type');
      if (name === 'dialog' && pfad !== 'components/ui/dialog.tsx')
        melde(n, '<dialog> statt Ebene/Modal');
      if (attribute.get('role') === 'dialog') melde(n, 'role="dialog" statt Ebene/Modal');
      if (name === 'input' && typ === 'number') melde(n, 'type="number"');
      if (name === 'input' && (typ === 'date' || typ === 'month') && !attribute.has('min'))
        melde(n, `type="${typ}" ohne min`);
      if (name === 'textarea' && attribute.has('maxLength'))
        melde(n, 'maxLength am mehrzeiligen Feld kürzt still');
      if (name === 'textarea' && pfad !== 'components/ui/textfeld.tsx')
        melde(n, '<textarea> statt ZaehlerFeld/Freitextfeld');
    }
    ts.forEachChild(n, besuche);
  };
  besuche(q);
  return out;
}

/** Ausnahmen mit Begründung (Datei und Regel, ohne Zeile). */
const FORMULAR_AUSNAHMEN: Record<string, string> = {
  'components/profil/profil-formular.tsx type="number"':
    'B2B-Anteil in ganzen Prozent (0–100), kein Betrag',
  'components/beschreibung/editor.tsx <textarea> statt ZaehlerFeld/Freitextfeld':
    'Textblöcke folgen nach dem Speichern dem neu geladenen Stand (defaultValue); die Action nennt die Grenze von 20.000 Zeichen',
};

describe('Formularbausteine', () => {
  const ohneZeile = (v: string) => v.replace(/:\d+ /, ' ');

  it('Formulare, Dialoge und Felder nutzen die gemeinsamen Bausteine', () => {
    const alle = QUELLEN.flatMap((d) => formularVerstoesse(d.pfad, d.quelle));
    expect(alle.filter((v) => !(ohneZeile(v) in FORMULAR_AUSNAHMEN))).toEqual([]);
    expect([...new Set(alle.map(ohneZeile))].sort()).toEqual(
      Object.keys(FORMULAR_AUSNAHMEN).sort(),
    );
  });

  it('Freitexte werden in den Server Actions nie gekürzt', () => {
    const treffer = QUELLEN.filter((d) =>
      /^server\/(actions\/|.*-daten\.ts$)/.test(d.pfad),
    ).flatMap((d) => [...d.text.matchAll(/\.trim\(\)\s*\.(slice|substring)\(/g)].map(() => d.pfad));
    expect(treffer).toEqual([]);
  });

  it('der Wächter erkennt die alten Muster (Selbsttest)', () => {
    const probe = ts.createSourceFile(
      'probe.tsx',
      `const [s, a] = useActionState(f, null);
       window.addEventListener('keydown', f);
       const n = text.trim().length;
       const x = <div role="dialog"><input type="number" /><input type="date" /><input type="month" min="1900-01" />
       <textarea maxLength={4000} /><dialog /></div>;`,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    expect(formularVerstoesse('components/probe.tsx', probe).map(ohneZeile)).toEqual([
      'components/probe.tsx useActionState statt useAktionsFormular/AktionsForm',
      'components/probe.tsx eigener Tastatur-Listener statt Ebene/Modal',
      'components/probe.tsx trim().length statt textLage',
      'components/probe.tsx role="dialog" statt Ebene/Modal',
      'components/probe.tsx type="number"',
      'components/probe.tsx type="date" ohne min',
      'components/probe.tsx maxLength am mehrzeiligen Feld kürzt still',
      'components/probe.tsx <textarea> statt ZaehlerFeld/Freitextfeld',
      'components/probe.tsx <dialog> statt Ebene/Modal',
    ]);
  });
});

// -----------------------------------------------------------------------------
// Farben: lesbar im hellen und im dunklen Design
// -----------------------------------------------------------------------------

/** Feste Textfarben, helle Flächen und Töne, die im dunklen Design unlesbar sind. */
const FESTE_FARBE = /#[0-9a-f]{6}\b|--brand-(?:50|100|700)\)/i;
/** Punkte und Diagrammflächen ohne Text darin. */
const OHNE_TEXT = /backgroundColor: '#(?:6d28d9|7c3aed)'|farbe: '#(?:10b981|f59e0b)'/;

/** Relative Leuchtdichte (WCAG) einer Farbe „r g b“. */
function leuchtdichte(rgb: number[]): number {
  const [r, g, b] = rgb.map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
const kontrast = (a: number[], b: number[]) => {
  const [x, y] = [leuchtdichte(a), leuchtdichte(b)].sort((m, n) => n - m);
  return (x! + 0.05) / (y! + 0.05);
};

describe('Farben im hellen und dunklen Design', () => {
  it('Bauteile legen keine Textfarbe und keine helle Fläche fest', () => {
    const treffer = QUELLEN.flatMap((d) =>
      d.text
        .split('\n')
        .map((z, i) => ({ z, ort: `${d.pfad}:${i + 1}` }))
        .filter(({ z }) => FESTE_FARBE.test(z) && !OHNE_TEXT.test(z))
        .map(({ z, ort }) => `${ort} ${z.trim()}`),
    );
    expect(treffer).toEqual([]);
  });

  it('Dunkle Textfarben der Stylesheets haben eine dunkle Variante oder eine eigene Fläche', () => {
    const css = ['taxtronik.css', 'app.css']
      .map((n) => readFileSync(join(SRC, 'app', n), 'utf8'))
      .join('\n')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    /** Je Selektor die zuletzt gesetzte Textfarbe und ob er eine eigene Fläche hat. */
    const regeln = new Map<string, { farbe?: string; flaeche?: boolean }>();
    for (const [, kopf, block] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
      for (const sel of kopf!.split(',').map((x) => x.trim().replace(/\s+/g, ' '))) {
        const r = regeln.get(sel) ?? {};
        const farbe = /(?:^|[;\s])color:\s*([^;]+);/.exec(block!)?.[1];
        if (farbe) r.farbe = farbe.trim();
        if (/background(-color)?:/.test(block!)) r.flaeche = true;
        regeln.set(sel, r);
      }
    expect(regeln.size).toBeGreaterThan(100);
    const ohneVariante = [...regeln].filter(
      ([sel, r]) =>
        !sel.startsWith('.dark') &&
        !r.flaeche &&
        /^#(?!fff)|--brand-(?:700|900)\)/i.test(r.farbe ?? '') &&
        !regeln.get(`.dark ${sel}`)?.farbe,
    );
    expect(ohneVariante.map(([sel, r]) => `${sel} ${r.farbe}`)).toEqual([]);
  });

  it('Text ist auf Karte und ausgewählter Fläche in beiden Designs lesbar', () => {
    const css = ['taxtronik.css', 'app.css']
      .map((n) => readFileSync(join(SRC, 'app', n), 'utf8'))
      .join('\n');
    const token = (dunkel: boolean): Map<string, string> => {
      const m = new Map<string, string>();
      for (const [, sel, block] of css.matchAll(/^(:root|\.dark) \{([^}]*)\}/gm))
        if (sel === ':root' || dunkel)
          for (const [, k, v] of block!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) m.set(k!, v!.trim());
      return m;
    };
    for (const dunkel of [false, true]) {
      const t = token(dunkel);
      const karte = t.get('--surface-card')!.split(' ').map(Number);
      /** Farbwert über der Karte: Token „r g b“, `rgb(var(--x) / a)`, `rgb(r g b / a)` oder Hex. */
      const farbe = (name: string): number[] => {
        const v = t.get(name) ?? '';
        const hex = /^#([0-9a-f]{6})$/i.exec(v);
        if (hex) return [0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16));
        const [, innen = v, alpha = '1'] = /^rgb\((.+?)(?: \/ ([\d.]+))?\)$/.exec(v) ?? [];
        const verweis = /^var\((--[\w-]+)\)$/.exec(innen);
        const rgb = verweis ? farbe(verweis[1]!) : innen.split(' ').map(Number);
        return rgb.map((x, i) => x * Number(alpha) + karte[i]! * (1 - Number(alpha)));
      };
      const paare: [string, string][] = [
        ['--text-primary', '--auswahl'],
        ['--text-muted', '--auswahl'],
        ['--ton-blau', '--auswahl'],
        ['--ton-rot', '--ton-rot-flaeche'],
        ...['--ton-rot', '--ton-gruen', '--ton-lila', '--ton-blau'].map((x): [string, string] => [
          x,
          '--surface-card',
        ]),
      ];
      for (const [vorn, hinten] of paare)
        expect(
          kontrast(farbe(vorn), farbe(hinten)),
          `${dunkel ? 'dunkel' : 'hell'}: ${vorn} auf ${hinten}`,
        ).toBeGreaterThanOrEqual(4.5);
    }
  });
});

// -----------------------------------------------------------------------------
// Server Actions: Sitzung vor Dienst und Datenbank
// -----------------------------------------------------------------------------

/** Einstiege, die den Akteur aus der Sitzung bilden (sonst Umleitung zur Anmeldung). */
const SITZUNG = [
  'brauchtKanzlei',
  'brauchtKanzleiFuer',
  'brauchtPortal',
  'demoAkteur',
  'fuehreAus',
  'kanzleiHandlung',
  'portalHandlung',
];
/** Zugriffe auf Dienst oder Datenbank. */
const ZUGRIFF =
  /\b(imDienst|imDemoDienst|imSystemdienst|mitTenant|liesDemo|liesImDienst|db)\s*[.(]/;

/** Server Actions ohne Sitzung, mit Begründung. */
const OHNE_SITZUNG: Record<string, string> = {
  'server/actions/sitzung.ts#anmelden':
    'die Anmeldung selbst (nur außerhalb von Produktion, TS-01)',
  'server/actions/sitzung.ts#abmelden': 'beendet nur die eigene Sitzung',
};

function aufrufe(n: ts.Node, q: ts.SourceFile): { name: string; pos: number }[] {
  const out: { name: string; pos: number }[] = [];
  const besuche = (k: ts.Node): void => {
    if (ts.isCallExpression(k) && ts.isIdentifier(k.expression))
      out.push({ name: k.expression.text, pos: k.getStart(q) });
    ts.forEachChild(k, besuche);
  };
  besuche(n);
  return out;
}

describe('Server Actions', () => {
  const actions = QUELLEN.filter((d) => direktive(d.quelle) === 'use server');

  it('jede Action bildet den Akteur aus der Sitzung, bevor sie Dienst oder Datenbank aufruft', () => {
    expect(actions.length).toBeGreaterThan(10);
    const fehler: string[] = [];
    let geprueft = 0;
    for (const { pfad, quelle } of actions) {
      // Lokale Helfer, die selbst die Sitzung lesen (z. B. `kanzlei(fd)`), zählen als Einstieg.
      const lokal = new Set(SITZUNG);
      const funktionen = quelle.statements.filter(ts.isFunctionDeclaration);
      for (let runde = 0; runde < 3; runde++)
        for (const f of funktionen)
          if (f.name && f.body && aufrufe(f.body, quelle).some((a) => lokal.has(a.name)))
            lokal.add(f.name.text);
      for (const f of funktionen) {
        const exportiert = f.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
        if (!exportiert || !f.name || !f.body) continue;
        const id = `${pfad}#${f.name.text}`;
        geprueft++;
        if (OHNE_SITZUNG[id]) continue;
        const erste = aufrufe(f.body, quelle).find((a) => lokal.has(a.name));
        if (!erste) {
          fehler.push(`${id}: ohne Sitzung`);
          continue;
        }
        const vorher = quelle.text.slice(f.body.getStart(quelle), erste.pos);
        if (ZUGRIFF.test(vorher)) fehler.push(`${id}: Dienst/Datenbank vor der Sitzung`);
      }
    }
    expect(geprueft).toBeGreaterThan(50);
    expect(fehler).toEqual([]);
    for (const id of Object.keys(OHNE_SITZUNG)) {
      const [pfad, name] = id.split('#');
      expect(
        actions.some((a) => a.pfad === pfad && a.text.includes(`function ${name}(`)),
        `Ausnahme ohne Action: ${id}`,
      ).toBe(true);
    }
  });
});

// -----------------------------------------------------------------------------
// Stichtagsfeld der Formulare und Schlüssel der Detailansichten
// -----------------------------------------------------------------------------

type JsxKopf = ts.JsxOpeningElement | ts.JsxSelfClosingElement;

function jsxKoepfe(q: ts.SourceFile): JsxKopf[] {
  const out: JsxKopf[] = [];
  const besuche = (n: ts.Node): void => {
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n);
    ts.forEachChild(n, besuche);
  };
  besuche(q);
  return out;
}

function attribut(k: JsxKopf, name: string): ts.JsxAttribute | undefined {
  return k.attributes.properties.find(
    (a): a is ts.JsxAttribute =>
      ts.isJsxAttribute(a) && ts.isIdentifier(a.name) && a.name.text === name,
  );
}

/** Ausdruck eines Attributs (`{…}`) bzw. sein Text (`"…"`). */
function wert(a: ts.JsxAttribute | undefined, q: ts.SourceFile): string | null {
  const i = a?.initializer;
  if (!i) return null;
  if (ts.isStringLiteral(i)) return i.text;
  return ts.isJsxExpression(i) && i.expression ? i.expression.getText(q) : null;
}

/**
 * Werte aller Formularfelder `stand` (verstecktes Feld oder `felder` eines Dialogs);
 * Datumsfelder dieses Namens sind Eingaben (Stand eines Landes).
 */
function standFelder(q: ts.SourceFile): string[] {
  const out: string[] = [];
  for (const k of jsxKoepfe(q)) {
    if (
      k.tagName.getText(q) === 'input' &&
      wert(attribut(k, 'type'), q) !== 'date' &&
      wert(attribut(k, 'name'), q) === 'stand'
    )
      out.push(wert(attribut(k, 'value'), q) ?? '');
  }
  const besuche = (n: ts.Node): void => {
    // Objekte mit dem Namen `felder`: Attribut eines Dialogs oder Variable dafür.
    const felder =
      (ts.isJsxAttribute(n) && ts.isIdentifier(n.name) && n.name.text === 'felder') ||
      (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && /felder$/i.test(n.name.text));
    if (felder && n.initializer) {
      const suche = (k: ts.Node): void => {
        if (ts.isPropertyAssignment(k) && k.name.getText(q) === 'stand')
          out.push(k.initializer.getText(q));
        ts.forEachChild(k, suche);
      };
      suche(n.initializer);
    }
    ts.forEachChild(n, besuche);
  };
  besuche(q);
  return out;
}

/** Komponenten, die ein ausgewähltes Objekt zeigen, ohne `key`. */
const AUSWAHL_ANSICHT = /(Drawer|Panel)$/;
function auswahlOhneKey(q: ts.SourceFile): string[] {
  return jsxKoepfe(q)
    .filter((k) => AUSWAHL_ANSICHT.test(k.tagName.getText(q)) && !attribut(k, 'key'))
    .map((k) => k.tagName.getText(q));
}

/**
 * Textfelder mit fester Grenze im Formular: Datei, `id`, Feld des Vertrags und, wo der
 * Vertrag kurze Entwürfe zulässt, die Mindestlänge des Dienstes für „Weiter“.
 */
const TCMS = 'app/staff/clients/[id]/tcms';
const GRENZFELDER: [string, string, { safeParse(w: unknown): { success: boolean } }, number?][] = [
  [`${TCMS}/ereignisse/page.tsx`, 'e-beschreibung', EreignisErfassenBodySchema.shape.beschreibung],
  [`${TCMS}/ereignisse/page.tsx`, 'wf-text', FolgeHinzufuegenBodySchema.shape.text],
  [
    `${TCMS}/feststellungen/page.tsx`,
    'f-sachverhalt',
    FeststellungErfassenBodySchema.shape.sachverhalt,
  ],
  [
    `${TCMS}/feststellungen/page.tsx`,
    'f-quelletext',
    FeststellungErfassenBodySchema.shape.quelleText,
  ],
  [`${TCMS}/feststellungen/[fid]/page.tsx`, 'w-ursache', WuerdigungBodySchema.shape.ursache],
  [
    `${TCMS}/feststellungen/[fid]/page.tsx`,
    '`n-${m.id}`',
    MassnahmeErledigenBodySchema.shape.nachweis,
  ],
  [`${TCMS}/feststellungen/[fid]/page.tsx`, 'e-steuerart', ErklaerungBodySchema.shape.steuerart],
  [`${TCMS}/feststellungen/[fid]/page.tsx`, 'e-zeitraum', ErklaerungBodySchema.shape.zeitraum],
  [
    'components/durchfuehrung/formulare.tsx',
    'fSachverhalt',
    GegenzeichnungFeststellungSchema.shape.sachverhalt,
  ],
  [
    'components/setup/schritte.tsx',
    'abgrenzung',
    TeilbereichSchrittSchema.shape.teilbereich.shape.abgrenzung,
    30,
  ],
  ['components/setup/schritte.tsx', '`ziel-${z.key}`', EntwurfZielSchema.shape.text, 20],
];

/** Elemente ohne eigene Rolle: Ein `aria-label` daran hat keine Wirkung. */
const OHNE_ROLLE = new Set(['span', 'div', 'p', 'strong', 'small', 'td']);
function labelOhneRolle(q: ts.SourceFile): string[] {
  return jsxKoepfe(q)
    .filter((k) => OHNE_ROLLE.has(k.tagName.getText(q)))
    .filter((k) => attribut(k, 'aria-label') && !attribut(k, 'role'))
    .map((k) => `<${k.tagName.getText(q)}> ${wert(attribut(k, 'aria-label'), q)}`);
}

describe('Formulare und Detailansichten', () => {
  it('Textfelder nennen die Grenzen des Vertrags', () => {
    const ist = GRENZFELDER.map(([pfad, id]) => {
      const { quelle } = QUELLEN.find((d) => d.pfad === pfad)!;
      const k = jsxKoepfe(quelle).find((x) => wert(attribut(x, 'id'), quelle) === id);
      const zahl = (name: string) => Number((k && wert(attribut(k, name), quelle)) ?? NaN);
      return k?.tagName.getText(quelle) === 'input'
        ? [id, zahl('minLength'), zahl('maxLength')]
        : [id, zahl('min'), zahl('max')];
    });
    const soll = GRENZFELDER.map(([, id, schema, min]) => {
      const gueltig = Array.from({ length: 5001 }, (_, n) => n).filter(
        (n) => schema.safeParse('a'.repeat(n)).success,
      );
      return [id, min ?? gueltig[0], gueltig.at(-1)];
    });
    expect(ist).toEqual(soll);
  });

  const probe = (text: string) =>
    ts.createSourceFile('probe.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  it('aria-label steht nur an Elementen mit Rolle', () => {
    expect(
      QUELLEN.flatMap(({ pfad, quelle }) => labelOhneRolle(quelle).map((x) => `${pfad}: ${x}`)),
    ).toEqual([]);
    expect(
      labelOhneRolle(
        probe('<><span aria-label="a" /><div role="img" aria-label="b" /><a aria-label="c" /></>'),
      ),
    ).toEqual(['<span> a']);
  });

  it('das Formularfeld „stand“ trägt überall standFeld (#60)', () => {
    const felder = QUELLEN.flatMap(({ pfad, quelle }) =>
      standFelder(quelle).map((w) => ({ pfad, w })),
    );
    expect(felder.length).toBeGreaterThan(8);
    // Das Portal kennt keine StaffSeite und schreibt dieselbe Regel aus.
    const leerImAktuellenStand = /(^|\.)standFeld$|^historisch \? .+ : ''$/;
    expect(felder.filter(({ w }) => !leerImAktuellenStand.test(w))).toEqual([]);
    expect(
      standFelder(
        probe(
          '<><X felder={{ stand: seite.standIso }} /><input name="stand" value={s.standIso} /></>',
        ),
      ),
    ).toEqual(['s.standIso', 'seite.standIso']);
  });

  it('Seiten geben Detailansichten einer Auswahl einen Schlüssel (#55)', () => {
    const seiten = QUELLEN.filter((d) => d.pfad.startsWith('app/') && d.pfad.endsWith('page.tsx'));
    expect(
      seiten.flatMap(({ pfad, quelle }) => auswahlOhneKey(quelle).map((k) => `${pfad}: ${k}`)),
    ).toEqual([]);
    expect(auswahlOhneKey(probe('<><ADrawer /><BPanel key={x} /><CPanel>1</CPanel></>'))).toEqual([
      'ADrawer',
      'CPanel',
    ]);
  });

  it('der Editor einer Durchführung bekommt den Stand als Angabe, nie als Schlüssel', () => {
    // Ein Schlüssel erzeugt ihn nach dem Speichern neu; die im Upload-Formular gewählte Datei
    // wäre dann weg.
    const stellen = QUELLEN.flatMap(({ quelle }) =>
      jsxKoepfe(quelle).filter((k) => k.tagName.getText(quelle) === 'DurchfuehrungEditor'),
    );
    expect(stellen).toHaveLength(2);
    for (const k of stellen) {
      expect(attribut(k, 'stand')).toBeTruthy();
      expect(attribut(k, 'key')).toBeFalsy();
    }
  });
});

// -----------------------------------------------------------------------------
// Gesperrte Bedienelemente nennen den Grund (Regel 4)
// -----------------------------------------------------------------------------

/**
 * Elemente mit `disabled` ohne Grund im Tooltip. Er steht am Element (`title`, `disabledGrund`)
 * oder an einem umschließenden (`Gesperrt`, `title`). Ein fester Text begründet nur eine feste
 * Sperre: Bei einer bedingten beschreibt er das Element, nicht den Grund.
 */
function sperrenOhneGrund(pfad: string, q: ts.SourceFile): string[] {
  const out: string[] = [];
  const nennt = (k: JsxKopf, name: string, fest = false) => {
    const i = attribut(k, name)?.initializer;
    return !!i && (fest || (ts.isJsxExpression(i) && !ts.isStringLiteralLike(i.expression!)));
  };
  for (const k of jsxKoepfe(q)) {
    const sperre = attribut(k, 'disabled');
    const name = k.tagName.getText(q);
    // Platzhalter einer Pflichtauswahl; während des Absendens zeigt der Knopf `aria-busy`.
    if (!sperre || name === 'option' || wert(sperre, q) === 'pending') continue;
    const immer = !sperre.initializer;
    let begruendet = nennt(k, 'title', immer) || nennt(k, 'disabledGrund', immer);
    for (let n: ts.Node = k.parent; !begruendet && n && !ts.isFunctionLike(n); n = n.parent)
      if (ts.isJsxElement(n) && n.openingElement !== k)
        begruendet = nennt(n.openingElement, 'title') || nennt(n.openingElement, 'grund');
    if (!begruendet)
      out.push(`${pfad}:${q.getLineAndCharacterOfPosition(k.getStart(q)).line + 1} <${name}>`);
  }
  return out;
}

describe('Gesperrte Bedienelemente (Regel 4)', () => {
  it('jedes nennt den Grund als Tooltip', () => {
    expect(QUELLEN.flatMap((d) => sperrenOhneGrund(d.pfad, d.quelle))).toEqual([]);
  });

  it('der Wächter erkennt fehlende Gründe (Selbsttest)', () => {
    const probe = ts.createSourceFile(
      'probe.tsx',
      `const a = (
        <div title="Karte">
          {x.map((y) => <button disabled>1</button>)}
          <button disabled={x} title={g}>2</button>
          <select disabled={x} title="Zuständigkeit" />
          <button disabled title="Folgt in Ausbaustufe B" />
          <span title={g}><input disabled={x} /></span>
          <Gesperrt grund={g}><SubmitButton disabled={x}>3</SubmitButton></Gesperrt>
          <FormDialog disabled={x} disabledGrund={g}><select disabled={y} /></FormDialog>
          <button disabled={pending}>4</button>
          <select><option value="" disabled>5</option></select>
        </div>
      );
      const b = <SubmitButton disabled={x || pending}>6</SubmitButton>;`,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    expect(sperrenOhneGrund('probe.tsx', probe)).toEqual([
      'probe.tsx:3 <button>',
      'probe.tsx:5 <select>',
      'probe.tsx:9 <select>',
      'probe.tsx:14 <SubmitButton>',
    ]);
  });
});

// -----------------------------------------------------------------------------
// Schmale Ansicht: Handy und kleine Fenster
// -----------------------------------------------------------------------------

/** Alle Regeln der Stylesheets, die bei `breite` gelten: Selektor → Eigenschaft → Wert. */
function regelnBei(breite: number): Map<string, Map<string, string>> {
  const css = ['taxtronik.css', 'app.css']
    .map((n) => readFileSync(join(SRC, 'app', n), 'utf8'))
    .join('\n')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const regeln = new Map<string, Map<string, string>>();
  const lies = (block: string) => {
    for (const [, kopf, inhalt] of block.matchAll(/([^{}]+)\{([^{}]*)\}/g))
      for (const sel of kopf!.split(',').map((x) => x.trim().replace(/\s+/g, ' '))) {
        const r = regeln.get(sel) ?? new Map<string, string>();
        for (const [, k, v] of inhalt!.matchAll(/([\w-]+):\s*([^;]+);/g)) r.set(k!, v!.trim());
        regeln.set(sel, r);
      }
  };
  // Reihenfolge wie im Stylesheet: Ein Block gilt an seiner Stelle, nicht erst am Ende.
  for (const [, bedingung, imBlock, frei] of css.matchAll(
    /@media\s*([^{]+)\{((?:[^{}]*\{[^{}]*\})*)\s*\}|([^{}]+\{[^{}]*\})/g,
  )) {
    if (frei) lies(frei);
    else {
      const max = /^\(max-width: (\d+)px\)\s*$/.exec(bedingung!)?.[1];
      if (max && breite <= Number(max)) lies(imBlock!);
    }
  }
  return regeln;
}

/**
 * Zeilen mit mehreren Feldern nebeneinander, die nicht umbrechen: Jedes Feld hat eine
 * Mindestbreite, zusammen ragen sie auf dem Handy über den Rand.
 */
function feldzeilenOhneUmbruch(q: ts.SourceFile): string[] {
  const out: string[] = [];
  const besuche = (n: ts.Node): void => {
    if (ts.isJsxElement(n)) {
      const klassen =
        /className="([^"]*)"/.exec(n.openingElement.getText(q))?.[1]?.split(' ') ?? [];
      const felder = n.children.filter(
        (c) =>
          (ts.isJsxElement(c) || ts.isJsxSelfClosingElement(c)) &&
          /^<(select|input)[^]*?className="input\b/.test(c.getText(q)),
      );
      if (
        klassen.some((k) => k === 'row' || k === 'row-between') &&
        felder.length > 1 &&
        !klassen.includes('feld-zeile') &&
        !/flexWrap: 'wrap'/.test(n.openingElement.getText(q))
      )
        out.push(`${q.getLineAndCharacterOfPosition(n.getStart(q)).line + 1}`);
    }
    ts.forEachChild(n, besuche);
  };
  besuche(q);
  return out;
}

describe('Schmale Ansicht', () => {
  const schmal = regelnBei(375);
  const breit = regelnBei(1280);

  it('die Navigation bleibt erreichbar', () => {
    expect(schmal.size).toBeGreaterThan(100);
    for (const sel of ['.app-sidebar', '.app-sidebar nav', '.app-sidebar .nav-footer'])
      expect(schmal.get(sel)?.get('display'), sel).not.toBe('none');
    expect(schmal.get('.app-shell')?.get('flex-direction')).toBe('column');
    expect(breit.get('.app-shell')?.get('flex-direction')).toBeUndefined();
  });

  it('Spalten stehen untereinander', () => {
    const spalten = [...schmal].filter(([sel]) => /^\.gc-\d+$/.test(sel));
    expect(spalten.length).toBeGreaterThan(5);
    expect(spalten.filter(([, r]) => r.get('grid-column') !== 'span 12').map(([s]) => s)).toEqual(
      [],
    );
    expect(breit.get('.gc-4')?.get('grid-column')).toBe('span 4');
  });

  it('Kennzahlen und Kartenköpfe laufen nicht über den Rand', () => {
    expect(schmal.get('.mini-kpis')?.get('grid-template-columns')).toContain('repeat(2');
    expect(schmal.get('.card-header')?.get('flex-wrap')).toBe('wrap');
    expect(schmal.get('.list-row')?.get('flex-wrap')).toBe('wrap');
    // Eine feste Spaltenzahl im Bauteil hebt die Regel des Stylesheets auf.
    const fest = QUELLEN.flatMap((d) =>
      [...d.text.matchAll(/gridTemplateColumns: 'repeat\((\d+)/g)]
        .filter(([, zahl]) => Number(zahl) > 2)
        .map(([treffer]) => `${d.pfad} ${treffer}`),
    );
    expect(fest).toEqual([]);
  });

  it('Zeilen mit mehreren Eingabefeldern brechen um', () => {
    expect(
      QUELLEN.flatMap(({ pfad, quelle }) =>
        feldzeilenOhneUmbruch(quelle).map((zeile) => `${pfad}:${zeile}`),
      ),
    ).toEqual([]);
    expect(schmal.get('.feld-zeile')?.get('flex-wrap')).toBe('wrap');
    expect(schmal.get('.feld-zeile > .input')?.get('flex')).toMatch(/^1 1 \d+rem$/);
    expect(breit.get('.feld-zeile')?.get('flex-wrap')).toBeUndefined();
  });

  it('Knopfleisten, Listenzeilen und Abschnittsköpfe brechen um', () => {
    for (const sel of [
      '.form-actions',
      '.list-row .row-between',
      '.details-box > summary:has(> .grow)',
    ])
      expect(schmal.get(sel)?.get('flex-wrap'), sel).toBe('wrap');
  });

  // Neben der Navigation bleibt dem Inhalt bei 1024 Pixeln weniger als auf einem Tablet.
  it('Schritte stehen nebeneinander nur, wenn ihre Titel Platz haben', () => {
    for (const breite of [375, 720, 1024, 1200]) {
      const regeln = regelnBei(breite);
      expect(regeln.get('.stepper')?.get('display'), `${breite}`).toBe('grid');
      expect(regeln.get('.stepper .step-line')?.get('display'), `${breite}`).toBe('none');
    }
    expect(breit.get('.stepper')?.get('display')).toBe('flex');
    expect(breit.get('.stepper-phasen .step')?.get('min-width')).toBe('min-content');
  });

  it('Auswahlfelder und Schrittleisten bleiben in ihrer Spalte', () => {
    for (const regeln of [schmal, breit]) {
      expect(regeln.get('select.input')?.get('max-width')).toBe('100%');
      expect(regeln.get('.steps-mini')?.get('flex-wrap')).toBe('wrap');
    }
  });
});

// -----------------------------------------------------------------------------
// Sprungziele: Was ein Klick öffnet, steht auch im Bild
// -----------------------------------------------------------------------------

describe('Sprungziele', () => {
  it('ein Link, der eine Erfassung öffnet, springt zu ihr', () => {
    const ohneSprung = QUELLEN.flatMap((d) =>
      [...d.text.matchAll(/\?(?:erfassen|aendern)=1(?=[^#])/g)].map(([t]) => `${d.pfad} ${t}`),
    );
    expect(ohneSprung).toEqual([]);
  });

  it('jedes Sprungziel gibt es', () => {
    const ids = new Set(
      QUELLEN.flatMap((d) => [...d.text.matchAll(/\bid[=:] ?["']([\w-]+)["']/g)].map(([, i]) => i)),
    );
    const ziele = QUELLEN.flatMap((d) =>
      [
        ...d.text.matchAll(
          /(?:href=|\{basis\}|\w=1|\(\)\})[^\s'"`]*["'`]?#([a-z][a-z0-9-]*)["'`]/g,
        ),
      ].map(([, ziel]) => ({ ort: d.pfad, ziel: ziel! })),
    );
    expect(ziele.length).toBeGreaterThan(3);
    expect(ziele.filter(({ ziel }) => !ids.has(ziel))).toEqual([]);
  });
});
