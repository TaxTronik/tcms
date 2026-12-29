// =============================================================================
// Konfiguration des Dienstes, beim Start mit zod geprüft (fail closed).
//
// Fehlermeldungen nennen Variable und Grund, nie den Wert (Tokens, Passwörter,
// Schlüssel). Platzhalter aus der `.env.example` im Repo-Root werden
// abgewiesen, auch wenn sie die Längenregel erfüllen (TS-02).
//
// Aufrufer (ADR §3.5): Jedes Dienst-Token (`<aufrufer>:<token>`) und jeder
// Akteurschlüssel (`<aufrufer>:<kid>:<Akteursarten>=…`) gehört einem benannten
// Prozess der kanzleikonsole. Ein Eintrag ohne diese Angaben, ein Schlüssel, der
// neben Mandantenkontakten eine andere Art bestätigen dürfte, und ein Aufrufer
// ohne Token oder ohne Schlüssel verhindern den Start.
//
// `TCMS_CODE_SCHLUESSEL` (Hinweis H5 aus RT4): Schlüssel der
// Bestätigungscodes (HMAC-SHA-256), Liste nach denselben Regeln wie die
// Dienst-Tokens; der erste Eintrag signiert neue Codes, alle prüfen (Rotation).
// =============================================================================

import {
  parseSchluesselListe,
  TCMS_AKTEUR_PROFIL,
  type AkteurArt,
  type AkteurSchluesselListe,
} from '@tcms/contract';
import { z } from 'zod';
import { B64TOKEN, pruefeAufrufer, teileTokenEintrag, type DienstToken } from './dienst-token';
import { LOG_STUFEN, type LogStufe } from './log';

export interface Konfiguration {
  dienstTokens: DienstToken[];
  /** Schlüssel der Bestätigungscodes; der erste signiert neue Codes. Nie ausgeben. */
  codeSchluessel: string[];
  akteurSchluessel: AkteurSchluesselListe<AkteurArt>;
  datenbankUrl: string;
  host: string;
  port: number;
  logStufe: LogStufe;
}

export class KonfigurationsFehler extends Error {
  readonly probleme: string[];

  constructor(probleme: string[]) {
    super(`Konfiguration ungültig:\n${probleme.map((p) => `- ${p}`).join('\n')}`);
    this.name = 'KonfigurationsFehler';
    this.probleme = probleme;
  }
}

/** Wörtliche Platzhalter aus `.env.example` (auch früherer Stände). */
export const BEKANNTE_PLATZHALTER: ReadonlySet<string> = new Set([
  'bitte-durch-einen-zufaelligen-dienst-token-ersetzen',
  'bitte-durch-einen-langen-zufallswert-ersetzen',
  'bitte-durch-einen-zufaelligen-code-schluessel-ersetzen',
]);
/** Typische Platzhalterwörter; in zufälligen Tokens praktisch ausgeschlossen. */
const PLATZHALTER_MUSTER =
  /ersetzen|replace|change.?me|platzhalter|placeholder|beispiel|example|dummy|secret|geheim|passwor|xxxx/i;
/** Bekannte Standardpasswörter; in Produktion für DATABASE_URL abgewiesen. */
const SCHWACHE_DB_PASSWOERTER = new Set([
  '',
  'tcms',
  'tcms_app',
  'tcms_owner',
  'postgres',
  'password',
  'passwort',
  'admin',
  'root',
  'test',
]);
const MIN_TOKEN = 32;
const MAX_TOKEN = 512;
const MIN_VERSCHIEDENE_ZEICHEN = 8;

const istPlatzhalter = (wert: string) =>
  BEKANNTE_PLATZHALTER.has(wert) || PLATZHALTER_MUSTER.test(wert);

const listenEintraege = (wert: string) => wert.split(',').map((t) => t.trim());

/**
 * Regeln je geheimem Wert (Dienst-Token, Code-Schlüssel): 32–512 Zeichen aus
 * dem b64token-Zeichensatz, kein Platzhalter, mindestens 8 verschiedene
 * Zeichen, keine Dubletten. Liefert die Meldung (ohne Werte) oder `null`.
 */
function geheimnisProblem(werte: readonly string[]): string | null {
  for (const [i, wert] of werte.entries()) {
    const nr = `Eintrag ${i + 1}`;
    if (wert === '') return `${nr} ist leer`;
    if (wert.length < MIN_TOKEN) return `${nr} ist kürzer als ${MIN_TOKEN} Zeichen`;
    if (wert.length > MAX_TOKEN) return `${nr} ist länger als ${MAX_TOKEN} Zeichen`;
    if (!B64TOKEN.test(wert)) {
      return `${nr} enthält Zeichen außerhalb von A-Z a-z 0-9 - . _ ~ + / (= nur am Ende)`;
    }
    if (istPlatzhalter(wert)) return `${nr} ist ein Platzhalter`;
    if (new Set(wert).size < MIN_VERSCHIEDENE_ZEICHEN) {
      return `${nr} hat zu wenige verschiedene Zeichen`;
    }
  }
  return new Set(werte).size === werte.length ? null : 'Einträge doppelt';
}

/** Kommagetrennte Liste geheimer Werte (Code-Schlüssel). */
function geheimnisListe() {
  return z.string({ error: 'fehlt' }).transform((wert, ctx) => {
    const eintraege = listenEintraege(wert);
    const problem = geheimnisProblem(eintraege);
    if (problem === null) return eintraege;
    ctx.addIssue({ code: 'custom', message: problem });
    return z.NEVER;
  });
}

