import { generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AufruferSchema } from '@tcms/contract';
import { describe, expect, it } from 'vitest';
import { AUFRUFER } from '../dienst-token';
import { KonfigurationsFehler, ladeKonfiguration } from '../konfiguration';

const spki = (k: KeyObject) => k.export({ format: 'der', type: 'spki' }).toString('base64');
const A = generateKeyPairSync('ed25519').publicKey;
const T1 = randomBytes(32).toString('base64url');
const T2 = randomBytes(48).toString('base64');
const C1 = randomBytes(32).toString('base64');
const C2 = randomBytes(32).toString('base64url');
const GUELTIG = {
  TCMS_SERVICE_TOKENS: `kanzlei:${T1},kanzlei:${T2}`,
  TCMS_CODE_SCHLUESSEL: `${C1},${C2}`,
  TCMS_ACTOR_PUBLIC_KEYS: `kanzlei:kk-2026-10:KANZLEI+SYSTEM=${spki(A)}`,
  DATABASE_URL: 'postgresql://tcms_app:Zr8fQ2vLx9@db.intern:5432/tcms',
};

function probleme(env: Record<string, string | undefined>): string[] {
  try {
    ladeKonfiguration(env);
  } catch (e) {
    expect(e).toBeInstanceOf(KonfigurationsFehler);
    // Kein Wert darf in der Meldung auftauchen.
    for (const wert of Object.values(env)) {
      if (wert && wert.length >= 8) expect((e as Error).message).not.toContain(wert);
    }
    return (e as KonfigurationsFehler).probleme;
  }
  return [];
}

function envAusDatei(pfad: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const zeile of readFileSync(pfad, 'utf8').split('\n')) {
    const m = /^([A-Z_]+)=(.*)$/.exec(zeile.trim());
    if (m) env[m[1]!] = m[2]!;
  }
  return env;
}

