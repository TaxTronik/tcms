// =============================================================================
// Start des Dienstes: Konfiguration prüfen (fail closed), Laufzeitverbindung
// prüfen (`pruefeLaufzeitverbindung` aus @tcms/db), jti-Aufräumen starten,
// Node-Server auf HOST:PORT (Standard 0.0.0.0:3200), geordnetes Beenden auf
// SIGTERM/SIGINT (laufende Anfragen höchstens 20 s, `beenden.ts`).
//
// Mandantenkontext: ausschließlich `mitTenant` aus @tcms/db (eine einzige
// Implementierung). Der `pg`-Pool derselben Laufzeitverbindung dient nur dem
// nicht mandantengebundenen `akteur_jti` und dem Ping des Health-Checks; der
// Ping prüft zusätzlich den Pool der Fachanfragen (`pruefeLaufzeitpool`).
//
// Produktion startet das Bundle `dist/server.mjs` mit `node` (scripts/build.mjs,
// ADR 0001 §8); `pnpm api` startet in der Entwicklung über tsx.
// =============================================================================

import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createAdaptorServer } from '@hono/node-server';
import { mitTenant, pruefeLaufzeitpool, pruefeLaufzeitverbindung, TenantFehler } from '@tcms/db';
import { erzeugeCodeSchluessel } from '@tcms/service';
import pg from 'pg';
import { geordnetBeenden } from './beenden';
import { erzeugeDienst } from './dienst';
import { beschreibeAufrufer } from './dienst-token';
import { PgJti, starteJtiAufraeumen } from './jti';
import { KonfigurationsFehler, ladeKonfiguration } from './konfiguration';
import { jsonLogger, type Logger } from './log';
import { MAX_VERBINDUNGEN, SERVER_OPTIONEN } from './verbindung';
import { vertragsstand } from './vertragsstand';

/** Beim Bündeln gesetzt (TCMS-Version = Image-Tag); in der Entwicklung aus package.json. */
declare const __TCMS_VERSION__: string | undefined;
/** Beim Bündeln gesetzt; in der Entwicklung aus den Quellen des Vertrags. */
declare const __TCMS_VERTRAGSSTAND__: string | undefined;

function dienstVersion(): string {
  if (typeof __TCMS_VERSION__ === 'string') return __TCMS_VERSION__;
  const paket = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  };
  return paket.version;
}

function dienstVertragsstand(): string {
  if (typeof __TCMS_VERTRAGSSTAND__ === 'string') return __TCMS_VERTRAGSSTAND__;
  return vertragsstand(fileURLToPath(new URL('../../../packages/contract/src', import.meta.url)));
}

let log: Logger = jsonLogger();

async function starte() {
  const konfiguration = ladeKonfiguration(process.env);
  log = jsonLogger(undefined, undefined, konfiguration.logStufe);
  const version = dienstVersion();
  const stand = dienstVertragsstand();

  // Fail closed: Superuser, BYPASSRLS oder Tabelleneigentum der Laufzeitrolle
  // (DATABASE_URL, dieselbe Variable wie oben geprüft) verhindern den Start.
  await pruefeLaufzeitverbindung();

  const pool = new pg.Pool({
    connectionString: konfiguration.datenbankUrl,
    max: 10,
    connectionTimeoutMillis: 2000,
    idleTimeoutMillis: 30_000,
    // Kurze Abfragen (jti, Ping): Eine an der Datenbank hängende Abfrage gibt
    // ihre Verbindung nach 10 s zurück, statt `pool.end()` beim Beenden
    // unbegrenzt aufzuhalten (das Beenden hat zusätzlich eine Frist).
    query_timeout: 10_000,
    // Tote Verbindungen erkennen, bevor eine Anfrage sie bekommt (wie @tcms/db).
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });
  pool.on('error', (e) => log.schreibe('error', 'db_pool_fehler', { fehler: e.name }));

  const jti = new PgJti(pool);
  const stoppeAufraeumen = starteJtiAufraeumen(jti, { log });
  const app = erzeugeDienst({
    konfiguration: {
      dienstTokens: konfiguration.dienstTokens,
      akteurSchluessel: konfiguration.akteurSchluessel,
      version,
      vertragsstand: stand,
    },
    // Echte Uhr; TCMS_DEMO_TODAY wirkt nie im Dienst (ADR §7).
    uhr: { jetzt: () => new Date() },
    // Schlüssel der Bestätigungscodes (H5): nur im Speicher, nie im Log.
    codes: erzeugeCodeSchluessel(konfiguration.codeSchluessel),
    jti,
    daten: {
      mitTenant,
      // Beide Pools: Dieser meldet „ok", sobald die Datenbank neue Verbindungen
      // annimmt, auch wenn der Pool der Fachanfragen blockiert ist.
      ping: async () => {
        await Promise.all([pool.query('SELECT 1'), pruefeLaufzeitpool()]);
      },
    },
    log,
  });

  const server = createAdaptorServer({
    fetch: app.fetch,
    hostname: konfiguration.host,
    // Langsame Clients begrenzen (Header 10 s, ganze Anfrage 30 s, Prüfraster 1 s).
    serverOptions: { ...SERVER_OPTIONEN },
  });
  (server as Server).maxConnections = MAX_VERBINDUNGEN;
  const beende = geordnetBeenden({
    // createAdaptorServer ohne eigenes createServer liefert einen http.Server.
    server: server as Server,
    log,
    aufraeumen: async () => {
      stoppeAufraeumen();
      await pool.end();
    },
    ende: (code) => process.exit(code),
  });
  // `on`, nicht `once`: Ohne Behandlung beendete ein weiteres Signal den Prozess sofort,
  // und die laufende Anfrage verlöre ihre Antwort.
  process.on('SIGTERM', () => beende('SIGTERM'));
  process.on('SIGINT', () => beende('SIGINT'));

  // Fehler beim Binden (Port belegt, Adresse nicht vorhanden) meldet der Server
  // als Ereignis: hier abwarten, damit sie wie jeder Startfehler enden.
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(konfiguration.port, konfiguration.host, () => {
      server.off('error', reject);
      server.on('error', (e: unknown) => log.schreibe('error', 'server_fehler', startFehler(e)));
      resolve();
    });
  });
  log.schreibe('info', 'gestartet', {
    host: konfiguration.host,
    port: konfiguration.port,
    version,
    vertragsstand: stand,
    schluessel: konfiguration.akteurSchluessel.size,
    tokens: konfiguration.dienstTokens.length,
    aufrufer: beschreibeAufrufer(konfiguration.akteurSchluessel.values()),
    codeSchluessel: konfiguration.codeSchluessel.length,
  });
}

/** Meldung nur für eigene Fehlerklassen (ohne Werte); sonst nur Name und Code. */
function startFehler(e: unknown): Record<string, string> {
  if (e instanceof KonfigurationsFehler || e instanceof TenantFehler) {
    return { fehler: e.name, meldung: e.message };
  }
  const code = (e as { code?: unknown } | null)?.code;
  return {
    fehler: e instanceof Error ? e.name : 'unbekannt',
    ...(typeof code === 'string' && /^[A-Z0-9_]{1,40}$/.test(code) ? { code } : {}),
  };
}

starte().catch((e: unknown) => {
  log.schreibe('error', 'start_fehlgeschlagen', startFehler(e));
  process.exit(1);
});
