// =============================================================================
// HTTP-Dienst des Tax-CMS (ADR 0001, Abschnitte 3 und 7).
//
// Reihenfolge je Anfrage (ADR 0001 §3.2):
//   1. Request-ID
//   2. Methode und Pfad bekannt (rohes, kanonisches Target) – sonst 404/405
//   3. Content-Length vorab gegen MAX_BODY_BYTES – sonst 413, ohne zu lesen
//   4. Dienst-Token (konstante Zeit, jeder Listeneintrag) – vor dem ersten
//      Body-Byte: Ohne Token lässt sich der Dienst nichts puffern. Es bestimmt
//      den Aufrufer; Endpunkte ohne Akteursbestätigung stehen nur Aufrufern der
//      Kanzlei und des Systems offen (ADR §3.5) – sonst 403
//   5. Body roh lesen, gestreamtes hartes Limit – sonst 413
//   6. Akteursbestätigung gegen tatsächliche Methode, rohes Target, Body-Hash;
//      Schlüssel desselben Aufrufers, für die Akteursart zugelassen – sonst 403
//   7. jti einmalig
//   8. Akteursart der Route und Mandantenbindung (ADR §3.3) – sonst 404
//   9. erst jetzt Pfadparameter, Query und JSON lesen und validieren
//  10. Route in genau einer Tenant-Transaktion (`mitTenant`); mandantenübergreifende
//      Listen warten davor am Tor (`tor.ts`), ohne eine Poolverbindung zu belegen
// Jeder Authentifizierungsfehler (4, 6, 7) ergibt dieselbe Antwort
// `401 NICHT_AUTHENTIFIZIERT` mit `Connection: close`; der Grund steht nur im
// Log. Ist die Signatur gültig, der Schlüssel aber nicht zugelassen, lautet die
// Antwort `403 ZUGANG_NICHT_ZUGELASSEN`, vor der jti und jeder Wirkung. Jede Antwort, bevor ein angekündigter Body gelesen wurde, schließt die
// Verbindung, damit der Rest nicht gelesen wird.
// =============================================================================

import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import {
  AKTEUR_HEADER,
  ARTEN_OHNE_BESTAETIGUNG,
  DienstFehler,
  ENDPUNKTE,
  FEHLER_STATUS,
  MAX_BODY_BYTES,
  akteurAusClaims,
  bodySha256,
  eingabeMeldung,
  parseJsonStrikt,
  pruefeAkteur,
  type Akteur,
  type AkteurArt,
  type AkteurSchluesselListe,
  type Endpunkt,
  type Fehler,
  type PruefGrund,
  type ZugangGrund,
} from '@tcms/contract';
import {
  EINGABE_MELDUNG,
  eingabeFehlercode,
  konfliktFehlercode,
  ZEITLIMIT_MELDUNG,
  zeitlimitFehlercode,
} from '@tcms/db';
import { alsEndpunktKonflikt, plaetzeVon } from '@tcms/service';
import { Hono, type Context } from 'hono';
import { ZodError } from 'zod';
import { ClientAbbruch, kuendigtBodyAn, leseBodyRoh, pruefeContentLength } from './body';
import { aufruferMitArt, erzeugeTokenPruefung, type DienstToken } from './dienst-token';
import type { JtiSpeicher } from './jti';
import { jsonLogger, type Logger, type LogWert } from './log';
import {
  MANDANT_PARAM,
  RoutenTabelle,
  pruefeKonfliktGrund,
  pruefeZugang,
  pruefeGegenRegister,
  type Methode,
  type Routen,
  type RoutenEintrag,
} from './routen';
import { Ausgelastet, Tor, TOR_ERNEUT_NACH_S, type TorGrenzen } from './tor';
import { pruefeZiel, roheAnfrage } from './ziel';

/**
 * Datenzugriff (ADR §4). `mitTenant` ist die einzige Implementierung des
 * Mandantenkontexts aus `@tcms/db`; der Dienst setzt nie selbst
 * `tcms.tenant_id`. `opts.teilId` ist der Mandant der Anfrage (`plaetzeVon`):
 * Seine gleichzeitigen Transaktionen sind zusätzlich begrenzt. `ping` prüft nur,
 * ob die Datenbank antwortet (Health), und braucht keinen Tenant.
 */
