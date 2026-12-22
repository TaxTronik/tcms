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
//   Actions        Jede exportierte Server Action ('use server') bildet zuerst
//                  den Akteur der angemeldeten Person (Sitzung), bevor sie den
//                  Dienst oder die Datenbank aufruft. Ausnahmen begründet in
//                  OHNE_SITZUNG.
// =============================================================================

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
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
};

describe('Formularbausteine', () => {
  const ohneZeile = (v: string) => v.replace(/:\d+ /, ' ');

  it('Formulare, Dialoge und Felder nutzen die gemeinsamen Bausteine', () => {
    const alle = QUELLEN.flatMap((d) => formularVerstoesse(d.pfad, d.quelle));
    expect(alle.filter((v) => !(ohneZeile(v) in FORMULAR_AUSNAHMEN))).toEqual([]);
    expect(alle.map(ohneZeile).sort()).toEqual(Object.keys(FORMULAR_AUSNAHMEN).sort());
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
      'components/probe.tsx <dialog> statt Ebene/Modal',
    ]);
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
