// scripts/akteur-schluessel.mjs: Ausgabe passt zu parseSchluesselListe und
// parsePrivatenSchluessel, signierte Bestätigungen sind prüfbar, nichts wird
// auf die Platte geschrieben.

import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  bodySha256,
  parsePrivatenSchluessel,
  parseSchluesselListe,
  pruefeAkteur,
  signiereAkteur,
  TCMS_AKTEUR_PROFIL,
} from '@tcms/contract';
import { describe, expect, it } from 'vitest';
import { JETZT, claims } from './hilfen';

const SKRIPT = fileURLToPath(new URL('../../../../scripts/akteur-schluessel.mjs', import.meta.url));
const ausfuehren = promisify(execFile);

const KANZLEI = ['--aufrufer', 'kanzlei', '--arten', 'KANZLEI+SYSTEM'];

async function lauf(args: string[] = KANZLEI) {
  const arbeit = await mkdtemp(join(tmpdir(), 'akteur-schluessel-'));
  const heim = await mkdtemp(join(tmpdir(), 'akteur-heim-'));
  try {
    const r = await ausfuehren(process.execPath, [SKRIPT, ...args], {
      cwd: arbeit,
      env: { PATH: process.env.PATH ?? '', HOME: heim },
    }).catch((e: { code: number; stdout: string; stderr: string }) => e);
    const geschrieben = [...(await readdir(arbeit)), ...(await readdir(heim))];
    const code = 'code' in r && typeof r.code === 'number' ? r.code : 0;
    return { code, stdout: r.stdout, stderr: r.stderr, geschrieben };
  } finally {
    await rm(arbeit, { recursive: true, force: true });
    await rm(heim, { recursive: true, force: true });
  }
}

function zerlege(stdout: string) {
  const zeilen = stdout.split('\n').filter((z) => z !== '' && !z.startsWith('#'));
  const kid = zeilen[0]!.replace(/^kid: /, '');
  return { kid, oeffentlich: zeilen[1]!, privat: zeilen[2]! };
}

describe('scripts/akteur-schluessel.mjs', () => {
  it('erzeugt ein Paar, das Dienst und kanzleikonsole lesen und das prüfbar signiert', async () => {
    const r = await lauf();
    expect(r.code).toBe(0);
    expect(r.geschrieben).toEqual([]);
    const { kid, oeffentlich, privat } = zerlege(r.stdout);
    expect(kid).toMatch(/^kk-\d{4}-\d{2}-\d{2}-[A-Za-z0-9_-]{8}$/);
    expect(oeffentlich.startsWith(`kanzlei:${kid}:KANZLEI+SYSTEM=`)).toBe(true);
    const liste = parseSchluesselListe(TCMS_AKTEUR_PROFIL, oeffentlich);
    const privateKey = parsePrivatenSchluessel(privat);
    const c = claims({ req: { m: 'GET', p: '/v1/ich', b: bodySha256(new Uint8Array()) } });
    const token = signiereAkteur(c, { kid, privateKey });
    const e = pruefeAkteur(token, {
      schluessel: liste,
      aufrufer: 'kanzlei',
      jetzt: JETZT,
      anfrage: { methode: 'GET', pfad: '/v1/ich', bodySha256: bodySha256(new Uint8Array()) },
    });
    expect(e.ok).toBe(true);
  });

  it('übernimmt einen gültigen kid und erzeugt jedes Mal neue Schlüssel', async () => {
    const mitKid = [...KANZLEI, '--kid', 'kk-2027.1'];
    const [a, b] = await Promise.all([lauf(mitKid), lauf(mitKid)]);
    expect(zerlege(a.stdout).kid).toBe('kk-2027.1');
    expect(zerlege(a.stdout).privat).not.toBe(zerlege(b.stdout).privat);
  });

  it('nennt dieselben Aufrufer und Akteursarten wie der Vertrag', async () => {
    for (const arten of ['KANZLEI', 'SYSTEM', 'MANDANT', 'SYSTEM+KANZLEI']) {
      const r = await lauf(['--aufrufer', 'probe-1', '--arten', arten]);
      const eintrag = [...parseSchluesselListe(TCMS_AKTEUR_PROFIL, zerlege(r.stdout).oeffentlich)];
      expect(eintrag[0]![1]).toMatchObject({ aufrufer: 'probe-1', arten: arten.split('+') });
    }
  });

  it('weist ungültige Argumente ab, ohne Schlüssel auszugeben', async () => {
    for (const args of [
      [],
      [...KANZLEI, '--kid', 'kk a'],
      [...KANZLEI, '--kid', 'x'.repeat(65)],
      [...KANZLEI, '--kid'],
      [...KANZLEI, '--unbekannt', 'x'],
      ['--aufrufer', 'kanzlei'],
      ['--arten', 'KANZLEI'],
      ['--aufrufer', 'Kanzlei', '--arten', 'KANZLEI'],
      ['--aufrufer', 'kanzlei', '--arten', 'ALLE'],
      ['--aufrufer', 'kanzlei', '--arten', 'KANZLEI+KANZLEI'],
      ['--aufrufer', 'portal', '--arten', 'MANDANT+KANZLEI'],
    ]) {
      const r = await lauf(args);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.stdout).toBe('');
    }
  });

  it('importiert kein Dateisystem-Modul', async () => {
    const quelle = await readFile(SKRIPT, 'utf8');
    expect(quelle).not.toMatch(/node:fs|from 'fs'|require\(/);
  });
});
