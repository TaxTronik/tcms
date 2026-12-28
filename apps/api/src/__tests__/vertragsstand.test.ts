// Vertragsstand: hängt nur am Inhalt der Vertragsquellen, nicht an Tests oder
// Verwaltungsdateien; dieselbe Rechnung wie `sha256sum` über die Quellen.

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { vertragsstand } from '../vertragsstand';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

let ordner: string;
const schreibe = (pfad: string, inhalt: string) => {
  mkdirSync(dirname(join(ordner, pfad)), { recursive: true });
  writeFileSync(join(ordner, pfad), inhalt);
};

beforeEach(() => {
  ordner = mkdtempSync(join(tmpdir(), 'tcms-vertragsstand-'));
  schreibe('index.ts', 'a');
  schreibe('bereiche/b.ts', 'b');
});
afterEach(() => rmSync(ordner, { recursive: true, force: true }));

describe('vertragsstand', () => {
  it('ist der Hash der sortierten Liste aus Hash und Pfad', () => {
    expect(vertragsstand(ordner)).toBe(
      sha256(`${sha256('b')}  bereiche/b.ts\n${sha256('a')}  index.ts\n`),
    );
  });

  it('ändert sich mit Inhalt, Name und Zahl der Quellen', () => {
    const staende = [vertragsstand(ordner)];
    schreibe('index.ts', 'a2');
    staende.push(vertragsstand(ordner));
    renameSync(join(ordner, 'index.ts'), join(ordner, 'haupt.ts'));
    staende.push(vertragsstand(ordner));
    schreibe('neu.ts', '');
    staende.push(vertragsstand(ordner));
    expect(new Set(staende).size).toBe(4);
  });

  it('übergeht Tests und die Herkunftsangabe einer Kopie', () => {
    const vorher = vertragsstand(ordner);
    schreibe('__tests__/x.ts', 't');
    schreibe('bereiche/b.test.ts', 't');
    schreibe('basis/VENDOR.json', '{}');
    expect(vertragsstand(ordner)).toBe(vorher);
  });

  it('bricht ohne Quellen ab, statt den Hash der leeren Liste zu nennen', () => {
    const leer = join(ordner, 'leer');
    mkdirSync(leer);
    expect(() => vertragsstand(leer)).toThrow('keine Quellen');
  });

  it('findet die Quellen des echten Vertrags', () => {
    const quellen = fileURLToPath(new URL('../../../../packages/contract/src', import.meta.url));
    expect(vertragsstand(quellen)).toMatch(/^[0-9a-f]{64}$/);
  });
});