export interface Datenzugriff<Tx = unknown> {
  mitTenant<T>(tenantId: string, fn: (tx: Tx) => Promise<T>, opts: { teilId?: string }): Promise<T>;
  ping(): Promise<void>;
}

export interface AppKonfiguration {
  /** Gültige Dienst-Tokens mit ihrem Aufrufer (Rotation: mehrere gleichzeitig). */
  dienstTokens: readonly DienstToken[];
  /** Öffentliche Ed25519-Schlüssel je kid mit Aufrufer und Akteursarten (`parseSchluesselListe`). */
  akteurSchluessel: AkteurSchluesselListe<AkteurArt>;
  version: string;
  /** Inhaltshash des Vertrags (`vertragsstand.ts`), in `/v1/health` genannt. */
  vertragsstand: string;
  /** Zeitlimit des DB-Pings im Health-Check, Standard 2000 ms. */
  healthZeitlimitMs?: number;
  /** Grenzen der mandantenübergreifenden Listen, Standard `TOR_GRENZEN`. */
  tor?: TorGrenzen;
}

export interface AppDeps<Tx = unknown> {
  konfiguration: AppKonfiguration;
  uhr: { jetzt(): Date };
  jti: JtiSpeicher;
  daten: Datenzugriff<Tx>;
  /** Fachliche Routen; jede verlangt Dienst-Token und Akteursbestätigung. */
  routen?: (r: Routen<Tx>) => void;
  /**
   * Endpunktregister, gegen das die Routentabelle beim Aufbau geprüft wird
   * (Dienst: `ENDPUNKT_LISTE`, siehe `dienst.ts`). Abweichung → Start bricht ab.
   */
  register?: readonly Endpunkt[];
  log?: Logger;
}

export type AuthGrund = PruefGrund | 'DIENST_TOKEN' | 'AKTEUR_FEHLT' | 'JTI_WIEDERHOLT';

class AuthFehler extends Error {
  readonly grund: AuthGrund;
  constructor(grund: AuthGrund) {
    super('NICHT_AUTHENTIFIZIERT');
    this.grund = grund;
  }
}

/**
 * Token bzw. Signatur gültig, der Aufrufer aber nicht zugelassen (ADR §3.5).
 * `NICHT_FUER_AUFRUFER`: Endpunkt ohne Akteursbestätigung, z. B. mit dem
 * Dienst-Token des Portals.
 */
class ZugangFehler extends DienstFehler {
  readonly anlass: ZugangGrund | 'NICHT_FUER_AUFRUFER';
  constructor(anlass: ZugangGrund | 'NICHT_FUER_AUFRUFER') {
    super('ZUGANG_NICHT_ZUGELASSEN');
    this.anlass = anlass;
  }
}

class MethodeNichtErlaubt extends DienstFehler {
  readonly erlaubt: Methode[];
  constructor(erlaubt: Methode[]) {
    super('METHODE_NICHT_ERLAUBT');
    this.erlaubt = erlaubt;
  }
}

const GRUND_HEADER: Readonly<Record<string, string>> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
};
/** Prüfung einer Eingabe: `felder` der Antwort auf Deutsch, eigene Meldungen des Schemas zuerst. */
const DEUTSCH = { error: eingabeMeldung };
const JSON_TYP = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;
const MAX_FELDER = 50;
const MAX_MELDUNGEN_JE_FELD = 20;
const MAX_MELDUNG_FELD = 300;
const MAX_MELDUNG = 500;

type Bindings = { incoming?: unknown };

/**
 * Baut die Routentabelle: eingebaute Routen (`health`, `ich`) und Fachrouten
 * aus dem Endpunktregister, mit `register` dagegen geprüft, danach eingefroren.
 */
