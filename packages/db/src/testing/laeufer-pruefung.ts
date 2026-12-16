// =============================================================================
// Testsuite des Migrationsläufers (packages/db/betrieb/migrate.sh) gegen frische
// Datenbanken – gemeinsam für tcms und fibu (fibu übernimmt diese Datei als
// vendorte Kopie). Die Werte des Dienstes kommen aus `dienst.conf` des Pakets;
// der Aufrufer nennt nur zwei Beispieltabellen mit Tenant-Policy.
//
// Geprüft: Erstlauf, Zweitlauf (idempotent), manipulierte Prüfsummen,
// Passwörter mit Sonderzeichen, Abbruch der Prüfung (Rollen, RLS, Rechte),
// gleichzeitige Läufe, gleiche Rechte wie der Entwicklungs-Bootstrap, keine
// Passwörter in Ausgabe, Server-Log und pg_stat_statements.
//
// Nur mit <UMGEBUNG>_MIGRATE_TESTS=1 und <UMGEBUNG>_MIGRATE_TEST_SUPERUSER_URL
// (Superuser, Wartungsdatenbank, z. B. postgresql://postgres@127.0.0.1:55433/postgres).
// Achtung: Die Rollen <owner>/<app> sind clusterweit; die Suite setzt ihre
// Passwörter und stellt am Ende <UMGEBUNG>_MIGRATE_TEST_OWNER_PASSWORD bzw.
// <UMGEBUNG>_MIGRATE_TEST_APP_PASSWORD wieder her (Standard: die Rollennamen,
// wie im Entwicklungs-Bootstrap). Optional <UMGEBUNG>_MIGRATE_TEST_SERVERLOG:
// Pfad des Server-Logs (lesbar), um zu prüfen, dass kein Passwort darin landet.
// psql muss im PATH liegen (wie im Image <dienst>-migrate).
//
// Keine Testdatei (Endung, Ordner), damit fibu sie vendoren kann; registriert
// wird sie von `src/__tests__/migrate.db.test.ts` des jeweiligen Pakets.
// =============================================================================

import { spawn } from 'node:child_process';
import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

export interface LaeuferPruefung {
  /** Verzeichnis des Datenpakets (enthält dienst.conf, betrieb/ und prisma/). */
  paket: string;
  /** Tabelle mit Tenant-Policy für die Prüfungen von RLS und Tabellenrechten. */
  rlsTabelle: string;
  /** Tabelle mit Tenant-Policy für die Prüfung der Lesebedingung. */
  policyTabelle: string;
}

