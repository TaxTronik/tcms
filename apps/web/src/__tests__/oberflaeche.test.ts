// =============================================================================
// Statische Wächter der Demo-Oberfläche (apps/web/src, ohne Tests):
//
//   UI-Sprache     Texte (String-Literale, Template-Teile, JSX-Text) ohne die
//                  Formulierungen, die AGENTS.md („UI-Sprache“) ausschließt.
//   Client-Grenze  'use client'-Module importieren keine Servermodule (nur
//                  Server Actions aus `server/actions/`), weder Datenbank noch
//                  Dienstkern noch Node-Module.
//   Actions        Jede exportierte Server Action ('use server') bildet zuerst
//                  den Akteur der angemeldeten Person (Sitzung), bevor sie den
//                  Dienst oder die Datenbank aufruft. Ausnahmen begründet in
//                  OHNE_SITZUNG.
//   Stichtagsfeld  Das Formularfeld `stand` trägt nur `standFeld` (leer im
//                  aktuellen Stand), nie den Stichtag der Seite.
//   Auswahl        Detailansichten einer Auswahl (Drawer, Triage) haben einen
//                  `key`: Eingaben eines Objekts landen nie beim nächsten.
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
    for (const m of ['@/server/demo', '../../server/zeit', '@tcms/db', '@tcms/service', 'node:fs'])
      expect(serverModul(m), m).toBe(true);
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

describe('Formulare und Detailansichten', () => {
  const probe = (text: string) =>
    ts.createSourceFile('probe.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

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
});