export function baueRoutentabelle<Tx>(
  deps: Pick<AppDeps<Tx>, 'konfiguration' | 'daten' | 'routen' | 'register'>,
  log: Logger,
): RoutenTabelle<Tx> {
  const zeitlimitMs = deps.konfiguration.healthZeitlimitMs ?? 2000;
  const tabelle = new RoutenTabelle<Tx>();
  tabelle.eintragenOhneAkteur(ENDPUNKTE.health, async () => ({
    version: deps.konfiguration.version,
    vertragsstand: deps.konfiguration.vertragsstand,
    datenbank: await pingeDatenbank(deps.daten, zeitlimitMs, log),
  }));
  tabelle.eintragenAusRegister(ENDPUNKTE.ich, async ({ akteur }) => {
    // `ich` liefert nur Personen; Systemakteure lässt schon die Routentabelle nicht zu.
    if (akteur.art === 'SYSTEM') throw new DienstFehler('NICHT_GEFUNDEN');
    return akteur;
  });
  deps.routen?.(tabelle.registrar());
  if (deps.register) pruefeGegenRegister(tabelle.eintraege(), deps.register);
  tabelle.einfrieren();
  return tabelle;
}

export function erzeugeApp<Tx = unknown>(deps: AppDeps<Tx>): Hono<{ Bindings: Bindings }> {
  const log = deps.log ?? jsonLogger();
  const aufruferVon = erzeugeTokenPruefung(deps.konfiguration.dienstTokens);
  const schluessel = deps.konfiguration.akteurSchluessel;
  if (schluessel.size === 0) throw new Error('Akteursbestätigung: keine Schlüssel konfiguriert');
  // Aufrufer, denen Endpunkte ohne Akteursbestätigung offenstehen (ADR §3.5)
  const ohneBestaetigung = aufruferMitArt(schluessel.values(), ARTEN_OHNE_BESTAETIGUNG);
  const tabelle = baueRoutentabelle(deps, log);
  const tor = new Tor(deps.konfiguration.tor);

  async function verarbeite(
    c: Context<{ Bindings: Bindings }>,
    requestId: string,
    felder: Record<string, LogWert>,
    zustand: { bodyGelesen: boolean },
  ): Promise<Response> {
    // 2. Methode und Pfad bekannt – ausschließlich auf der rohen Anfrage.
    const roh = roheAnfrage(c.env);
    if (!roh) throw new Error('Rohe Anfrage fehlt: Dienst nur über @hono/node-server betreiben');
    felder.methode = roh.methode.slice(0, 16);
    const ziel = pruefeZiel(roh.ziel, c.req.url);
    if (!ziel) throw new DienstFehler('NICHT_GEFUNDEN');
    const kandidaten = tabelle.suche(ziel.segmente);
    if (kandidaten.length === 0) throw new DienstFehler('NICHT_GEFUNDEN');
    const treffer = kandidaten.find((k) => k.eintrag.methode === roh.methode);
    if (!treffer) throw new MethodeNichtErlaubt(kandidaten.map((k) => k.eintrag.methode));
    const route = treffer.eintrag;
    felder.route = route.pfad;

    // 3. Content-Length vorab: zu groß → 413, ohne ein Body-Byte zu lesen.
    pruefeContentLength(c.req.raw, MAX_BODY_BYTES);

    // 4. Dienst-Token vor dem ersten Body-Byte.
    const aufrufer = aufruferVon(c.req.raw.headers.get('authorization'));
    if (aufrufer === null) throw new AuthFehler('DIENST_TOKEN');
    felder.aufrufer = aufrufer;
    if (!route.akteur && !ohneBestaetigung.has(aufrufer)) {
      throw new ZugangFehler('NICHT_FUER_AUFRUFER');
    }

    // 5. Body roh mit gestreamtem hartem Limit, bevor irgendetwas anderes ihn ansieht.
    const body = await leseBodyRoh(c.req.raw, MAX_BODY_BYTES);
    zustand.bodyGelesen = true;

    if (!route.akteur) {
      if (body.byteLength > 0 || ziel.query !== null) throw new DienstFehler('UNGUELTIG');
      return antwort(route.status, { ok: true, daten: await route.ohneAkteur!() }, requestId);
    }

    // 6. Akteursbestätigung gegen die tatsächlich empfangene Anfrage.
    const token = c.req.raw.headers.get(AKTEUR_HEADER);
    if (token === null) throw new AuthFehler('AKTEUR_FEHLT');
    const geprueft = pruefeAkteur(token, {
      schluessel,
      aufrufer,
      jetzt: deps.uhr.jetzt(),
      anfrage: { methode: roh.methode, pfad: roh.ziel, bodySha256: bodySha256(body) },
    });
    if (!geprueft.ok) {
      if (!('claims' in geprueft)) throw new AuthFehler(geprueft.grund);
      // Gültig signiert, aber der Schlüssel darf das nicht: Das Log nennt, wen der
      // Aufrufer mit welchem Schlüssel bestätigen wollte.
      felder.kid = geprueft.kid;
      felder.tenantId = geprueft.claims.tnt;
      felder.akteurId = geprueft.claims.sub;
      felder.akteurArt = geprueft.claims.knd;
      throw new ZugangFehler(geprueft.grund);
    }

    // 7. jti einmalig (atomar im Speicher; Fehler des Speichers → 500, nie durchlassen).
    const { claims } = geprueft;
    if (!(await deps.jti.einmalig(claims.jti, new Date(claims.exp * 1000)))) {
      throw new AuthFehler('JTI_WIEDERHOLT');
    }
    const akteur = akteurAusClaims(claims);
    felder.tenantId = akteur.tenantId;
    felder.akteurId = akteur.id;
    felder.akteurArt = akteur.art;

    // 8. Akteursart der Route und Mandantenbindung vor jeder Auswertung der
    //    Eingaben (404 statt 400).
    const mandantId = route.mandantGebunden ? (treffer.params[MANDANT_PARAM] ?? '') : null;
    pruefeZugang(akteur, route.akteure, mandantId);
    if (mandantId !== null) felder.mandantId = mandantId;

    // 9. Erst jetzt Pfadparameter (Schema aus dem Register), Query und JSON.
    route.params?.parse(treffer.params, DEUTSCH);
    const query = leseQuery(route, ziel.query);
    const eingabe = leseJson(route, body, c.req.raw.headers.get('content-type'));

    // 10. Route in genau einer Tenant-Transaktion, gezählt für den Mandanten der Anfrage.
    const plaetze = plaetzeVon(akteur);
    const abbruch = abbruchSignal(c.req.raw);
    const vorDemTor = performance.now();
    const laufe = () => {
      if (route.mandantenListe) felder.torMs = Math.round(performance.now() - vorDemTor);
      const jetzt = deps.uhr.jetzt();
      return deps.daten.mitTenant(
        akteur.tenantId,
        (tx) =>
          route.handler({
            tx,
            akteur,
            params: treffer.params,
            body: eingabe,
            query,
            requestId,
            jetzt,
            abbruch,
          }),
        plaetze,
      );
    };
    //     Verklemmung, Serialisierungsfehler und verletzte Eindeutigkeit, die keine
    //     Operation selbst abbildet, sind ein 409 (ins Log nur der SQLSTATE). Ein 409
    //     trägt genau die Konfliktgründe des Registereintrags (sonst 500).
    const daten = await (route.mandantenListe ? tor.durch(abbruch, laufe) : laufe()).catch(
      (e: unknown) => {
        const f = alsEndpunktKonflikt(e, route.konflikte);
        if (f !== e) felder.dbFehler = konfliktFehlercode(e) ?? '';
        throw pruefeKonfliktGrund(route.konflikte, f);
      },
    );
    return antwort(route.status, { ok: true, daten }, requestId);
  }

  const app = new Hono<{ Bindings: Bindings }>();
  app.all('*', async (c) => {
    // 1. Request-ID: immer selbst erzeugt, nie vom Aufrufer übernommen.
    const requestId = randomUUID();
    const beginn = performance.now();
    const felder: Record<string, LogWert> = { requestId };
    const zustand = { bodyGelesen: false };
    let res: Response;
    try {
      res = await verarbeite(c, requestId, felder, zustand);
    } catch (e) {
      const schliessen = !zustand.bodyGelesen && kuendigtBodyAn(c.req.raw);
      res = fehlerAntwort(e, requestId, felder, schliessen);
    }
    felder.status = res.status;
    felder.dauerMs = Math.round(performance.now() - beginn);
    log.schreibe(logStufe(res.status, felder), 'anfrage', felder);
    return res;
  });
  app.onError((e) => {
    log.schreibe('error', 'unbehandelt', { fehler: e instanceof Error ? e.name : 'unbekannt' });
    return antwort(500, { ok: false, fehler: { code: 'INTERN' } }, 'unbekannt');
  });
  return app;
}

