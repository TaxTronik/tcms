// Start von src/server.ts als eigener Prozess: fail closed bei ungültiger
// Konfiguration und bei einer Laufzeitverbindung als Superuser; mit der
// Laufzeitrolle (DB-Test) startet der Dienst und beantwortet /v1/health.

import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { connect, createServer, type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { vertragsstand } from '../vertragsstand';

const TSX = fileURLToPath(new URL('../../../../node_modules/tsx/dist/cli.mjs', import.meta.url));
const API = fileURLToPath(new URL('../..', import.meta.url));
const VERTRAG = fileURLToPath(new URL('../../../../packages/contract/src', import.meta.url));
const AKTIV = process.env.DB_TESTS === '1';
const APP_URL = process.env.DATABASE_URL;
const OWNER_URL = process.env.DATABASE_OWNER_URL;
const SUPER_URL = process.env.DATABASE_SUPERUSER_URL;
const TOKEN = randomBytes(32).toString('base64url');
const CODE_SCHLUESSEL = randomBytes(32).toString('base64url');
const SPKI = generateKeyPairSync('ed25519')
  .publicKey.export({ format: 'der', type: 'spki' })
  .toString('base64');

function freierPort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

interface Lauf {
  code: Promise<number | null>;
  ausgabe: () => string;
  beenden: (signal?: NodeJS.Signals) => void;
}

function starte(env: Record<string, string>): Lauf {
  const kind = spawn(process.execPath, [TSX, 'src/server.ts'], {
    cwd: API,
    // Bewusst ohne geerbte Umgebung: nur PATH und die Testwerte.
    env: { PATH: process.env.PATH ?? '', NODE_ENV: 'test', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let ausgabe = '';
  kind.stdout.on('data', (d: Buffer) => (ausgabe += d.toString()));
  kind.stderr.on('data', (d: Buffer) => (ausgabe += d.toString()));
  const code = new Promise<number | null>((resolve) => kind.on('exit', (c) => resolve(c)));
  return { code, ausgabe: () => ausgabe, beenden: (signal = 'SIGTERM') => kind.kill(signal) };
}

const zeilen = (text: string) =>
  text
    .split('\n')
    .filter((z) => z.startsWith('{'))
    .map((z) => JSON.parse(z) as Record<string, unknown>);

describe('server.ts', () => {
  it('beendet sich bei ungültiger Konfiguration mit Code 1, ohne Werte zu nennen', async () => {
    const platzhalter = 'bitte-durch-einen-zufaelligen-dienst-token-ersetzen';
    const lauf = starte({
      TCMS_SERVICE_TOKENS: `kanzlei:${TOKEN},kanzlei:${platzhalter}`,
      TCMS_CODE_SCHLUESSEL: CODE_SCHLUESSEL,
      TCMS_ACTOR_PUBLIC_KEYS: `kanzlei:kk-a:KANZLEI+SYSTEM=${SPKI}`,
      DATABASE_URL: 'postgresql://tcms_app:Zr8fQ2vLx9@127.0.0.1:1/tcms',
    });
    expect(await lauf.code).toBe(1);
    const ausgabe = lauf.ausgabe();
    expect(zeilen(ausgabe).at(-1)).toMatchObject({ ereignis: 'start_fehlgeschlagen' });
    expect(ausgabe).toContain('TCMS_SERVICE_TOKENS');
    for (const geheim of [TOKEN, platzhalter, 'Zr8fQ2vLx9', SPKI, CODE_SCHLUESSEL]) {
      expect(ausgabe).not.toContain(geheim);
    }
  }, 30_000);

  it('startet nicht mit einem Schlüssel ohne Aufrufer und Akteursarten (ADR §3.5)', async () => {
    const lauf = starte({
      TCMS_SERVICE_TOKENS: `kanzlei:${TOKEN}`,
      TCMS_CODE_SCHLUESSEL: CODE_SCHLUESSEL,
      TCMS_ACTOR_PUBLIC_KEYS: `kk-a=${SPKI}`,
      DATABASE_URL: 'postgresql://tcms_app:Zr8fQ2vLx9@127.0.0.1:1/tcms',
    });
    expect(await lauf.code).toBe(1);
    const letzte = zeilen(lauf.ausgabe()).at(-1);
    expect(letzte).toMatchObject({
      ereignis: 'start_fehlgeschlagen',
      fehler: 'KonfigurationsFehler',
    });
    expect(letzte!.meldung).toMatch(/TCMS_ACTOR_PUBLIC_KEYS: .*Eintrag 1 hat nicht die Form/);
    for (const geheim of [TOKEN, 'kk-a', SPKI]) expect(lauf.ausgabe()).not.toContain(geheim);
  }, 30_000);

  it('startet nicht ohne gültigen TCMS_CODE_SCHLUESSEL (H5), ohne Werte zu nennen', async () => {
    const gueltig = {
      TCMS_SERVICE_TOKENS: `kanzlei:${TOKEN}`,
      TCMS_ACTOR_PUBLIC_KEYS: `kanzlei:kk-a:KANZLEI+SYSTEM=${SPKI}`,
      DATABASE_URL: 'postgresql://tcms_app:Zr8fQ2vLx9@127.0.0.1:1/tcms',
    };
    for (const schluessel of [
      undefined,
      'bitte-durch-einen-zufaelligen-code-schluessel-ersetzen',
      'zu-kurz',
      TOKEN,
    ]) {
      const lauf = starte({
        ...gueltig,
        ...(schluessel === undefined ? {} : { TCMS_CODE_SCHLUESSEL: schluessel }),
      });
      expect(await lauf.code, String(schluessel).slice(0, 8)).toBe(1);
      const ausgabe = lauf.ausgabe();
      expect(ausgabe).toContain('TCMS_CODE_SCHLUESSEL');
      for (const geheim of [TOKEN, 'Zr8fQ2vLx9', SPKI]) expect(ausgabe).not.toContain(geheim);
    }
  }, 60_000);

  describe.skipIf(!AKTIV)('mit PostgreSQL (Bootstrap und Migration wie in Produktion)', () => {
    const basis = () => ({
      TCMS_SERVICE_TOKENS: `kanzlei:${TOKEN}`,
      TCMS_CODE_SCHLUESSEL: CODE_SCHLUESSEL,
      TCMS_ACTOR_PUBLIC_KEYS: `kanzlei:kk-a:KANZLEI+SYSTEM=${SPKI}`,
    });
    const passwort = (url: string) => decodeURIComponent(new URL(url).password);

    // Eigentümer (besitzt Tabellen) und Superuser (umgeht RLS) dürfen nie die
    // Laufzeitverbindung sein: pruefeLaufzeitverbindung aus @tcms/db.
    for (const [rolle, url] of [
      ['Eigentümerrolle tcms_owner', OWNER_URL],
      ['Superuser', SUPER_URL],
    ] as const) {
      it.skipIf(!url)(
        `verweigert den Start als ${rolle} (ADR §4)`,
        async () => {
          const lauf = starte({ ...basis(), DATABASE_URL: url!, PORT: String(await freierPort()) });
          expect(await lauf.code).toBe(1);
          expect(lauf.ausgabe()).toMatch(/Laufzeitverbindung abgewiesen/);
          expect(lauf.ausgabe()).not.toContain(TOKEN);
          // Entwicklungspasswörter gleichen dem Rollennamen, der genannt werden darf.
          const p = passwort(url!);
          if (p.length >= 4 && p !== new URL(url!).username) {
            expect(lauf.ausgabe()).not.toContain(p);
          }
        },
        30_000,
      );
    }

    it('belegter Port: start_fehlgeschlagen als JSON-Zeile, Code 1, kein Stack', async () => {
      const belegt = createServer();
      await new Promise<void>((resolve) => belegt.listen(0, '127.0.0.1', resolve));
      try {
        const lauf = starte({
          ...basis(),
          DATABASE_URL: APP_URL!,
          HOST: '127.0.0.1',
          PORT: String((belegt.address() as AddressInfo).port),
        });
        expect(await lauf.code).toBe(1);
        const ausgabe = lauf.ausgabe();
        expect(zeilen(ausgabe).at(-1)).toMatchObject({
          stufe: 'error',
          ereignis: 'start_fehlgeschlagen',
          code: 'EADDRINUSE',
        });
        expect(ausgabe).not.toMatch(/^\s+at |Unhandled/m);
        expect(ausgabe).not.toContain(TOKEN);
      } finally {
        await new Promise((resolve) => belegt.close(resolve));
      }
    }, 30_000);

    // Unter Windows beendet `kill('SIGTERM')` den Prozess hart (kein Signal-Handler,
    // Exit-Code null); das geordnete Beenden lässt sich dort nicht prüfen. Der
    // Dienst läuft nur im Linux-Image, dort und unter macOS läuft der Test.
    it.skipIf(process.platform === 'win32')(
      'startet als Laufzeitrolle tcms_app, beantwortet /v1/health und endet sauber',
      async () => {
        const port = await freierPort();
        const lauf = starte({
          ...basis(),
          DATABASE_URL: APP_URL!,
          HOST: '127.0.0.1',
          PORT: String(port),
        });
        try {
          let antwort: Response | undefined;
          for (let i = 0; i < 100 && !antwort; i++) {
            antwort = await fetch(`http://127.0.0.1:${port}/v1/health`, {
              headers: { authorization: `Bearer ${TOKEN}` },
            }).catch(async () => {
              await new Promise((r) => setTimeout(r, 100));
              return undefined;
            });
          }
          expect(antwort?.status).toBe(200);
          expect(await antwort!.json()).toEqual({
            ok: true,
            daten: {
              version: '0.1.0',
              vertragsstand: vertragsstand(VERTRAG),
              datenbank: 'ok',
            },
          });
          const ohne = await fetch(`http://127.0.0.1:${port}/v1/health`);
          expect(ohne.status).toBe(401);
        } finally {
          lauf.beenden();
        }
        expect(await lauf.code).toBe(0);
        const log = zeilen(lauf.ausgabe());
        expect(log.map((z) => z.ereignis)).toEqual(
          expect.arrayContaining(['gestartet', 'anfrage', 'beende']),
        );
        // Das Startprotokoll nennt, welcher Aufrufer welche Akteursarten bestätigen darf.
        expect(log.find((z) => z.ereignis === 'gestartet')).toMatchObject({
          aufrufer: 'kanzlei:KANZLEI+SYSTEM',
        });
        expect(lauf.ausgabe()).not.toContain(TOKEN);
        expect(lauf.ausgabe()).not.toContain(CODE_SCHLUESSEL);
      },
      30_000,
    );

    // Betriebe senden SIGTERM auch mehrfach (Orchestrierung, Strg+C im Terminal). Eine
    // laufende Anfrage bekommt trotzdem ihre Antwort; nur die Frist beendet sie vorzeitig.
    it.skipIf(process.platform === 'win32')(
      'weitere Signale während des Beendens brechen eine laufende Anfrage nicht ab',
      async () => {
        const port = await freierPort();
        const lauf = starte({
          ...basis(),
          DATABASE_URL: APP_URL!,
          HOST: '127.0.0.1',
          PORT: String(port),
        });
        const ereignis = (name: string) =>
          zeilen(lauf.ausgabe()).filter((z) => z.ereignis === name);
        try {
          await vi.waitFor(() => expect(ereignis('gestartet')).toHaveLength(1), 15_000);
          const verbindung = connect(port, '127.0.0.1');
          let antwort = '';
          verbindung.on('data', (d: Buffer) => (antwort += d.toString()));
          const zu = new Promise((r) => verbindung.on('close', r));
          verbindung.on('error', () => undefined); // ein Abbruch zeigt sich an der Antwort
          // Die letzte Kopfzeile fehlt noch: Für den Server läuft die Anfrage schon.
          verbindung.write(
            `GET /v1/health HTTP/1.1\r\nHost: dienst\r\nConnection: close\r\nAuthorization: Bearer ${TOKEN}\r\n`,
          );
          await new Promise((r) => setTimeout(r, 200));
          lauf.beenden();
          await vi.waitFor(() => expect(ereignis('beende')).toHaveLength(1), 5_000);
          for (const signal of ['SIGTERM', 'SIGINT', 'SIGINT'] as const) {
            lauf.beenden(signal);
            await new Promise((r) => setTimeout(r, 200));
          }
          verbindung.write('\r\n');
          await zu;
          expect(antwort).toMatch(/^HTTP\/1\.1 200 /);
        } finally {
          lauf.beenden();
        }
        expect(await lauf.code).toBe(0);
        expect(ereignis('beende')).toHaveLength(1);
        expect(ereignis('beende_erzwungen')).toEqual([]);
      },
      30_000,
    );
  });
});