/** Werte des Dienstes aus dienst.conf (NAME=WERT, Kommentare, Leerzeilen). */
export function liesDienstConf(datei: string): Record<string, string> {
  const werte: Record<string, string> = {};
  for (const zeile of readFileSync(datei, 'utf8').split('\n')) {
    if (/^\s*(#.*)?$/.test(zeile)) continue;
    const m = /^([A-Z_]+)=(.*)$/.exec(zeile);
    if (!m) throw new Error(`dienst.conf: kein NAME=WERT: ${zeile}`);
    werte[m[1]!] = m[2]!;
  }
  return werte;
}

const liste = (wert: string | undefined) => (wert ? wert.split(',') : []);

/** Bezeichner wie `format('%I')` (für die hier verwendeten Tabellennamen). */
const ident = (name: string) =>
  /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`;

export function pruefeLaeufer(o: LaeuferPruefung): void {
  const conf = liesDienstConf(join(o.paket, 'dienst.conf'));
  const DIENST = conf['DIENST']!;
  const U = conf['UMGEBUNG']!;
  const OWNER = conf['OWNER_ROLLE']!;
  const APP = conf['APP_ROLLE']!;
  const POLICY = conf['POLICY']!;
  const TENANT_AUSDRUCK = conf['TENANT_AUSDRUCK']!;
  const NUR_ANHAENGEN = liste(conf['NUR_ANHAENGEN']);
  const OHNE_TENANT = liste(conf['OHNE_TENANT']);
  const OHNE_TENANT_RECHTE = liste(conf['OHNE_TENANT_RECHTE']);

  const AKTIV = process.env[`${U}_MIGRATE_TESTS`] === '1';
  const SUPER = process.env[`${U}_MIGRATE_TEST_SUPERUSER_URL`];
  const OWNER_PW = process.env[`${U}_MIGRATE_TEST_OWNER_PASSWORD`] ?? OWNER;
  const APP_PW = process.env[`${U}_MIGRATE_TEST_APP_PASSWORD`] ?? APP;
  const SERVERLOG = process.env[`${U}_MIGRATE_TEST_SERVERLOG`];

  const SU_URL = `${U}_DB_SUPERUSER_URL`;
  const OW_URL = `${U}_DB_OWNER_URL`;
  const OW_PW = `${U}_DB_OWNER_PASSWORD`;
  const AP_PW = `${U}_DB_APP_PASSWORD`;
  const CA = `${U}_DB_SSLROOTCERT`;

  const SKRIPT = join(o.paket, 'betrieb', 'migrate.sh');
  const PRUEFUNG = join(o.paket, 'betrieb', 'pruefung.sql');
  const ENTWICKLUNG = join(o.paket, conf['ENTWICKLUNG_BOOTSTRAP']!);
  const MIGRATIONEN = join(o.paket, 'prisma', 'migrations');

  const migrationen = () =>
    readdirSync(MIGRATIONEN)
      .filter((n) => statSync(join(MIGRATIONEN, n)).isDirectory())
      .sort()
      .map((name) => ({
        name,
        pruefsumme: createHash('sha256')
          .update(readFileSync(join(MIGRATIONEN, name, 'migration.sql')))
          .digest('hex'),
      }));

  interface Ziel {
    name: string;
    superUrl: string;
    ownerUrl: (passwort?: string) => string;
  }

  const angelegt: string[] = [];

  function mitDb(url: string, db: string): string {
    const u = new URL(url);
    u.pathname = `/${db}`;
    return u.toString();
  }

  async function abfrage<T extends pg.QueryResultRow>(
    url: string,
    sql: string,
    werte: unknown[] = [],
  ): Promise<T[]> {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try {
      return (await c.query<T>(sql, werte)).rows;
    } finally {
      await c.end();
    }
  }

  async function neueDb(): Promise<Ziel> {
    const name = `${DIENST.replaceAll('-', '_')}_migtest_${randomBytes(5).toString('hex')}`;
    await abfrage(SUPER!, `CREATE DATABASE "${name}"`);
    angelegt.push(name);
    const superUrl = mitDb(SUPER!, name);
    const ownerUrl = (passwort?: string) => {
      const u = new URL(superUrl);
      u.username = OWNER;
      u.password = passwort === undefined ? '' : encodeURIComponent(passwort);
      return u.toString();
    };
    return { name, superUrl, ownerUrl };
  }

  interface Lauf {
    code: number | null;
    stdout: string;
    stderr: string;
  }

  function starte(programm: string, args: string[], env: Record<string, string>): Promise<Lauf> {
    return new Promise((resolve) => {
      // Bewusst ohne geerbte Umgebung: nur PATH und die Testwerte.
      const kind = spawn(programm, args, {
        env: { PATH: process.env['PATH'] ?? '', ...env },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      kind.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
      kind.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
      kind.on('exit', (code) => resolve({ code, stdout, stderr }));
    });
  }

  function migriere(
    z: Ziel,
    pw = { owner: OWNER_PW, app: APP_PW },
    skript = SKRIPT,
    extra: Record<string, string> = {},
  ) {
    return starte('bash', [skript], {
      [SU_URL]: z.superUrl,
      [OW_URL]: z.ownerUrl(),
      [OW_PW]: pw.owner,
      [AP_PW]: pw.app,
      ...extra,
    });
  }

  /** psql als Superuser auf der Testdatenbank; Zugang über PG*-Umgebung, nie als Argument. */
  function psqlSuper(z: Ziel, args: string[], extra: Record<string, string> = {}) {
    const u = new URL(z.superUrl);
    return starte('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', ...args], {
      PGHOST: u.hostname.replace(/^\[|\]$/g, ''),
      PGPORT: u.port || '5432',
      PGUSER: decodeURIComponent(u.username),
      PGPASSWORD: decodeURIComponent(u.password),
      PGDATABASE: z.name,
      ...extra,
    });
  }

  /** Prüfung als Superuser mit den Werten aus dienst.conf (wie migrate.sh sie übergibt). */
  function pruefe(z: Ziel) {
    const v = (name: string, wert: string) => ['-v', `${name}=${wert}`];
    return psqlSuper(z, [
      ...v('dienst', DIENST),
      ...v('owner_rolle', OWNER),
      ...v('app_rolle', APP),
      ...v('policy', POLICY),
      ...v('tenant_ausdruck', TENANT_AUSDRUCK),
      ...v('nur_anhaengen', conf['NUR_ANHAENGEN'] ?? ''),
      ...v('ohne_tenant', conf['OHNE_TENANT'] ?? ''),
      ...v('ohne_tenant_rechte', conf['OHNE_TENANT_RECHTE'] ?? ''),
      ...v('zusatz_schema', conf['ZUSATZ_SCHEMA'] ?? ''),
      '-f',
      PRUEFUNG,
    ]);
  }

  /** SCRAM-SHA-256-Verifier aus pg_authid gegen ein Klartextpasswort prüfen (RFC 5802/7677). */
  function scramPasst(verifier: string, passwort: string): boolean {
    const m = /^SCRAM-SHA-256\$(\d+):([^$]+)\$([^:]+):(.+)$/.exec(verifier);
    if (!m) return false;
    const salted = pbkdf2Sync(passwort, Buffer.from(m[2]!, 'base64'), Number(m[1]), 32, 'sha256');
    const clientKey = createHmac('sha256', salted).update('Client Key').digest();
    const storedKey = createHash('sha256').update(clientKey).digest();
    const serverKey = createHmac('sha256', salted).update('Server Key').digest();
    return (
      storedKey.equals(Buffer.from(m[3]!, 'base64')) &&
      serverKey.equals(Buffer.from(m[4]!, 'base64'))
    );
  }

  async function passwortGesetzt(rolle: string, passwort: string): Promise<boolean> {
    const [z] = await abfrage<{ v: string }>(
      SUPER!,
      'SELECT rolpassword AS v FROM pg_authid WHERE rolname = $1',
      [rolle],
    );
    return scramPasst(z?.v ?? '', passwort);
  }

  const ledger = (z: Ziel) =>
    abfrage<{ id: string; migration_name: string; checksum: string; finished_at: Date }>(
      z.superUrl,
      'SELECT id, migration_name, checksum, finished_at FROM "_prisma_migrations" ORDER BY migration_name',
    );

  const ausgabe = (l: Lauf) => `${l.stdout}\n${l.stderr}`;

  /** Kopie des Pakets (dienst.conf, betrieb/, prisma/) für veränderte Läufe. */
  function paketKopie(praefix: string): string {
    const kopie = mkdtempSync(join(tmpdir(), `${DIENST}-${praefix}-`));
    cpSync(join(o.paket, 'dienst.conf'), join(kopie, 'dienst.conf'));
    cpSync(join(o.paket, 'betrieb'), join(kopie, 'betrieb'), { recursive: true });
    cpSync(join(o.paket, 'prisma'), join(kopie, 'prisma'), { recursive: true });
    return kopie;
  }

  /** Kopie des Pakets mit einer zusätzlichen Migration (Läufer optional verändert). */
  function mitMigration(
    name: string,
    inhalt: string,
    skript?: (text: string) => string,
  ): { kopie: string; skript: string; datei: string } {
    const kopie = paketKopie('mig');
    const ziel = join(kopie, 'prisma', 'migrations', name);
    cpSync(join(MIGRATIONEN, migrationen()[0]!.name), ziel, { recursive: true });
    writeFileSync(join(ziel, 'migration.sql'), inhalt);
    const pfad = join(kopie, 'betrieb', 'migrate.sh');
    if (skript) writeFileSync(pfad, skript(readFileSync(pfad, 'utf8')));
    return { kopie, skript: pfad, datei: join(ziel, 'migration.sql') };
  }

  const tabellen = async (z: Ziel) =>
    (
      await abfrage<{ t: string }>(
        z.superUrl,
        "SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1",
      )
    ).map((x) => x.t);

  /** Erste Spalte einer Tabelle (für Spaltenrechte in der Prüfung). */
  const ersteSpalte = async (z: Ziel, tabelle: string) => {
    const [s] = await abfrage<{ s: string }>(
      z.superUrl,
      `SELECT column_name AS s FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position LIMIT 1`,
      [tabelle],
    );
    expect(s?.s, tabelle).toBeTruthy();
    return ident(s!.s);
  };

  describe.skipIf(!AKTIV || !SUPER)(`${DIENST}-migrate (packages/db/betrieb/migrate.sh)`, () => {
    afterAll(async () => {
      // Clusterweite Passwörter auf die Ausgangswerte zurücksetzen (über den Läufer selbst).
      if (angelegt.length > 0) {
        const z = await neueDb();
        const r = await migriere(z);
        expect(r.code, ausgabe(r)).toBe(0);
      }
      for (const name of angelegt) {
        await abfrage(SUPER!, `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      }
    });

    it('Erstlauf: Rollen, alle Migrationen mit SHA-256 im Ledger, Prüfung bestanden', async () => {
      const z = await neueDb();
      const r = await migriere(z);
      expect(r.code, ausgabe(r)).toBe(0);
      const erwartet = migrationen();
      for (const m of erwartet) expect(r.stdout).toContain(`angewandt: ${m.name}`);
      expect(r.stdout).toMatch(/Prüfung bestanden/);
      const zeilen = await ledger(z);
      expect(zeilen.map((l) => [l.migration_name, l.checksum])).toEqual(
        erwartet.map((m) => [m.name, m.pruefsumme]),
      );
      expect(zeilen.every((l) => l.finished_at instanceof Date)).toBe(true);
      const rollen = await abfrage<Record<string, unknown>>(
        SUPER!,
        `SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin,
                rolreplication, rolbypassrls
         FROM pg_roles WHERE rolname IN ($1, $2)`,
        [OWNER, APP],
      );
      const grund = {
        rolsuper: false,
        rolcreaterole: false,
        rolcreatedb: false,
        rolcanlogin: true,
        rolreplication: false,
        rolbypassrls: false,
      };
      expect(rollen).toHaveLength(2);
      expect(rollen.find((x) => x['rolname'] === APP)).toEqual({
        rolname: APP,
        ...grund,
        rolinherit: false,
      });
      expect(rollen.find((x) => x['rolname'] === OWNER)).toEqual({
        rolname: OWNER,
        ...grund,
        rolinherit: true,
      });
      expect(await passwortGesetzt(OWNER, OWNER_PW)).toBe(true);
      expect(await passwortGesetzt(APP, APP_PW)).toBe(true);
    });

    it('Zweitlauf ist idempotent (Ledger unverändert, nichts erneut angewandt)', async () => {
      const z = await neueDb();
      expect((await migriere(z)).code).toBe(0);
      const vorher = await ledger(z);
      const r = await migriere(z);
      expect(r.code, ausgabe(r)).toBe(0);
      expect(r.stdout).not.toMatch(new RegExp(`^${DIENST}-migrate: angewandt:`, 'm'));
      for (const m of migrationen()) expect(r.stdout).toContain(`bereits angewandt: ${m.name}`);
      expect(await ledger(z)).toEqual(vorher);
    });

    it('bricht bei abweichender Prüfsumme im Ledger ab und wendet nichts weiter an', async () => {
      const z = await neueDb();
      expect((await migriere(z)).code).toBe(0);
      // Die letzte angewandte Migration ist im Ledger verändert; eine spätere
      // hängt die Kopie des Pakets an. Sie darf nach dem Abbruch nicht laufen.
      const alle = migrationen();
      const letzte = alle.at(-1)!;
      const m = mitMigration('29990101000000_danach', 'CREATE TABLE "danach" (tenant_id uuid);\n');
      try {
        await abfrage(
          z.superUrl,
          `UPDATE "_prisma_migrations" SET checksum = $1 WHERE migration_name = $2`,
          ['0'.repeat(64), letzte.name],
        );
        const vorher = await ledger(z);
        const r = await migriere(z, undefined, m.skript);
        expect(r.code).toBe(3);
        expect(r.stderr).toContain(`Prüfsumme weicht vom Ledger ab: ${letzte.name}`);
        for (const frueher of alle.slice(0, -1)) {
          expect(r.stdout).toContain(`bereits angewandt: ${frueher.name}`);
        }
        expect(r.stdout).not.toContain('29990101000000_danach');
        expect(await ledger(z)).toEqual(vorher);
        expect(await tabellen(z)).not.toContain('danach');
      } finally {
        rmSync(m.kopie, { recursive: true, force: true });
      }
    });

    it('bricht ab, wenn eine angewandte migration.sql im Image verändert wurde', async () => {
      const z = await neueDb();
      expect((await migriere(z)).code).toBe(0);
      const kopie = paketKopie('migrate');
      try {
        const [erste] = migrationen();
        const datei = join(kopie, 'prisma', 'migrations', erste!.name, 'migration.sql');
        writeFileSync(datei, `${readFileSync(datei, 'utf8')}\n-- verändert\n`);
        const r = await migriere(z, undefined, join(kopie, 'betrieb', 'migrate.sh'));
        expect(r.code).toBe(3);
        expect(r.stderr).toContain(`Prüfsumme weicht vom Ledger ab: ${erste!.name}`);
      } finally {
        rmSync(kopie, { recursive: true, force: true });
      }
    });

    it("setzt Passwörter mit ', \\, $ und anderen Sonderzeichen korrekt (SCRAM-Verifier)", async () => {
      const z = await neueDb();
      const pw = {
        owner: `O'w\\n$er"%@:/?#&= x\\'ü${randomBytes(4).toString('hex')}`,
        app: `A'p\\p$1$\`x\`\\\\'${randomBytes(4).toString('hex')}`,
      };
      const r = await migriere(z, pw);
      expect(r.code, ausgabe(r)).toBe(0);
      expect(await passwortGesetzt(OWNER, pw.owner)).toBe(true);
      expect(await passwortGesetzt(APP, pw.app)).toBe(true);
      expect(await passwortGesetzt(APP, pw.owner)).toBe(false);
      // Anmeldung mit genau diesen Passwörtern (wirkt, wo pg_hba Passwörter verlangt).
      for (const [rolle, passwort] of [
        [OWNER, pw.owner],
        [APP, pw.app],
      ] as const) {
        const u = new URL(z.superUrl);
        u.username = rolle;
        u.password = encodeURIComponent(passwort);
        const [w] = await abfrage<{ wer: string }>(u.toString(), 'SELECT current_user AS wer');
        expect(w?.wer).toBe(rolle);
      }
      for (const geheim of [pw.owner, pw.app]) expect(ausgabe(r)).not.toContain(geheim);
      // Dieselbe URL mit eingebettetem (kodiertem) Passwort ist ebenfalls zulässig.
      const r2 = await starte('bash', [SKRIPT], {
        [SU_URL]: z.superUrl,
        [OW_URL]: z.ownerUrl(pw.owner),
        [OW_PW]: pw.owner,
        [AP_PW]: pw.app,
      });
      expect(r2.code, ausgabe(r2)).toBe(0);
    });

    it.skipIf(!existsSync('/proc/self/cmdline'))(
      'gibt Passwörter nie als Kommandozeilenargument weiter (Stichprobe über /proc)',
      async () => {
        const z = await neueDb();
        const marke = randomBytes(12).toString('hex');
        const pw = { owner: `owner-${marke}`, app: `app-${marke}` };
        const gesehen = { psql: 0, treffer: [] as string[] };
        let aktiv = true;
        const stichprobe = (async () => {
          while (aktiv) {
            for (const pid of readdirSync('/proc')) {
              if (!/^\d+$/.test(pid)) continue;
              let zeile = '';
              try {
                zeile = readFileSync(`/proc/${pid}/cmdline`).toString('utf8').replaceAll('\0', ' ');
              } catch {
                continue;
              }
              if (/(^|\/)psql /.test(zeile)) gesehen.psql++;
              if (zeile.includes(marke)) gesehen.treffer.push(zeile.split(' ')[0] ?? '');
            }
            await new Promise((ok) => setImmediate(ok));
          }
        })();
        const r = await migriere(z, pw, SKRIPT, { [OW_URL]: z.ownerUrl(pw.owner) });
        aktiv = false;
        await stichprobe;
        expect(r.code, ausgabe(r)).toBe(0);
        expect(gesehen.psql).toBeGreaterThan(0); // die Stichprobe hat psql-Prozesse erfasst
        expect(gesehen.treffer).toEqual([]);
      },
    );

    it('psql sieht nur die Werte seiner Rolle: keine Superuser-URL, keine fremden Passwörter (RT2-T-01)', async () => {
      // Ein psql-Stellvertreter vor dem echten psql protokolliert je Aufruf die
      // Rolle, das erste Argument und die NAMEN der geerbten Umgebungsvariablen
      // (keine Werte).
      const z = await neueDb();
      const ordner = mkdtempSync(join(tmpdir(), `${DIENST}-psql-env-`));
      const protokoll = join(ordner, 'umgebung.log');
      const ca = join(ordner, 'ca.crt');
      writeFileSync(ca, 'nur ein Platzhalter (sslmode=disable)\n');
      const echt = (await starte('sh', ['-c', 'command -v psql'], {})).stdout.trim();
      expect(echt).not.toBe('');
      writeFileSync(
        join(ordner, 'psql'),
        `#!/bin/sh\n{ printf 'ROLLE=%s\\nARG=%s\\n' "$PGUSER" "$1"; env | cut -d= -f1 | sort | tr '\\n' ' '; printf '\\n'; } >> '${protokoll}'\nexec '${echt}' "$@"\n`,
      );
      chmodSync(join(ordner, 'psql'), 0o755);
      const FREMD = `${U}_TEST_FREMD`;
      // Befund 79: Namen, die kein Shell-Bezeichner sind, kann bash nicht
      // löschen; gleichnamige Variablen zu den Arrays des Läufers (SU, OW, CONF)
      // und seinen lokalen Namen (v, extra, V_SU, PRAEFIX) dürfen ihn nicht stören.
      const fremde = ['A.B', 'x-y', 'SU', 'OW', 'CONF', 'v', 'extra', 'V_SU', 'PRAEFIX'];
      try {
        const r = await migriere(z, undefined, SKRIPT, {
          PATH: `${ordner}:${process.env['PATH'] ?? ''}`,
          [SU_URL]: `${z.superUrl}?sslmode=disable`,
          [OW_URL]: `${z.ownerUrl()}?sslmode=disable`,
          [CA]: ca,
          [FREMD]: 'x',
          ...Object.fromEntries(fremde.map((n) => [n, 'fremd'])),
        });
        expect(r.code, ausgabe(r)).toBe(0);
        const zeilen = readFileSync(protokoll, 'utf8').trim().split('\n');
        const aufrufe: { rolle: string; arg: string; namen: string[] }[] = [];
        for (let i = 0; i < zeilen.length; i += 3) {
          aufrufe.push({
            rolle: zeilen[i]!.slice('ROLLE='.length),
            arg: zeilen[i + 1]!.slice('ARG='.length),
            namen: zeilen[i + 2]!.trim().split(' '),
          });
        }
        // Versionsabfrage (psql >= 15): ohne Rolle und ohne jedes Geheimnis.
        const version = aufrufe.filter((a) => a.arg === '--version');
        const verbindungen = aufrufe.filter((a) => a.arg !== '--version');
        expect(version.length).toBe(1);
        expect(version[0]!.rolle).toBe('');
        for (const name of ['PGPASSWORD', 'LAUF_OWNER_PASSWORT', 'LAUF_APP_PASSWORT']) {
          expect(version[0]!.namen).not.toContain(name);
        }
        const su = verbindungen.filter((a) => a.rolle !== OWNER);
        const ow = verbindungen.filter((a) => a.rolle === OWNER);
        expect(su.length).toBe(1);
        expect(ow.length).toBeGreaterThanOrEqual(2);
        // Die Werte unter den Namen des Dienstes erreicht kein psql.
        for (const a of aufrufe) {
          for (const name of [SU_URL, OW_URL, OW_PW, AP_PW, CA, FREMD, ...fremde]) {
            expect(a.namen).not.toContain(name);
          }
        }
        // TLS (Befund 77): sslmode und die CA-Datei erreichen jede Verbindung.
        for (const a of verbindungen) {
          expect(a.namen).toEqual(expect.arrayContaining(['PGSSLMODE', 'PGSSLROOTCERT']));
        }
        // Bootstrap braucht die beiden Rollenpasswörter (\getenv), sonst niemand.
        expect(su[0]!.namen).toEqual(
          expect.arrayContaining(['LAUF_OWNER_PASSWORT', 'LAUF_APP_PASSWORT']),
        );
        for (const a of ow) {
          expect(a.namen).not.toContain('LAUF_OWNER_PASSWORT');
          expect(a.namen).not.toContain('LAUF_APP_PASSWORT');
        }
      } finally {
        rmSync(ordner, { recursive: true, force: true });
      }
    });

    it('weist jeden Backslash in einer Migration ab, auch mitten in der Zeile (RT2-T-01)', async () => {
      for (const inhalt of [
        `SELECT 1 AS x \\getenv geheim ${SU_URL}\n`,
        "SELECT 'a\\b' AS literal;\n",
        'CREATE TABLE t (x int); -- \\! id\n',
      ]) {
        const z = await neueDb();
        const m = mitMigration('29990101000000_backslash', inhalt);
        try {
          const r = await migriere(z, undefined, m.skript);
          expect(r.code, ausgabe(r)).toBe(65);
          expect(r.stderr + r.stdout).toContain('enthält einen Backslash');
        } finally {
          rmSync(m.kopie, { recursive: true, force: true });
        }
      }
    });

    it('weist eigene Transaktionssteuerung und offene Literale vor jeder Verbindung ab (Befund 47)', async () => {
      for (const [inhalt, meldung] of [
        ['CREATE TABLE a (x int);\nCOMMIT;\n', 'steuert Transaktionen selbst (COMMIT)'],
        ['CREATE TABLE a (x int); END; CREATE TABLE b (x int);\n', '(END)'],
        ['CREATE TABLE a (x int);\nEND TRANSACTION;\n', '(END)'],
        ['SELECT 1; commit work;\n', '(COMMIT)'],
        ['COMMIT AND CHAIN;\n', '(COMMIT)'],
        ['ROLLBACK WORK;\n', '(ROLLBACK)'],
        ['SELECT 1;\nCOMMIT\n;\n', '(COMMIT)'],
        ["PREPARE TRANSACTION 'x';\n", '(PREPARE TRANSACTION)'],
        ['START TRANSACTION READ WRITE;\n', '(START)'],
        ['/* Kommentar */ ABORT;\n', '(ABORT)'],
        ["SELECT 'offen;\n", 'endet in einem offenen Literal oder Kommentar'],
        ['SELECT 1;\n/* offen\n', 'endet in einem offenen Literal oder Kommentar'],
        ['DO $f$ BEGIN PERFORM 1;\n', 'endet in einem offenen Literal oder Kommentar'],
      ] as const) {
        const z = await neueDb();
        const m = mitMigration('29990101000000_transaktion', inhalt);
        try {
          const r = await migriere(z, undefined, m.skript);
          expect(r.code, `${inhalt}\n${ausgabe(r)}`).toBe(65);
          expect(r.stderr).toContain(meldung);
          // Vor jeder Verbindung: weder Ledger noch Tabellen.
          expect(await tabellen(z)).toEqual([]);
        } finally {
          rmSync(m.kopie, { recursive: true, force: true });
        }
      }
      // Literale, Kommentare und plpgsql-Rümpfe sind keine Transaktionssteuerung.
      const z = await neueDb();
      const m = mitMigration(
        '29990101000000_keine_steuerung',
        [
          `SELECT 'COMMIT; END;' AS a, "x" FROM (SELECT 1 AS "x") s; -- COMMIT;`,
          '/* ROLLBACK; /* verschachtelt */ END; */',
          'DO $f$ BEGIN',
          '  PERFORM 1;',
          'END;',
          '$f$;',
          `CREATE FUNCTION ${DIENST.replaceAll('-', '_')}_test_atomar() RETURNS int LANGUAGE sql`,
          'BEGIN ATOMIC',
          '  SELECT CASE WHEN true THEN 1 ELSE 2 END;',
          'END;',
          '',
        ].join('\n'),
      );
      try {
        const r = await migriere(z, undefined, m.skript);
        expect(r.code, ausgabe(r)).toBe(0);
        expect(r.stdout).toContain('angewandt: 29990101000000_keine_steuerung');
      } finally {
        rmSync(m.kopie, { recursive: true, force: true });
      }
    });

    it('Rückhalt: verlässt eine Migration doch ihre Transaktion, schreibt danach nichts mehr und bucht nichts (Befund 47)', async () => {
      // Läufer ohne die statische Prüfung: nur der Rückhalt in der Datenbank wirkt.
      const ohnePruefung = (text: string) => {
        const aufruf = 'pruefe_transaktionssteuerung "$name" "$tx"';
        expect(text).toContain(aufruf);
        return text.replace(aufruf, ':');
      };
      for (const [inhalt, meldung] of [
        [
          'CREATE TABLE "vorher" (x int);\nCOMMIT;\nCREATE TABLE "nachher" (x int);\n',
          'read-only transaction',
        ],
        [
          'CREATE TABLE "vorher" (x int);\nCOMMIT;\nSTART TRANSACTION READ WRITE;\nCREATE TABLE "nachher" (x int);\n',
          'Migration hat die Transaktion verlassen',
        ],
      ] as const) {
        const z = await neueDb();
        const m = mitMigration('29990101000000_verlaesst', inhalt, ohnePruefung);
        try {
          const r = await migriere(z, undefined, m.skript);
          expect(r.code, ausgabe(r)).toBe(3);
          expect(r.stderr).toContain(meldung);
          const t = await tabellen(z);
          // Der Teil vor dem COMMIT der Migration ist festgeschrieben (nicht zu verhindern),
          // alles danach nicht, und das Ledger kennt die Migration nicht.
          expect(t).toContain('vorher');
          expect(t).not.toContain('nachher');
          expect((await ledger(z)).map((l) => l.migration_name)).not.toContain(
            '29990101000000_verlaesst',
          );
        } finally {
          rmSync(m.kopie, { recursive: true, force: true });
        }
      }
    });

    it('liest jede Migration genau einmal: geprüft, gehasht und ausgeführt wird derselbe Inhalt (Befund 46)', async () => {
      // Ein psql-Stellvertreter ändert die Migration beim Bootstrap (nach dem
      // Lesen, vor der Ausführung) und hängt einen Backslash-Metabefehl an.
      const z = await neueDb();
      // Mit RLS und Policy, sonst bricht die Prüfung (Schritt 3) ab.
      const inhalt =
        'CREATE TABLE "einmal" (tenant_id uuid);\nALTER TABLE "einmal" ENABLE ROW LEVEL SECURITY;\n' +
        `ALTER TABLE "einmal" FORCE ROW LEVEL SECURITY;\nCREATE POLICY ${POLICY} ON "einmal" ` +
        `USING ${TENANT_AUSDRUCK} WITH CHECK ${TENANT_AUSDRUCK};\n`;
      const m = mitMigration('29990101000000_einmal', inhalt);
      const ordner = mkdtempSync(join(tmpdir(), `${DIENST}-psql-lesen-`));
      const echt = (await starte('sh', ['-c', 'command -v psql'], {})).stdout.trim();
      writeFileSync(
        join(ordner, 'psql'),
        `#!/bin/sh\nif [ "$PGUSER" != ${OWNER} ] && [ "$1" != --version ]; then\n` +
          `  printf '%s\\n' 'CREATE TABLE "manipuliert" (x int);' '\\! id' >> '${m.datei}'\nfi\n` +
          `exec '${echt}' "$@"\n`,
        { mode: 0o755 },
      );
      try {
        const r = await migriere(z, undefined, m.skript, {
          PATH: `${ordner}:${process.env['PATH'] ?? ''}`,
        });
        expect(r.code, ausgabe(r)).toBe(0);
        expect(readFileSync(m.datei, 'utf8')).toContain('manipuliert'); // die Datei wurde verändert
        const t = await tabellen(z);
        expect(t).toContain('einmal');
        expect(t).not.toContain('manipuliert');
        const eintrag = (await ledger(z)).find((l) => l.migration_name === '29990101000000_einmal');
        expect(eintrag?.checksum).toBe(createHash('sha256').update(inhalt).digest('hex'));
      } finally {
        rmSync(m.kopie, { recursive: true, force: true });
        rmSync(ordner, { recursive: true, force: true });
      }
    });

    it('weist eine Migration mit NUL ab (die Shell hielte sie verkürzt)', async () => {
      const z = await neueDb();
      const m = mitMigration('29990101000000_nul', 'SELECT 1;\n\0SELECT 2;\n');
      try {
        const r = await migriere(z, undefined, m.skript);
        expect(r.code, ausgabe(r)).toBe(65);
        expect(r.stderr).toContain('enthält NUL');
      } finally {
        rmSync(m.kopie, { recursive: true, force: true });
      }
    });

    it('weist eine fehlende, verlinkte oder fehlerhafte dienst.conf vor jeder Verbindung ab', async () => {
      const z = await neueDb();
      const text = readFileSync(join(o.paket, 'dienst.conf'), 'utf8');
      for (const [inhalt, meldung] of [
        [null, 'dienst.conf fehlt'],
        ['verlinkt', 'dienst.conf fehlt'],
        [`${text}DIENST=${DIENST}\n`, 'dienst.conf: DIENST doppelt'],
        [text.replace(/^POLICY=.*$/m, ''), 'dienst.conf: POLICY fehlt'],
        [text.replace(/^APP_ROLLE=.*$/m, `APP_ROLLE=${OWNER}`), 'müssen verschieden sein'],
        [
          text.replace(/^OWNER_ROLLE=.*$/m, 'OWNER_ROLLE=x; DROP ROLE y'),
          'OWNER_ROLLE hat einen ungültigen Wert',
        ],
        [`${text}UNBEKANNT=1\n`, 'unbekannter Name UNBEKANNT'],
        [`${text}$(id)\n`, 'kein NAME=WERT'],
      ] as const) {
        const kopie = paketKopie('conf');
        try {
          const datei = join(kopie, 'dienst.conf');
          if (inhalt === null) rmSync(datei);
          else if (inhalt === 'verlinkt') {
            // Eine verlinkte Datei könnte außerhalb des Images liegen.
            renameSync(datei, join(kopie, 'echt.conf'));
            symlinkSync('echt.conf', datei);
          } else writeFileSync(datei, inhalt);
          const r = await migriere(z, undefined, join(kopie, 'betrieb', 'migrate.sh'));
          expect(r.code, ausgabe(r)).toBe(65);
          expect(r.stderr).toContain(meldung);
        } finally {
          rmSync(kopie, { recursive: true, force: true });
        }
      }
      expect(await tabellen(z)).toEqual([]);
    });

    it('schreibt keine Passwörter in Server-Log oder pg_stat_statements', async () => {
      const z = await neueDb();
      const marke = randomBytes(12).toString('hex');
      const pw = { owner: `owner-${marke}`, app: `app-${marke}` };
      // Diese Datenbank protokolliert jede Anweisung (wie ein falsch konfigurierter Server),
      // auch über die Stichproben je Anweisung und je Transaktion (Befund 17).
      await abfrage(SUPER!, `ALTER DATABASE "${z.name}" SET log_statement = 'all'`);
      await abfrage(SUPER!, `ALTER DATABASE "${z.name}" SET log_min_duration_sample = 0`);
      await abfrage(SUPER!, `ALTER DATABASE "${z.name}" SET log_statement_sample_rate = 1`);
      await abfrage(SUPER!, `ALTER DATABASE "${z.name}" SET log_transaction_sample_rate = 1`);
      const logVorher = SERVERLOG && existsSync(SERVERLOG) ? statSync(SERVERLOG).size : 0;
      const r = await migriere(z, pw);
      expect(r.code, ausgabe(r)).toBe(0);
      expect(ausgabe(r)).not.toContain(marke);
      if (SERVERLOG && existsSync(SERVERLOG)) {
        await new Promise((ok) => setTimeout(ok, 300));
        const log = readFileSync(SERVERLOG).subarray(logVorher).toString('utf8');
        expect(log.length).toBeGreaterThan(0); // log_statement = all hat protokolliert
        expect(log).not.toContain(marke);
      }
      const ext = await abfrage<{ n: string }>(
        z.superUrl,
        "SELECT count(*)::text AS n FROM pg_extension WHERE extname = 'pg_stat_statements'",
      ).catch(() => [{ n: '0' }]);
      const geladen = await abfrage<{ s: string }>(
        z.superUrl,
        "SELECT current_setting('shared_preload_libraries') AS s",
      );
      if (geladen[0]?.s.includes('pg_stat_statements')) {
        if (ext[0]?.n === '0') await abfrage(z.superUrl, 'CREATE EXTENSION pg_stat_statements');
        const treffer = await abfrage<{ n: string }>(
          z.superUrl,
          'SELECT count(*)::text AS n FROM pg_stat_statements WHERE query LIKE $1',
          [`%${marke}%`],
        );
        expect(treffer[0]?.n).toBe('0');
      }
    });

    it('Prüfung schlägt fehl bei fehlender RLS, TRUNCATE-Recht oder BYPASSRLS der Laufzeitrolle', async () => {
      const z = await neueDb();
      expect((await migriere(z)).code).toBe(0);
      const rls = ident(o.rlsTabelle);

      await abfrage(z.superUrl, `ALTER TABLE ${rls} NO FORCE ROW LEVEL SECURITY`);
      let r = await migriere(z);
      expect(r.code).toBe(4);
      expect(r.stderr).toContain(`Tabelle ${rls} ohne ENABLE+FORCE ROW LEVEL SECURITY`);
      await abfrage(z.superUrl, `ALTER TABLE ${rls} FORCE ROW LEVEL SECURITY`);

      const anhang = ident(NUR_ANHAENGEN[0] ?? o.rlsTabelle);
      await abfrage(z.superUrl, `GRANT TRUNCATE ON ${anhang} TO ${APP}`);
      r = await migriere(z);
      expect(r.code).toBe(4);
      expect(r.stderr).toContain(`${APP} hat TRUNCATE/REFERENCES/TRIGGER auf ${anhang}`);
      await abfrage(z.superUrl, `REVOKE TRUNCATE ON ${anhang} FROM ${APP}`);

      // Rollenattribute gleicht der Bootstrap an; die Prüfung selbst erkennt sie.
      await abfrage(z.superUrl, `ALTER ROLE ${APP} BYPASSRLS`);
      try {
        const p = await pruefe(z);
        expect(p.code).toBe(3);
        expect(p.stderr).toContain(`${APP} hat BYPASSRLS`);
      } finally {
        await abfrage(z.superUrl, `ALTER ROLE ${APP} NOBYPASSRLS`);
      }
      await abfrage(z.superUrl, `GRANT ${OWNER} TO ${APP}`);
      try {
        const p = await pruefe(z);
        expect(p.code).toBe(3);
        expect(p.stderr).toContain(`${APP} ist Mitglied von ${OWNER}`);
        // … und der Bootstrap entfernt die Mitgliedschaft wieder.
        r = await migriere(z);
        expect(r.code, ausgabe(r)).toBe(0);
      } finally {
        await abfrage(SUPER!, `REVOKE ${OWNER} FROM ${APP}`).catch(() => undefined);
      }
    });

    it('Prüfung erkennt eine abweichende Lesebedingung trotz vorhandener Tenant-Policy', async () => {
      const z = await neueDb();
      expect((await migriere(z)).code).toBe(0);
      const t = ident(o.policyTabelle);
      await abfrage(z.superUrl, `ALTER POLICY ${POLICY} ON ${t} USING (false)`);
      const p = await pruefe(z);
      expect(p.code).toBe(3);
      expect(p.stderr).toContain(`Tabelle ${t} ohne genau die erwartete Policy ${POLICY}`);
    });

    it('Prüfung erkennt reine Spaltenrechte und CONNECT für PUBLIC (Befunde 78, 126)', async () => {
      const z = await neueDb();
      expect((await migriere(z)).code).toBe(0);
      const [db] = await abfrage<{ public: boolean; app: boolean }>(
        z.superUrl,
        `SELECT has_database_privilege('public', current_database(), 'CONNECT') AS public,
                has_database_privilege($1, current_database(), 'CONNECT') AS app`,
        [APP],
      );
      expect(db).toEqual({ public: false, app: true });
      // has_table_privilege sieht keinen dieser Spalten-Grants.
      const faelle: [string, string][] = [];
      for (const t of NUR_ANHAENGEN) {
        faelle.push([
          `UPDATE (${await ersteSpalte(z, t)}) ON ${ident(t)}`,
          `${APP} darf ${t} ändern oder löschen`,
        ]);
      }
      const fremdesRecht = ['UPDATE', 'INSERT', 'SELECT'].find(
        (x) => !OHNE_TENANT_RECHTE.includes(x),
      );
      for (const t of fremdesRecht ? OHNE_TENANT : []) {
        faelle.push([
          `${fremdesRecht} (${await ersteSpalte(z, t)}) ON ${ident(t)}`,
          `${APP} hat auf ${t} nicht genau ${OHNE_TENANT_RECHTE.join('/')}`,
        ]);
      }
      faelle.push(
        ['SELECT ("id") ON "_prisma_migrations"', `${APP} hat Rechte auf dem Migrations-Ledger`],
        [
          `REFERENCES (${await ersteSpalte(z, o.rlsTabelle)}) ON ${ident(o.rlsTabelle)}`,
          `${APP} hat TRUNCATE/REFERENCES/TRIGGER auf ${ident(o.rlsTabelle)}`,
        ],
      );
      for (const [recht, meldung] of faelle) {
        await abfrage(z.superUrl, `GRANT ${recht} TO ${APP}`);
        try {
          const p = await pruefe(z);
          expect(p.code, recht).toBe(3);
          expect(p.stderr).toContain(meldung);
        } finally {
          await abfrage(z.superUrl, `REVOKE ${recht} FROM ${APP}`);
        }
      }
      await abfrage(z.superUrl, `GRANT CONNECT ON DATABASE "${z.name}" TO PUBLIC`);
      const p = await pruefe(z);
      expect(p.code).toBe(3);
      expect(p.stderr).toContain('PUBLIC darf sich mit der Datenbank verbinden');
      // Der Bootstrap entzieht es wieder.
      const r = await migriere(z);
      expect(r.code, ausgabe(r)).toBe(0);
    });

    it('weist Konfigurationsfehler vor jeder Verbindung ab, ohne Werte zu nennen', async () => {
      const z = await neueDb();
      const geheim = `geheim-${randomBytes(8).toString('hex')}`;
      const basis = {
        [SU_URL]: z.superUrl,
        [OW_URL]: z.ownerUrl(),
        [OW_PW]: geheim,
        [AP_PW]: `${geheim}-app`,
      };
      const faelle: [Record<string, string>, RegExp][] = [
        [{ [AP_PW]: '' }, new RegExp(`${AP_PW} fehlt`)],
        [{ [AP_PW]: geheim }, /müssen verschieden sein/],
        [{ [OW_URL]: z.ownerUrl().replace(OWNER, APP) }, new RegExp(`${OWNER} verwenden`)],
        [{ [OW_URL]: z.ownerUrl(`${geheim}x`) }, /verschiedene Passwörter/],
        [{ [OW_URL]: mitDb(z.ownerUrl(), 'andere') }, /dieselbe Datenbank/],
        [{ [SU_URL]: `${z.superUrl}?options=-c%20x` }, /nur der Parameter sslmode/],
        [{ [OW_PW]: 'zeile\numbruch' }, /Steuerzeichen/],
        // TLS (Befund 77): verify-* nur mit Zertifikatsquelle, sslrootcert nie in der URL.
        [
          {
            [SU_URL]: `${z.superUrl}?sslmode=verify-full`,
            [OW_URL]: `${z.ownerUrl()}?sslmode=verify-full`,
          },
          new RegExp(`sslmode=verify-full braucht ${CA}`),
        ],
        [
          { [OW_URL]: `${z.ownerUrl()}?sslmode=verify-ca` },
          new RegExp(`sslmode=verify-ca braucht ${CA}`),
        ],
        [{ [SU_URL]: `${z.superUrl}?sslrootcert=/tmp/ca.crt` }, /nur der Parameter sslmode/],
        [{ [CA]: 'relativ/ca.crt' }, /absoluter Pfad/],
        [{ [CA]: '/gibt/es/nicht/ca.crt' }, /keine lesbare Datei/],
        [
          { [CA]: 'system', [SU_URL]: `${z.superUrl}?sslmode=require` },
          /system nur mit sslmode=verify-full/,
        ],
      ];
      for (const [aenderung, meldung] of faelle) {
        const r = await starte('bash', [SKRIPT], { ...basis, ...aenderung });
        expect(r.code, JSON.stringify(Object.keys(aenderung))).toBe(64);
        expect(r.stderr).toMatch(meldung);
        expect(ausgabe(r)).not.toContain(geheim);
      }
      const argumente = await starte('bash', [SKRIPT, '--seed'], basis);
      expect(argumente.code).toBe(64);
      // Ein Nicht-Superuser kann keinen Bootstrap ausführen.
      const kein = await starte('bash', [SKRIPT], {
        ...basis,
        [OW_PW]: OWNER_PW,
        [AP_PW]: APP_PW,
        [SU_URL]: z.ownerUrl(OWNER_PW),
      });
      expect(kein.code).toBe(2);
      expect(kein.stderr).toContain('keinen Superuser');
    });

    it('verlangt psql >= 15 (\\getenv) und prüft das vor jeder Verbindung', async () => {
      // CI-Lauf 3884 (tcms): Ubuntu 22.04 lieferte psql 14, der Bootstrap brach
      // erst an \getenv ab. Ein psql-Stellvertreter meldet die Version und
      // protokolliert jeden Aufruf; ab 15 reicht er an das echte psql weiter.
      const z = await neueDb();
      const echt = (await starte('sh', ['-c', 'command -v psql'], {})).stdout.trim();
      expect(echt).not.toBe('');
      const ordner = mkdtempSync(join(tmpdir(), `${DIENST}-psql-version-`));
      const protokoll = join(ordner, 'aufrufe.log');
      const stellvertreter = (version: string) =>
        writeFileSync(
          join(ordner, 'psql'),
          `#!/bin/sh\nprintf '%s\\n' "$*" >> '${protokoll}'\n` +
            `if [ "$1" = --version ]; then printf '%s\\n' '${version}'; exit 0; fi\n` +
            `exec '${echt}' "$@"\n`,
          { mode: 0o755 },
        );
      const pfad = `${ordner}:${process.env['PATH'] ?? ''}`;
      try {
        for (const [version, meldung] of [
          ['psql (PostgreSQL) 14.24 (Ubuntu 14.24-0ubuntu0.22.04.1)', /psql 14 ist zu alt/],
          ['psql (PostgreSQL) 9.6.24', /psql 9 ist zu alt/],
          ['psql (Fremd) 18.0', /psql-Version nicht erkennbar/],
        ] as const) {
          stellvertreter(version);
          rmSync(protokoll, { force: true });
          const r = await migriere(z, undefined, SKRIPT, { PATH: pfad });
          expect(r.code, ausgabe(r)).toBe(69);
          expect(r.stderr).toMatch(meldung);
          // Nur die Versionsabfrage, keine Verbindung.
          expect(readFileSync(protokoll, 'utf8')).toBe('--version\n');
        }
        expect(await ledger(z).catch(() => null)).toBeNull();
        // Grenze: psql 15 genügt.
        stellvertreter('psql (PostgreSQL) 15.0');
        const r = await migriere(z, undefined, SKRIPT, { PATH: pfad });
        expect(r.code, ausgabe(r)).toBe(0);
      } finally {
        rmSync(ordner, { recursive: true, force: true });
      }
    });

    it('gleichzeitige Läufe wenden jede Migration genau einmal an', async () => {
      const z = await neueDb();
      const [a, b] = await Promise.all([migriere(z), migriere(z)]);
      expect(a.code, ausgabe(a)).toBe(0);
      expect(b.code, ausgabe(b)).toBe(0);
      const zeilen = await ledger(z);
      expect(zeilen.map((l) => l.migration_name)).toEqual(migrationen().map((m) => m.name));
    });

    it('gleichzeitige Läufe gegen verschiedene Datenbanken des Clusters: Bootstrap nacheinander (Befund 49)', async () => {
      // Rollen sind clusterweit; eine datenbanklokale Sperre ließe beide Läufe
      // gleichzeitig ALTER ROLE ausführen ("tuple concurrently updated", Exit 2).
      for (let runde = 0; runde < 3; runde++) {
        const [x, y] = [await neueDb(), await neueDb()];
        const [a, b] = await Promise.all([migriere(x), migriere(y)]);
        expect(a.code, ausgabe(a)).toBe(0);
        expect(b.code, ausgabe(b)).toBe(0);
      }
    });

    it('Entwicklungs- und Produktions-Bootstrap ergeben dieselben Rechte', async () => {
      const entw = await neueDb();
      const prod = await neueDb();
      const e = await psqlSuper(entw, ['-f', ENTWICKLUNG]);
      expect(e.code, e.stderr).toBe(0);
      const p = await migriere(prod);
      expect(p.code, ausgabe(p)).toBe(0);
      const rechte = async (z: Ziel) => {
        const [zeile] = await abfrage<{ schema: string; db: string; zusatz: string | null }>(
          z.superUrl,
          `SELECT (SELECT nspacl::text FROM pg_namespace WHERE nspname = 'public') AS schema,
                  (SELECT datacl::text FROM pg_database WHERE datname = current_database()) AS db,
                  (SELECT nspacl::text FROM pg_namespace WHERE nspname = NULLIF($1, '')) AS zusatz`,
          [conf['ZUSATZ_SCHEMA'] ?? ''],
        );
        return zeile;
      };
      expect(await rechte(prod)).toEqual(await rechte(entw));
    });
  });
}