/** Abgewiesene Aufrufer (401, `ZUGANG_NICHT_ZUGELASSEN`) sind Warnungen. */
function logStufe(status: number, felder: Readonly<Record<string, LogWert>>) {
  if (status >= 500) return 'error';
  return status === 401 || felder.fehler === 'ZUGANG_NICHT_ZUGELASSEN' ? 'warn' : 'info';
}

/** Bricht mit `ClientAbbruch` ab, sobald der Aufrufer die Verbindung vor der Antwort beendet. */
function abbruchSignal(anfrage: Request): AbortSignal {
  const abbruch = new AbortController();
  const beende = () => abbruch.abort(new ClientAbbruch());
  if (anfrage.signal.aborted) beende();
  else anfrage.signal.addEventListener('abort', beende, { once: true });
  return abbruch.signal;
}

function antwort(
  status: number,
  body: unknown,
  requestId: string,
  zusatz: Readonly<Record<string, string>> = {},
): Response {
  const headers = new Headers(GRUND_HEADER);
  headers.set('x-request-id', requestId);
  for (const [name, wert] of Object.entries(zusatz)) headers.set(name, wert);
  return new Response(JSON.stringify(body), { status, headers });
}

function fehler(
  status: number,
  f: Fehler,
  requestId: string,
  zusatz?: Readonly<Record<string, string>>,
) {
  return antwort(status, { ok: false, fehler: f }, requestId, zusatz);
}