describe('ladeKonfiguration', () => {
  it('liest eine gültige Konfiguration mit Standardwerten für HOST und PORT', () => {
    const k = ladeKonfiguration(GUELTIG);
    expect(k.dienstTokens).toEqual([
      { aufrufer: 'kanzlei', token: T1 },
      { aufrufer: 'kanzlei', token: T2 },
    ]);
    // Reihenfolge bleibt: der erste Code-Schlüssel signiert neue Codes (Rotation).
    expect(k.codeSchluessel).toEqual([C1, C2]);
    expect([...k.akteurSchluessel.keys()]).toEqual(['kk-2026-10']);
    expect(k.host).toBe('0.0.0.0');
    expect(k.port).toBe(3200);
    expect(ladeKonfiguration({ ...GUELTIG, HOST: '127.0.0.1', PORT: '8080' })).toMatchObject({
      host: '127.0.0.1',
      port: 8080,
    });
  });

  it('liest TCMS_LOG_LEVEL (Standard info) und weist unbekannte Stufen ab', () => {
    expect(ladeKonfiguration(GUELTIG).logStufe).toBe('info');
    expect(ladeKonfiguration({ ...GUELTIG, TCMS_LOG_LEVEL: 'warn' }).logStufe).toBe('warn');
    for (const stufe of ['debug', 'INFO', '']) {
      expect(probleme({ ...GUELTIG, TCMS_LOG_LEVEL: stufe }).join(), stufe).toContain(
        'TCMS_LOG_LEVEL',
      );
    }
  });

  it('weist jede fehlende Pflichtvariable ab', () => {
    for (const name of Object.keys(GUELTIG)) {
      const env: Record<string, string> = { ...GUELTIG };
      delete env[name];
      expect(probleme(env).join(), name).toContain(name);
    }
  });

  it('ADR 0001 §8 nennt jede Pflichtvariable, den Code-Schlüssel mit Format, Rotation und Verlust', () => {
    const adr = readFileSync(
      new URL('../../../../docs/adr/0001-headless-dienst.md', import.meta.url),
      'utf8',
    );
    const betrieb = adr.slice(adr.indexOf('## 8. Betrieb'), adr.indexOf('## 9. '));
    expect(betrieb.length).toBeGreaterThan(1000);
    // Pflichtvariablen aus der Startprüfung selbst (fehlt → Problem), nicht aus einer Liste.
    const pflicht = probleme({}).map((p) => p.split(':')[0]!);
    expect(pflicht).toEqual(expect.arrayContaining(Object.keys(GUELTIG)));
    for (const name of pflicht) expect(betrieb, name).toContain(`\`${name}\``);
    const code = betrieb.slice(betrieb.indexOf('**Pflichtvariable `TCMS_CODE_SCHLUESSEL`'));
    for (const teil of [
      'nur `tcms-api`',
      'nicht an `tcms-migrate`',
      '32–512 Zeichen',
      'openssl rand -base64 32',
      '`NEU,ALT`',
      '7 Tagen',
      'Verlust oder Kompromittierung',
    ]) {
      expect(code, teil).toContain(teil);
    }
  });

  it('weist die Platzhalter der .env.example im Repo-Root ab', () => {
    // fileURLToPath statt `.pathname`: prozentkodiert und unter Windows `/D:/…`.
    const beispiel = envAusDatei(
      fileURLToPath(new URL('../../../../.env.example', import.meta.url)),
    );
    expect(Object.keys(beispiel)).toEqual(
      expect.arrayContaining([
        'TCMS_SERVICE_TOKENS',
        'TCMS_CODE_SCHLUESSEL',
        'TCMS_ACTOR_PUBLIC_KEYS',
        'DATABASE_URL',
      ]),
    );
    // Die Datei als Ganzes startet den Dienst nie.
    expect(probleme(beispiel).length).toBeGreaterThanOrEqual(3);
    for (const name of ['TCMS_SERVICE_TOKENS', 'TCMS_CODE_SCHLUESSEL', 'TCMS_ACTOR_PUBLIC_KEYS']) {
      expect(probleme({ ...GUELTIG, [name]: beispiel[name] }).join(), name).toContain(name);
    }
    // Die Entwicklungsverbindung (tcms_app:tcms_app) gilt in Produktion nicht.
    const db = { ...GUELTIG, DATABASE_URL: beispiel.DATABASE_URL!, NODE_ENV: 'production' };
    expect(probleme(db).join()).toMatch(/DATABASE_URL: .*Standardpasswort/);
  });

  it('weist Platzhalter ab, die die Längenregel erfüllen (TS-02)', () => {
    for (const platzhalter of [
      'bitte-durch-einen-langen-zufallswert-ersetzen',
      'bitte-durch-einen-zufaelligen-dienst-token-ersetzen',
      'ci-auth-secret-with-at-least-thirty-two-chars',
      'changeme-changeme-changeme-changeme',
      'example-token-example-token-example',
    ]) {
      expect(platzhalter.length).toBeGreaterThanOrEqual(32);
      const tokens = `kanzlei:${T1},kanzlei:${platzhalter}`;
      expect(probleme({ ...GUELTIG, TCMS_SERVICE_TOKENS: tokens }).join()).toMatch(/Platzhalter/);
    }
  });

  it('weist kurze, leere, doppelte, ungültige und einförmige Tokens ab', () => {
    const faelle: [string, RegExp][] = [
      [`kanzlei:${'a'.repeat(30)}B`, /kürzer/],
      [`kanzlei:${T1},kanzlei:`, /Eintrag 2 ist leer/],
      [`kanzlei:${T1},`, /Eintrag 2 hat nicht die Form/],
      [`,kanzlei:${T1}`, /Eintrag 1 hat nicht die Form/],
      [`kanzlei:${T1},kanzlei:${T1}`, /doppelt/],
      [`kanzlei:${T1} ${T1}`, /Zeichen/],
      [`kanzlei:${T1}"`, /Zeichen/],
      [`kanzlei:${T1}=x`, /Zeichen/],
      [`kanzlei:x:${T1}`, /Zeichen/],
      [`kanzlei:${'ab'.repeat(20)}`, /verschiedene/],
      [`kanzlei:${'x'.repeat(513)}`, /länger/],
      ['', /Eintrag 1 hat nicht die Form/],
    ];
    for (const [tokens, muster] of faelle) {
      expect(probleme({ ...GUELTIG, TCMS_SERVICE_TOKENS: tokens }).join(), tokens).toMatch(muster);
    }
  });

  it('TCMS_CODE_SCHLUESSEL (H5): dieselben Regeln wie Dienst-Tokens, nie gleich einem Token', () => {
    const faelle: [string, RegExp][] = [
      ['a'.repeat(30) + 'B', /kürzer/],
      [`${C1},`, /leer/],
      [`${C1},${C1}`, /doppelt/],
      [`${C1} x`, /Zeichen/],
      ['ab'.repeat(20), /verschiedene/],
      ['x'.repeat(513), /länger/],
      ['bitte-durch-einen-zufaelligen-code-schluessel-ersetzen', /Platzhalter/],
      ['geheimer-schluessel-geheimer-schluessel', /Platzhalter/],
      [`${C1},${T2}`, /gleicht einem Dienst-Token/],
    ];
    for (const [liste, muster] of faelle) {
      const p = probleme({ ...GUELTIG, TCMS_CODE_SCHLUESSEL: liste }).join();
      expect(p, liste.slice(0, 12)).toContain('TCMS_CODE_SCHLUESSEL');
      expect(p, liste.slice(0, 12)).toMatch(muster);
    }
  });

  it('weist ungültige Schlüssellisten ab (RSA, leer, doppelt)', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
    const eintrag = (kid: string, wert: string) => `kanzlei:${kid}:KANZLEI=${wert}`;
    for (const liste of [
      eintrag('kk-r', spki(rsa)),
      '',
      `${eintrag('kk-a', spki(A))},${eintrag('kk-a', spki(A))}`,
      eintrag('kk-a', 'xyz'),
    ]) {
      expect(probleme({ ...GUELTIG, TCMS_ACTOR_PUBLIC_KEYS: liste }).join()).toContain(
        'TCMS_ACTOR_PUBLIC_KEYS',
      );
    }
  });

  describe('Aufrufer (ADR §3.5)', () => {
    const B = generateKeyPairSync('ed25519').publicKey;
    const portalSchluessel = `portal:kk-portal:MANDANT=${spki(B)}`;
    const ZWEI = {
      ...GUELTIG,
      TCMS_SERVICE_TOKENS: `kanzlei:${T1},portal:${T2}`,
      TCMS_ACTOR_PUBLIC_KEYS: `${GUELTIG.TCMS_ACTOR_PUBLIC_KEYS},${portalSchluessel}`,
    };

    it('liest Kanzlei und Portal mit eigenen Tokens, Schlüsseln und Akteursarten', () => {
      const k = ladeKonfiguration(ZWEI);
      expect(k.dienstTokens.map((t) => t.aufrufer)).toEqual(['kanzlei', 'portal']);
      expect([...k.akteurSchluessel.values()].map((s) => [s.aufrufer, s.arten])).toEqual([
        ['kanzlei', ['KANZLEI', 'SYSTEM']],
        ['portal', ['MANDANT']],
      ]);
    });

    it('startet nicht mit Einträgen ohne Aufrufer oder Akteursarten', () => {
      const alt = { TCMS_SERVICE_TOKENS: T1, TCMS_ACTOR_PUBLIC_KEYS: `kk-a=${spki(A)}` };
      expect(probleme({ ...GUELTIG, ...alt })).toEqual([
        'TCMS_SERVICE_TOKENS: Eintrag 1 hat nicht die Form <aufrufer>:<token>',
        'TCMS_ACTOR_PUBLIC_KEYS: Schlüsselliste: Eintrag 1 hat nicht die Form <aufrufer>:<kid>:<Akteursarten>=…',
      ]);
      const gemischt = `${GUELTIG.TCMS_ACTOR_PUBLIC_KEYS},kk-portal=${spki(B)}`;
      expect(probleme({ ...GUELTIG, TCMS_ACTOR_PUBLIC_KEYS: gemischt }).join()).toMatch(
        /Eintrag 2 hat nicht die Form/,
      );
    });

    it('startet nicht, wenn der Portalschlüssel eine andere Art bestätigen dürfte', () => {
      for (const arten of ['MANDANT+KANZLEI', 'SYSTEM+MANDANT']) {
        const liste = ZWEI.TCMS_ACTOR_PUBLIC_KEYS.replace(':MANDANT=', `:${arten}=`);
        expect(probleme({ ...ZWEI, TCMS_ACTOR_PUBLIC_KEYS: liste }).join(), arten).toMatch(
          /Eintrag 2: MANDANT darf nur allein stehen/,
        );
      }
    });

    it('startet nicht, wenn einem Aufrufer Token oder Schlüssel fehlt', () => {
      expect(probleme({ ...ZWEI, TCMS_ACTOR_PUBLIC_KEYS: GUELTIG.TCMS_ACTOR_PUBLIC_KEYS })).toEqual(
        ['TCMS_SERVICE_TOKENS: Dienst-Token 2: Aufrufer ohne Akteurschlüssel'],
      );
      expect(probleme({ ...ZWEI, TCMS_SERVICE_TOKENS: `kanzlei:${T1}` })).toEqual([
        'TCMS_SERVICE_TOKENS: Akteurschlüssel 2: Aufrufer ohne Dienst-Token',
      ]);
      // Dasselbe Token für zwei Aufrufer hätte keinen eindeutigen Aufrufer.
      const gleich = `kanzlei:${T1},portal:${T1}`;
      expect(probleme({ ...ZWEI, TCMS_SERVICE_TOKENS: gleich }).join()).toMatch(/doppelt/);
    });

    it('Name des Aufrufers: dieselbe Form in Token- und Schlüsselliste', () => {
      for (const name of [
        'a',
        'worker-2',
        'x'.repeat(32),
        'A',
        '1a',
        '-a',
        'a_b',
        'x'.repeat(33),
        '',
      ]) {
        expect(AUFRUFER.test(name), name).toBe(AufruferSchema.safeParse(name).success);
      }
    });
  });

  it('weist ungültige Datenbank-URLs und Platzhalterpasswörter ab', () => {
    for (const url of [
      'mysql://u:p@h/db',
      'postgresql://tcms_app:pw@host',
      'keine url',
      'postgresql://tcms_app:bitte-ersetzen@db/tcms',
      'postgresql://tcms_app:changeme@db/tcms',
      'postgresql://tcms_app:%E0%A4%A@db/tcms',
    ]) {
      expect(probleme({ ...GUELTIG, DATABASE_URL: url }).join(), url).toContain('DATABASE_URL');
    }
  });

  it('weist in Produktion bekannte Standardpasswörter ab, in Entwicklung nicht', () => {
    const dev = 'postgresql://tcms:tcms@localhost:5433/tcms';
    expect(ladeKonfiguration({ ...GUELTIG, DATABASE_URL: dev }).datenbankUrl).toBe(dev);
    for (const url of [dev, 'postgresql://tcms_app@db/tcms', 'postgresql://x:postgres@db/tcms']) {
      expect(
        probleme({ ...GUELTIG, DATABASE_URL: url, NODE_ENV: 'production' }).join(),
        url,
      ).toMatch(/Standardpasswort/);
    }
  });

  it('weist ungültige HOST- und PORT-Werte ab', () => {
    for (const [name, wert] of [
      ['PORT', '0'],
      ['PORT', '65536'],
      ['PORT', '80a'],
      ['PORT', '-1'],
      ['PORT', ''],
      ['HOST', ''],
      ['HOST', 'a b'],
      ['HOST', 'host/pfad'],
    ] as const) {
      expect(probleme({ ...GUELTIG, [name]: wert }).join(), `${name}=${wert}`).toContain(name);
    }
  });
});
