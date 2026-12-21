// =============================================================================
// Statische Prüfung des Rollen-Bootstraps – gemeinsam für tcms und fibu (fibu
// übernimmt diese Datei als vendorte Kopie). Eine Quelle für Entwicklung
// (ENTWICKLUNG_BOOTSTRAP aus dienst.conf) und Betrieb (betrieb/bootstrap.sql,
// Image <dienst>-migrate): prisma/init/rollen.psql. Ohne Datenbank; dass beide
// dieselben Rechte ergeben, prüft die Läufer-Suite (laeufer-pruefung.ts).
//
// Außerdem: Die gemeinsamen Dateien (Läufer, Bootstrap, Prüfung, Rollen)
// enthalten außerhalb von Kommentaren keinen Namen eines Dienstes; die Werte
// stehen nur in dienst.conf und im Entwicklungs-Bootstrap des Dienstes.
//
// Keine Testdatei (Endung, Ordner), damit fibu sie vendoren kann; registriert
// wird sie von `src/__tests__/bootstrap.test.ts` des jeweiligen Pakets.
// =============================================================================

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { liesDienstConf } from './laeufer-pruefung';

export function pruefeBootstrap(o: { paket: string }): void {
  const conf = liesDienstConf(join(o.paket, 'dienst.conf'));
  const ENTWICKLUNG = join(o.paket, conf['ENTWICKLUNG_BOOTSTRAP']!);
  const BETRIEB = join(o.paket, 'betrieb', 'bootstrap.sql');
  const PRUEFUNG = join(o.paket, 'betrieb', 'pruefung.sql');
  const ROLLEN = join(o.paket, 'prisma', 'init', 'rollen.psql');
  const MIGRATE = join(o.paket, 'betrieb', 'migrate.sh');

  const lies = (p: string) => readFileSync(p, 'utf8');
  /** Inhalt ohne SQL-Kommentarzeilen. */
  const anweisungen = (p: string) =>
    lies(p)
      .split('\n')
      .filter((z) => !z.trimStart().startsWith('--'))
      .join('\n');
  /** Ziele der `\ir`-Einbindungen, aufgelöst relativ zur Datei. */
  const einbindungen = (p: string) =>
    [...lies(p).matchAll(/^\\ir\s+(\S+)\s*$/gm)].map((m) => resolve(dirname(p), m[1]!));
  /** `\set`-Zeilen einer psql-Datei als Name → Wert. */
  const setzungen = (p: string) =>
    Object.fromEntries(
      [...anweisungen(p).matchAll(/^\\set\s+([a-z_]+)\s+(\S+)\s*$/gm)].map((m) => [m[1]!, m[2]!]),
    );

  const ROLLEN_DDL = /\b(CREATE|ALTER|DROP)\s+ROLE\b|\bGRANT\b|\bREVOKE\b|\bPASSWORD\b/i;

  describe('Rollen-Bootstrap', () => {
    it('Entwicklung und Betrieb binden genau dieselbe Rollendatei ein', () => {
      expect(einbindungen(ENTWICKLUNG)).toEqual([ROLLEN]);
      expect(einbindungen(BETRIEB)).toEqual([ROLLEN]);
    });

    it('der Entwicklungs-Bootstrap nennt genau die Rollen und das Zusatzschema aus dienst.conf', () => {
      const s = setzungen(ENTWICKLUNG);
      expect(s['owner_rolle']).toBe(conf['OWNER_ROLLE']);
      expect(s['app_rolle']).toBe(conf['APP_ROLLE']);
      expect(s['zusatz_schema']).toBe(conf['ZUSATZ_SCHEMA'] || undefined);
      // Entwicklungspasswörter gleich dem Rollennamen (wie die Läufer-Suite sie erwartet).
      expect(s['owner_passwort']).toBe(conf['OWNER_ROLLE']);
      expect(s['app_passwort']).toBe(conf['APP_ROLLE']);
    });

    it('Rollenattribute, Rechte und Passwörter stehen nur in rollen.psql', () => {
      expect(anweisungen(ENTWICKLUNG)).not.toMatch(ROLLEN_DDL);
      expect(anweisungen(BETRIEB)).not.toMatch(ROLLEN_DDL);
      const rollen = anweisungen(ROLLEN);
      expect(rollen).toMatch(
        /ALTER ROLE :"owner_rolle" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION\s+NOBYPASSRLS INHERIT;/,
      );
      expect(rollen).toMatch(
        /ALTER ROLE :"app_rolle" WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION\s+NOBYPASSRLS NOINHERIT;/,
      );
    });

    it('der Betrieb liest die Passwörter aus der Umgebung, nie als Literal', () => {
      const b = anweisungen(BETRIEB);
      expect(b).toMatch(/^\\getenv owner_passwort LAUF_OWNER_PASSWORT$/m);
      expect(b).toMatch(/^\\getenv app_passwort LAUF_APP_PASSWORT$/m);
      expect(b).not.toMatch(/\\set\s+(owner|app)_passwort/);
    });

    it('Passwörter nur per format(%L) und \\gexec, nach dem Abschalten von Log und Statistik', () => {
      const zeilen = anweisungen(ROLLEN).split('\n');
      const verwendung = zeilen
        .map((z, i) => ({ z, i }))
        .filter(({ z }) => /:'(owner|app)_passwort'/.test(z));
      expect(verwendung).toHaveLength(2);
      for (const { z } of verwendung) {
        expect(z).toMatch(
          /^SELECT pg_catalog\.format\('ALTER ROLE %I PASSWORD %L', :'(owner|app)_rolle', :'\1_passwort'\) \\gexec$/,
        );
      }
      const ersteVerwendung = Math.min(...verwendung.map((v) => v.i));
      const begin = zeilen.indexOf('BEGIN;');
      expect(begin).toBeGreaterThan(-1);
      expect(zeilen.filter((z) => z === 'BEGIN;')).toHaveLength(1);
      // Die Stichprobe je Transaktion zieht der Server beim BEGIN: vorher abschalten.
      const stichprobe = zeilen.indexOf('SET log_transaction_sample_rate = 0;');
      expect(stichprobe).toBeGreaterThan(-1);
      expect(stichprobe).toBeLessThan(begin);
      for (const pflicht of [
        "SET LOCAL log_statement = 'none';",
        'SET LOCAL log_min_duration_statement = -1;',
        'SET LOCAL log_min_duration_sample = -1;',
        'SET LOCAL log_statement_sample_rate = 0;',
        "SET LOCAL log_min_error_statement = 'panic';",
        'SET LOCAL log_duration = off;',
        'SET LOCAL track_activities = off;',
        'SET LOCAL auto_explain.log_min_duration = -1;',
        "SET LOCAL pg_stat_statements.track = 'none';",
        'SET LOCAL pg_stat_statements.track_utility = off;',
      ]) {
        const i = zeilen.indexOf(pflicht);
        expect(i, pflicht).toBeGreaterThan(begin);
        expect(i, pflicht).toBeLessThan(ersteVerwendung);
      }
      expect(zeilen).toContain('\\set VERBOSITY terse');
    });

    it('psql-Variablen gelangen nur gequotet in Anweisungen (:\'…\' oder :"…")', () => {
      // Ungequotet (`:name`) setzte psql den Wert als SQL-Text ein.
      const roh =
        /:(owner_rolle|app_rolle|owner_passwort|app_passwort|zusatz_schema|umgebung|dienst|policy|tenant_ausdruck|nur_anhaengen|ohne_tenant|ohne_tenant_rechte)\b/;
      for (const datei of [ROLLEN, BETRIEB, PRUEFUNG]) {
        expect(anweisungen(datei), datei).not.toMatch(roh);
      }
    });

    it('gleichzeitige Bootstraps sperren clusterweit (pg_authid), nicht je Datenbank', () => {
      const rollen = anweisungen(ROLLEN);
      const zeilen = rollen.split('\n');
      // Advisory-Locks gelten nur in einer Datenbank, die Rollen im ganzen Cluster.
      expect(rollen).not.toMatch(/pg_advisory/);
      const sperre = zeilen.indexOf(
        'LOCK TABLE pg_catalog.pg_authid IN SHARE UPDATE EXCLUSIVE MODE;',
      );
      expect(sperre).toBeGreaterThan(zeilen.indexOf('BEGIN;'));
      const ersteRollenAnweisung = zeilen.findIndex((z) => /\b(CREATE|ALTER) ROLE\b/.test(z));
      expect(sperre).toBeLessThan(ersteRollenAnweisung);
    });

    it('PUBLIC verliert CONNECT und TEMPORARY auf der Datenbank, nur die Rollen verbinden sich', () => {
      const rollen = anweisungen(ROLLEN);
      expect(rollen).toMatch(/'REVOKE TEMPORARY, CONNECT ON DATABASE %I FROM PUBLIC'/);
      expect(rollen).toMatch(
        /'GRANT CONNECT ON DATABASE %I TO %I, %I',\s+pg_catalog\.current_database\(\), :'owner_rolle', :'app_rolle'\) \\gexec/,
      );
    });

    it('der Läufer ruft psql nur ohne Verbindungsangaben in der Kommandozeile auf', () => {
      // Fortsetzungszeilen zusammenfügen, Kommentare weglassen.
      const zeilen = lies(MIGRATE)
        .replace(/\\\n\s*/g, '')
        .split('\n')
        .filter((z) => !z.trimStart().startsWith('#'));
      const exec = zeilen.filter((z) => /exec psql/.test(z));
      expect(exec).toEqual(['    exec psql -X -q -v ON_ERROR_STOP=1 "$@"']);
      const aufrufe = zeilen.filter((z) => /psql_als (SU|OW)\b/.test(z));
      expect(aufrufe.length).toBe(3);
      for (const z of aufrufe) {
        const args = /psql_als (?:SU|OW) (.*?)(?: \|\|.*)?$/.exec(z)![1]!;
        // Erlaubt: --env NAME, -v name="$VAR" bzw. "${CONF[NAME]}", -f Datei|-.
        const rest = args
          .replace(/--env LAUF_(OWNER|APP)_PASSWORT( |$)/g, '')
          .replace(/-v [a-z_]+="\$(\{CONF\[[A-Z_]+\]\}|[A-Z_]+)"( |$)/g, '')
          .replace(/-f ("\$(BOOTSTRAP|PRUEFUNG)"|-)$/, '');
        expect(rest, z).toBe('');
      }
    });

    it('die gemeinsamen Dateien nennen außerhalb von Kommentaren keinen Dienst', () => {
      const ohneKommentar = (p: string, kommentar: string) =>
        lies(p)
          .split('\n')
          .filter((z) => !z.trimStart().startsWith(kommentar))
          .join('\n');
      const dienste = /\b(tcms|fibu|TCMS|FIBU)[_.-]|\b(tcms|fibu)\b/;
      for (const [datei, kommentar] of [
        [MIGRATE, '#'],
        [BETRIEB, '--'],
        [PRUEFUNG, '--'],
        [ROLLEN, '--'],
      ] as const) {
        expect(ohneKommentar(datei, kommentar), datei).not.toMatch(dienste);
      }
    });
  });
}