const SCHLIESSEN: Readonly<Record<string, string>> = { connection: 'close' };

/**
 * Übersetzt jeden Fehler in den Umschlag; Details nur ins Log. `schliessen`:
 * Ein angekündigter Body wurde nicht (ganz) gelesen – Verbindung schließen,
 * damit der Rest nicht gelesen wird.
 */
function fehlerAntwort(
  e: unknown,
  requestId: string,
  felder: Record<string, LogWert>,
  schliessen: boolean,
): Response {
  const zusatz = schliessen ? SCHLIESSEN : {};
  if (e instanceof AuthFehler) {
    felder.grund = e.grund;
    // Immer `Connection: close`: sonst verriete der Header, ob das Token
    // (Body ungelesen) oder erst die Bestätigung (Body gelesen) scheiterte.
    return fehler(401, { code: 'NICHT_AUTHENTIFIZIERT' }, requestId, SCHLIESSEN);
  }
  if (e instanceof MethodeNichtErlaubt) {
    return fehler(405, { code: e.code }, requestId, { ...zusatz, allow: e.erlaubt.join(', ') });
  }
  if (e instanceof DienstFehler && e.code === 'NICHT_AUTHENTIFIZIERT') {
    // Aus dem Dienstkern (`normalisiereAkteur`): dieselbe Antwort wie jeder
    // andere Authentifizierungsfehler – ohne Meldung, Verbindung schließen.
    felder.grund = 'DIENSTKERN';
    return fehler(401, { code: 'NICHT_AUTHENTIFIZIERT' }, requestId, SCHLIESSEN);
  }
  if (e instanceof DienstFehler) {
    const f: Fehler = { code: e.code };
    if (e.message !== e.code) f.meldung = e.message.slice(0, MAX_MELDUNG);
    if (e.felder) f.felder = begrenzeFelder(Object.entries(e.felder));
    // Maschinenlesbarer Grund nur bei 403 (DienstFehler erzwingt das); feste
    // Werte aus VERWEIGERUNG_GRUENDE, daher auch im Log zulässig.
    if (e.grund !== undefined) {
      f.grund = e.grund;
      felder.verweigerung = e.grund;
    }
    // Konfliktgrund nur bei 409 (DienstFehler erzwingt das; tcms-s10), feste Werte.
    if (e.konflikt !== undefined) {
      f.konflikt = e.konflikt;
      felder.konflikt = e.konflikt;
    }
    if (e instanceof ClientAbbruch) felder.grund = 'CLIENT_ABBRUCH';
    if (e instanceof ZugangFehler) felder.grund = e.anlass;
    felder.fehler = e.code;
    if (e instanceof Ausgelastet) {
      felder.grund = e.ursache;
      return fehler(FEHLER_STATUS[e.code], f, requestId, {
        ...zusatz,
        'retry-after': String(TOR_ERNEUT_NACH_S),
      });
    }
    // Nach 413 immer schließen, auch ohne angekündigte Länge (gestreamter Body).
    return fehler(FEHLER_STATUS[e.code], f, requestId, e.code === 'ZU_GROSS' ? SCHLIESSEN : zusatz);
  }
  if (e instanceof ZodError) {
    felder.fehler = 'UNGUELTIG';
    return fehler(400, { code: 'UNGUELTIG', felder: felderAusZod(e) }, requestId, zusatz);
  }
  // RT4-T-08: Text, den die Datenbank nicht speichern kann (NUL, einzelnes
  // Surrogat, ungültige Darstellung), und unmögliche Kalendertage sind Eingabefehler. Ins
  // Log nur der feste Code – Meldung, Details und Stack enthalten Eingabewerte.
  const dbCode = eingabeFehlercode(e);
  if (dbCode !== null) {
    felder.fehler = 'UNGUELTIG';
    felder.dbFehler = dbCode;
    return fehler(400, { code: 'UNGUELTIG', meldung: EINGABE_MELDUNG[dbCode] }, requestId, zusatz);
  }
  // Die Datenbank hat nach lock_timeout (55P03) bzw. statement_timeout
  // (57014) abgebrochen, keine Poolverbindung wurde frei (POOL_WARTEZEIT) oder das
  // Transaktionslimit lief ab (TRANSAKTION_ABGELAUFEN); `mitTenant` hat nichts
  // geändert. Wiederholbar; ins Log nur der feste Code, keine Meldung und kein SQL.
  const zeitCode = zeitlimitFehlercode(e);
  if (zeitCode !== null) {
    felder.fehler = 'ZEITLIMIT';
    felder.dbFehler = zeitCode;
    return fehler(503, { code: 'ZEITLIMIT', meldung: ZEITLIMIT_MELDUNG }, requestId, zusatz);
  }
  felder.fehler = 'INTERN';
  Object.assign(felder, fehlerKennung(e));
  return fehler(500, { code: 'INTERN' }, requestId, zusatz);
}