/** Kommagetrennte Liste `<aufrufer>:<token>` (ADR §3.5). */
function tokenListe() {
  return z.string({ error: 'fehlt' }).transform((wert, ctx) => {
    const tokens = listenEintraege(wert).map(teileTokenEintrag);
    const ohneAufrufer = tokens.indexOf(null);
    const problem =
      ohneAufrufer >= 0
        ? `Eintrag ${ohneAufrufer + 1} hat nicht die Form <aufrufer>:<token>`
        : geheimnisProblem((tokens as DienstToken[]).map((t) => t.token));
    if (problem === null) return tokens as DienstToken[];
    ctx.addIssue({ code: 'custom', message: problem });
    return z.NEVER;
  });
}

function schema(produktion: boolean) {
  return z
    .object({
      TCMS_SERVICE_TOKENS: tokenListe(),
      TCMS_CODE_SCHLUESSEL: geheimnisListe(),
      TCMS_ACTOR_PUBLIC_KEYS: z.string({ error: 'fehlt' }).transform((wert, ctx) => {
        try {
          return parseSchluesselListe(TCMS_AKTEUR_PROFIL, wert);
        } catch (e) {
          // Meldungen von parseSchluesselListe enthalten kein Schlüsselmaterial.
          ctx.addIssue({ code: 'custom', message: e instanceof Error ? e.message : 'ungültig' });
          return z.NEVER;
        }
      }),
      DATABASE_URL: z.string({ error: 'fehlt' }).transform((wert, ctx) => {
        const fehler = (message: string) => {
          ctx.addIssue({ code: 'custom', message });
          return z.NEVER;
        };
        if (BEKANNTE_PLATZHALTER.has(wert)) return fehler('ist ein Platzhalter');
        let url: URL;
        try {
          url = new URL(wert);
        } catch {
          return fehler('ist keine URL');
        }
        if (url.protocol !== 'postgresql:' && url.protocol !== 'postgres:') {
          return fehler('muss mit postgresql:// beginnen');
        }
        if (url.hostname === '' || url.pathname.length <= 1) {
          return fehler('braucht Host und Datenbank');
        }
        const passwort = decodeURIComponentSicher(url.password);
        if (passwort === null || (passwort !== '' && istPlatzhalter(passwort))) {
          return fehler('Passwort ist ein Platzhalter');
        }
        if (produktion && SCHWACHE_DB_PASSWOERTER.has(passwort)) {
          return fehler('Passwort ist ein bekanntes Standardpasswort (Produktion)');
        }
        return wert;
      }),
      HOST: z
        .string()
        .regex(/^[A-Za-z0-9.:-]{1,253}$/, 'ist kein Hostname und keine IP-Adresse')
        .default('0.0.0.0'),
      PORT: z
        .string()
        .regex(/^[1-9][0-9]{0,4}$/, 'ist keine Portnummer')
        .transform(Number)
        .refine((p) => p <= 65_535, 'ist keine Portnummer')
        .default(3200),
      TCMS_LOG_LEVEL: z
        .enum(LOG_STUFEN, { error: `erlaubt sind ${LOG_STUFEN.join(', ')}` })
        .default('info'),
    })
    .superRefine((k, ctx) => {
      // Ein Code-Schlüssel ist kein Dienst-Token: Wer ein Token kennt (Aufrufer),
      // darf damit keine gespeicherten Code-Hashes nachrechnen können.
      const tokens = new Set(k.TCMS_SERVICE_TOKENS.map((t) => t.token));
      if (k.TCMS_CODE_SCHLUESSEL.some((s) => tokens.has(s))) {
        ctx.addIssue({
          code: 'custom',
          path: ['TCMS_CODE_SCHLUESSEL'],
          message: 'ein Eintrag gleicht einem Dienst-Token',
        });
      }
      const problem = pruefeAufrufer(k.TCMS_SERVICE_TOKENS, k.TCMS_ACTOR_PUBLIC_KEYS.values());
      if (problem !== null) {
        ctx.addIssue({ code: 'custom', path: ['TCMS_SERVICE_TOKENS'], message: problem });
      }
    });
}

function decodeURIComponentSicher(wert: string): string | null {
  try {
    return decodeURIComponent(wert);
  } catch {
    return null;
  }
}

/** Liest und prüft die Konfiguration; wirft `KonfigurationsFehler` ohne Werte. */
export function ladeKonfiguration(
  env: Readonly<Record<string, string | undefined>>,
): Konfiguration {
  const ergebnis = schema(env.NODE_ENV === 'production').safeParse(env);
  if (!ergebnis.success) {
    throw new KonfigurationsFehler(
      ergebnis.error.issues.map((i) => `${i.path.join('.') || '(Umgebung)'}: ${i.message}`),
    );
  }
  const d = ergebnis.data;
  return {
    dienstTokens: d.TCMS_SERVICE_TOKENS,
    codeSchluessel: d.TCMS_CODE_SCHLUESSEL,
    akteurSchluessel: d.TCMS_ACTOR_PUBLIC_KEYS,
    datenbankUrl: d.DATABASE_URL,
    host: d.HOST,
    port: d.PORT,
    logStufe: d.TCMS_LOG_LEVEL,
  };
}