const KENNUNG = /^[A-Za-z0-9_$]{1,60}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * Kennung eines unbekannten Fehlers für das Log: nur Name, Code (z. B. Prisma
 * `P2039`, Systemfehler `ECONNRESET`) und SQLSTATE der Ursache, gelesen aus
 * den strukturierten Feldern (`meta`, `driverAdapterError`, `cause`; wie
 * `eingabeFehlercode`). Nie Meldung oder Stack: Deren erste Zeile ist die
 * Meldung, und Prisma rendert dort Aufrufargumente bzw. die Servermeldung –
 * Eingabewerte und Namen (Log-Regel: nur IDs und Codes).
 */
function fehlerKennung(e: unknown): Record<string, LogWert> {
  const felder: Record<string, LogWert> = {
    ausnahme: e instanceof Error ? (KENNUNG.test(e.name) ? e.name : 'Error') : typeof e,
  };
  const code = (e as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && KENNUNG.test(code)) felder.code = code;
  const gesehen = new Set<object>();
  const suche = (x: unknown, tiefe: number): string | null => {
    if (!x || typeof x !== 'object' || tiefe > 5 || gesehen.has(x)) return null;
    gesehen.add(x);
    const o = x as Record<string, unknown>;
    if (tiefe > 0) {
      for (const k of ['originalCode', 'code']) {
        const v = o[k];
        if (typeof v === 'string' && SQLSTATE.test(v)) return v;
      }
    }
    for (const k of ['meta', 'driverAdapterError', 'cause']) {
      const r = suche(o[k], tiefe + 1);
      if (r) return r;
    }
    return null;
  };
  const sqlstate = suche(e, 0);
  if (sqlstate) felder.sqlstate = sqlstate;
  return felder;
}

function felderAusZod(e: ZodError): Record<string, string[]> {
  const felder = new Map<string, string[]>();
  for (const issue of e.issues) {
    const pfad = issue.path.map(String).join('.') || '_';
    const liste = felder.get(pfad) ?? [];
    liste.push(issue.message);
    felder.set(pfad, liste);
  }
  return begrenzeFelder([...felder]);
}

/** Begrenzt `felder` auf die Grenzen von `FehlerSchema`; ohne Prototyp-Fallen. */
function begrenzeFelder(eintraege: [string, string[]][]): Record<string, string[]> {
  return Object.fromEntries(
    eintraege
      .slice(0, MAX_FELDER)
      .map(([pfad, meldungen]) => [
        pfad.slice(0, MAX_MELDUNG_FELD),
        meldungen.slice(0, MAX_MELDUNGEN_JE_FELD).map((m) => m.slice(0, MAX_MELDUNG_FELD)),
      ]),
  );
}

function leseQuery<Tx>(route: RoutenEintrag<Tx>, query: string | null): unknown {
  if (!route.query) {
    if (query !== null) throw new DienstFehler('UNGUELTIG', 'Diese Route nimmt keine Query an.');
    return undefined;
  }
  const werte = new Map<string, string>();
  for (const [name, wert] of new URLSearchParams(query ?? '')) {
    if (werte.has(name) || name === '__proto__') {
      throw new DienstFehler('UNGUELTIG', 'Query-Parameter doppelt oder unzulässig.');
    }
    werte.set(name, wert);
  }
  return route.query.parse(Object.fromEntries(werte), DEUTSCH);
}

function leseJson<Tx>(route: RoutenEintrag<Tx>, body: Uint8Array, typ: string | null): unknown {
  if (!route.body) {
    if (body.byteLength > 0)
      throw new DienstFehler('UNGUELTIG', 'Diese Route nimmt keinen Body an.');
    return undefined;
  }
  if (typ === null || !JSON_TYP.test(typ)) {
    throw new DienstFehler('UNGUELTIG', 'Content-Type muss application/json sein.');
  }
  const json = parseJsonStrikt(body);
  if (!json.ok) throw new DienstFehler('UNGUELTIG', 'Body ist kein gültiges JSON.');
  return route.body.parse(json.wert, DEUTSCH);
}

async function pingeDatenbank<Tx>(
  daten: Datenzugriff<Tx>,
  zeitlimitMs: number,
  log: Logger,
): Promise<'ok' | 'fehler'> {
  let timer: NodeJS.Timeout | undefined;
  const zeitlimit = new Promise<'fehler'>((resolve) => {
    timer = setTimeout(() => resolve('fehler'), zeitlimitMs);
  });
  try {
    const ergebnis = await Promise.race([daten.ping().then(() => 'ok' as const), zeitlimit]);
    if (ergebnis !== 'ok') log.schreibe('warn', 'health_db_zeitlimit', { zeitlimitMs });
    return ergebnis;
  } catch (e) {
    log.schreibe('warn', 'health_db_fehler', { fehler: e instanceof Error ? e.name : 'unbekannt' });
    return 'fehler';
  } finally {
    clearTimeout(timer);
  }
}
